import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  configId: 'cfg-before' as string | null,
  updateResult: { id: 'cfg-before' } as { id: string } | null,
  updateFilters: [] as [string, string][],
  insert: vi.fn(),
  poll: vi.fn(),
}))

const db = vi.hoisted(() => ({
  from: (table: string) => ({
    select: () => ({ eq: () => ({ maybeSingle: async () => ({
      data: table === 'ai_configs' && h.configId ? { id: h.configId } : null, error: null,
    }) }) }),
    insert: h.insert,
    update: () => {
      const chain = {
        eq: (key: string, value: string) => { h.updateFilters.push([key, value]); return chain },
        select: () => chain,
        maybeSingle: async () => ({ data: h.updateResult, error: null }),
      }
      return chain
    },
  }),
}))

vi.mock('@/lib/auth/account', () => ({
  requireRole: async () => ({ accountId: 'acct-1', userId: 'admin-1', supabase: db }),
  toErrorResponse: () => Response.json({ error: 'error' }, { status: 500 }),
}))
// ai_configs is read and written through the service role (upstream 074).
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => db }))
vi.mock('@/aglabs/ai/chatgpt', () => ({
  CHATGPT_CODE_TTL_MS: 60_000,
  CHATGPT_DEFAULT_MODEL: 'test-model', CHATGPT_FALLBACK_MODELS: ['test-model'],
  CHATGPT_SECURITY_URL: 'https://example.com', CHATGPT_VERIFY_URL: 'https://example.com',
  requestDeviceCode: async () => ({ deviceAuthId: 'test-device', userCode: 'TEST', intervalMs: 5000 }),
  pollDeviceCode: h.poll,
  exchangeDeviceCode: async () => ({}),
  credentialFromTokens: () => ({ email: 'test@example.com' }),
  listChatGptModels: async () => ['test-model'],
}))
vi.mock('@/aglabs/ai/chatgpt-store', () => ({ sealCredential: () => 'test-sealed-credential' }))

import { POST } from './route'
import { __resetRateLimitForTests } from '@/lib/rate-limit'

async function call(body: Record<string, unknown>) {
  const res = await POST(new Request('http://localhost/api/aglabs/ai/chatgpt', {
    method: 'POST', body: JSON.stringify(body),
  }))
  expect(res.status).toBe(200)
  return res.json()
}

beforeEach(() => {
  __resetRateLimitForTests()
  h.configId = 'cfg-before'
  h.updateResult = { id: 'cfg-before' }
  h.updateFilters = []
  h.poll.mockResolvedValue({ status: 'complete', code: 'test-code', verifier: 'test-verifier' })
  h.insert.mockResolvedValue({ error: null })
})

describe('native ChatGPT device sign-in during a disconnect', () => {
  it.each([null, 'cfg-reconnected'])('invalidates a replacement ticket when the row is now %s', async (id) => {
    const { ticket } = await call({ action: 'start' })
    h.configId = id
    expect(await call({ action: 'poll', ticket })).toEqual({ status: 'expired' })
    expect(h.poll).not.toHaveBeenCalled()
    expect(h.insert).not.toHaveBeenCalled()
  })

  it('does not recreate the row if it disappeared while waiting on the provider', async () => {
    const { ticket } = await call({ action: 'start' })
    h.updateResult = null
    expect(await call({ action: 'poll', ticket })).toEqual({ status: 'expired' })
    expect(h.updateFilters).toEqual([['account_id', 'acct-1'], ['id', 'cfg-before']])
    expect(h.insert).not.toHaveBeenCalled()
  })

  it('allows an explicitly started new connection, but leaves automatic replies off', async () => {
    h.configId = null
    const { ticket } = await call({ action: 'start' })
    expect(await call({ action: 'poll', ticket })).toMatchObject({ status: 'connected' })
    expect(h.insert).toHaveBeenCalledWith(expect.objectContaining({
      account_id: 'acct-1', provider: 'chatgpt', auto_reply_enabled: false,
    }))
  })
})
