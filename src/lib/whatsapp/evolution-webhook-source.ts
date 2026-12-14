// AG LABS: only the bridge that verified the instance secret can attach this
// context to its in-process Request. No client-controlled header grants it.
export type EvolutionWebhookScope = Readonly<{ accountId: string; phoneNumberId: string }>

export const verifiedEvolutionWebhooks = new WeakMap<Request, EvolutionWebhookScope>()
