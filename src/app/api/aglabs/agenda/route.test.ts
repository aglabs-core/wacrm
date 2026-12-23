import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  from: vi.fn(),
  eq: vi.fn(),
  is: vi.fn(),
  or: vi.fn(),
  gt: vi.fn(),
  lt: vi.fn(),
  update: vi.fn(),
  limit: vi.fn(),
  maybeSingle: vi.fn(),
  hasModule: vi.fn(),
}));
vi.mock('@/lib/auth/account', () => ({
  requireRole: mocks.requireRole,
  toErrorResponse: (e: { status: number }) =>
    new Response(null, { status: e.status ?? 500 }),
}));
vi.mock('@/aglabs/modules/account-modules', async (original) => ({
  ...(await original<typeof import('@/aglabs/modules/account-modules')>()),
  hasAccountModule: mocks.hasModule,
}));
vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: () => ({ from: mocks.from }),
}));
import { GET, PUT } from './route';

const professional = '02000000-0000-4000-8000-000000000001';
const foreign = '02000000-0000-4000-8000-000000000002';
const policy = {
  timeZone: 'America/Sao_Paulo',
  durationMinutes: 45,
  stepMinutes: 15,
  shifts: [],
};
const endpoint = 'http://localhost/api/aglabs/agenda';
const update = (id: string, body: unknown) =>
  new Request(`${endpoint}?professional=${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('Agenda authorization and persistence boundary', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('TOMCRM_AGENDA_ENABLED', '1');
    mocks.requireRole.mockResolvedValue({
      accountId: 'own-tenant',
      role: 'admin',
    });
    const chain = { ...mocks, select: vi.fn(), order: vi.fn() };
    for (const step of [
      'from',
      'select',
      'order',
      'eq',
      'is',
      'or',
      'gt',
      'lt',
      'update',
    ] as const)
      chain[step].mockReturnValue(chain);
    mocks.limit.mockResolvedValue({ data: [], error: null });
    mocks.maybeSingle.mockResolvedValue({ data: null, error: null });
    mocks.hasModule.mockResolvedValue(true);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('does not query database while globally disabled', async () => {
    vi.stubEnv('TOMCRM_AGENDA_ENABLED', '0');
    expect((await GET(new Request(endpoint))).status).toBe(404);
    expect((await PUT(update(professional, policy))).status).toBe(404);
    expect(mocks.requireRole).not.toHaveBeenCalled();
    expect(mocks.from).not.toHaveBeenCalled();
  });
  it('does not query database without the required session role', async () => {
    mocks.requireRole.mockRejectedValue({ status: 403 });
    expect((await GET(new Request(endpoint))).status).toBe(403);
    expect((await PUT(update(professional, policy))).status).toBe(403);
    expect(mocks.requireRole.mock.calls).toEqual([['agent'], ['admin']]);
    expect(mocks.from).not.toHaveBeenCalled();
  });
  it('hides the Agenda from a company without the module grant', async () => {
    mocks.hasModule.mockResolvedValue(false);
    expect((await GET(new Request(endpoint))).status).toBe(404);
    expect((await PUT(update(professional, policy))).status).toBe(404);
    expect(mocks.hasModule.mock.calls.map(([, module]) => module)).toEqual([
      'agenda',
      'agenda',
    ]);
    expect(mocks.from).not.toHaveBeenCalled();
  });
  it('rejects malformed or oversized policy before updating', async () => {
    expect(
      (await PUT(update(professional, { ...policy, stepMinutes: 0 }))).status
    ).toBe(400);
    expect(
      (
        await PUT(
          update(professional, { ...policy, ignored: 'a'.repeat(9000) })
        )
      ).status
    ).toBe(400);
    expect(mocks.update).not.toHaveBeenCalled();
  });
  it('scopes the admin update to their account and to an active professional', async () => {
    const denied = await PUT(
      update(foreign, { ...policy, account_id: 'other-company' })
    );
    expect(denied.status).toBe(404);
    expect(mocks.eq.mock.calls).toEqual([
      ['account_id', 'own-tenant'],
      ['id', foreign],
      ['active', true],
    ]);
    expect(mocks.update).toHaveBeenCalledWith({ scheduling_policy: policy });
    mocks.maybeSingle.mockResolvedValueOnce({
      data: { id: professional },
      error: null,
    });
    const ok = await PUT(update(professional, policy));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ policy });
  });
  it('does not load reservations for a professional absent in the session company', async () => {
    mocks.limit.mockResolvedValueOnce({
      data: [
        { id: professional, display_name: 'Demo', scheduling_policy: policy },
      ],
      error: null,
    });
    expect(
      (await GET(new Request(`${endpoint}?professional=${foreign}`))).status
    ).toBe(404);
    expect(mocks.from.mock.calls).toEqual([['aglabs_agenda_professionals']]);
    expect(mocks.eq).toHaveBeenCalledWith('account_id', 'own-tenant');
  });
  it('queries overlapping non-cancelled reservations in civil week with tenant and resource filters', async () => {
    mocks.maybeSingle.mockResolvedValueOnce({ data: null, error: null });
    mocks.limit.mockResolvedValueOnce({
      data: [
        { id: professional, display_name: 'Demo', scheduling_policy: policy },
      ],
      error: null,
    });
    const result = await GET(
      new Request(`${endpoint}?week=2026-12-09&account_id=other-company`)
    );
    expect(result.status).toBe(200);
    expect(result.headers.get('cache-control')).toBe('private, no-store');
    expect(mocks.eq.mock.calls).toEqual([
      ['account_id', 'own-tenant'],
      ['active', true],
      ['account_id', 'own-tenant'],
      ['professional_id', professional],
      ['account_id', 'own-tenant'],
      ['professional_id', professional],
    ]);
    // Removed bookings stay out; cancelled ones (status Cancelou) stay visible.
    expect(mocks.or).toHaveBeenCalledWith(
      'cancelled_at.is.null,attendance_status.eq.cancelled'
    );
    expect(mocks.gt).toHaveBeenCalledWith(
      'ends_at',
      '2026-12-07T03:00:00.000Z'
    );
    expect(mocks.lt).toHaveBeenCalledWith(
      'starts_at',
      '2026-12-14T03:00:00.000Z'
    );
    expect(await result.json()).toMatchObject({
      week: '2026-12-07',
      selected: professional,
      professionals: [{ name: 'Demo' }],
    });
  });
});
