import { beforeEach, describe, expect, it, vi } from 'vitest';

const key = vi.hoisted(() => ({ scopes: [] as string[], accountId: 'acc' }));
const team = vi.hoisted(() => ({
  teamAgenda: vi.fn(async () => 'agenda'),
  teamConversation: vi.fn(async () => 'conversa'),
  teamFindCustomers: vi.fn(async () => 'pacientes'),
  teamFreeSlots: vi.fn(async () => 'livres'),
  teamSendThroughAttendant: vi.fn(async () => 'enviada'),
}));
const modules = vi.hoisted(() => ({ list: ['agenda'] as string[] }));

vi.mock('next/server', async (orig) => ({
  ...(await orig<typeof import('next/server')>()),
  after: vi.fn(),
}));
vi.mock('@/lib/auth/api-context', () => ({
  requireApiKey: vi.fn(async () => key),
}));
vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: vi.fn(() => ({})),
}));
vi.mock('@/aglabs/agenda/google/sync', () => ({ runGoogleSync: vi.fn() }));
vi.mock('@/aglabs/attendant/config', () => ({
  loadAttendant: vi.fn(async () => ({
    accountId: 'acc',
    enabled: true,
    name: 'Bia',
    modules: modules.list,
  })),
}));
vi.mock('@/aglabs/team/tools', () => team);
vi.mock('@/aglabs/attendant/agenda-tools', async (orig) => ({
  ...(await orig<typeof import('@/aglabs/attendant/agenda-tools')>()),
  listFreeSlots: vi.fn(async () => 'livres do cliente'),
}));

import { POST } from './route';

function rpc(method: string, params: object = {}) {
  return new Request('http://x/api/aglabs/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
}
async function names() {
  const res = await POST(rpc('tools/list'));
  const body = await res.json();
  return (body.result.tools as { name: string }[]).map((t) => t.name);
}

describe('/api/aglabs/mcp scopes', () => {
  beforeEach(() => {
    modules.list = ['agenda'];
    vi.clearAllMocks();
  });

  it('gives the customer attendant only the Agenda tools', async () => {
    key.scopes = ['aglabs:attendant'];
    const list = await names();
    expect(list).toContain('agenda_marcar');
    expect(list.some((n) => n.startsWith('equipe_'))).toBe(false);
    const res = await POST(
      rpc('tools/call', {
        name: 'equipe_enviar_pelo_atendimento',
        arguments: {},
      })
    );
    expect((await res.json()).error.message).toMatch(/Unknown tool/);
    expect(team.teamSendThroughAttendant).not.toHaveBeenCalled();
  });

  it('gives the team assistant the team tools and never the customer ones', async () => {
    key.scopes = ['aglabs:team'];
    const list = await names();
    expect(list).toEqual(
      expect.arrayContaining([
        'equipe_agenda',
        'equipe_horarios_livres',
        'equipe_pacientes',
        'equipe_conversa',
        'equipe_enviar_pelo_atendimento',
      ])
    );
    expect(list.some((n) => n.startsWith('agenda_'))).toBe(false);
    const res = await POST(
      rpc('tools/call', {
        name: 'equipe_pacientes',
        arguments: { busca: 'Cris' },
      })
    );
    expect((await res.json()).result.content[0].text).toBe('pacientes');
  });

  it('hides the Agenda team tools when the company has no Agenda', async () => {
    key.scopes = ['aglabs:team'];
    modules.list = [];
    const list = await names();
    expect(list).not.toContain('equipe_agenda');
    expect(list).toContain('equipe_enviar_pelo_atendimento');
  });

  it('refuses a key with both scopes or none', async () => {
    for (const scopes of [
      ['aglabs:team', 'aglabs:attendant'],
      ['messages:send'],
    ]) {
      key.scopes = scopes;
      const res = await POST(rpc('tools/list'));
      expect(res.status).toBe(403);
    }
  });
});
