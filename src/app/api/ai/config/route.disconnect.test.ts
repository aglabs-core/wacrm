import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  requireRole: vi.fn(),
  from: vi.fn(),
  remove: vi.fn(),
  select: vi.fn(),
  validate: vi.fn(),
  configured: new Map<string, Record<string, unknown>>(),
}))

vi.mock('@/lib/auth/account', () => ({
  requireRole: h.requireRole,
  getCurrentAccount: async () => ({ accountId: 'acct-1', supabase: { from: h.from } }),
  toErrorResponse: (err: { status?: number }) => Response.json({ error: 'Denied' }, { status: err.status ?? 500 }),
}))
vi.mock('@/lib/ai/validate', () => ({ validateAiCredentials: h.validate }))
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => ({ from: h.from }) }))

import { DELETE, GET } from './route'
import { POST as testProvider } from '../test/route'
import { __resetRateLimitForTests } from '@/lib/rate-limit'

beforeEach(() => {
  __resetRateLimitForTests()
  h.requireRole.mockResolvedValue({ accountId: 'acct-1', userId: 'admin-1', supabase: { from: h.from } })
  h.configured.clear()
  h.configured.set('acct-1', {
    provider: 'chatgpt', model: 'test-model', api_key: 'unreadable-stored-key',
    embeddings_api_key: 'unused-stored-key', is_active: true, auto_reply_enabled: true,
  })
  h.configured.set('acct-2', { provider: 'openai', model: 'other-model', api_key: 'other-key' })
  h.from.mockImplementation(() => ({ delete: h.remove, select: h.select }))
  h.remove.mockImplementation(() => ({
    eq: async (key: string, value: string) => {
      if (key === 'account_id') h.configured.delete(value)
      return { error: null }
    },
  }))
  h.select.mockImplementation(() => ({
    eq: (_key: string, value: string) => ({
      maybeSingle: async () => ({ data: h.configured.get(value) ?? null, error: null }),
    }),
  }))
})

describe('DELETE /api/ai/config (native AI disconnect)', () => {
  it('requires admin and never touches the DB when denied', async () => {
    h.requireRole.mockRejectedValueOnce({ status: 401 }).mockRejectedValueOnce({ status: 403 })
    expect((await DELETE()).status).toBe(401)
    expect((await DELETE()).status).toBe(403)
    expect(h.requireRole).toHaveBeenCalledWith('admin')
    expect(h.from).not.toHaveBeenCalled()
  })

  it('idempotently clears the native config for the session account, even with an unreadable key', async () => {
    expect(await (await DELETE()).json()).toEqual({ success: true })
    expect(await (await DELETE()).json()).toEqual({ success: true })
    expect(h.from.mock.calls).toEqual([['ai_configs'], ['ai_configs']])
    expect(h.configured.has('acct-1')).toBe(false)
    expect(h.configured.has('acct-2')).toBe(true)
    const state = await GET()
    expect(await state.json()).toEqual({ configured: false })
    expect(state.headers.get('Cache-Control')).toBe('private, no-store')
    const res = await testProvider(new Request('http://localhost/api/ai/test', {
      method: 'POST', body: JSON.stringify({ provider: 'chatgpt', model: 'test-model' }),
    }))
    expect(res.status).toBe(400)
    expect(h.validate).not.toHaveBeenCalled()
  })

  it('does not report success if deletion failed', async () => {
    h.remove.mockReturnValueOnce({ eq: async () => ({ error: { code: 'unavailable' } }) })
    expect((await DELETE()).status).toBe(500)
    expect(h.configured.has('acct-1')).toBe(true)
  })
})
