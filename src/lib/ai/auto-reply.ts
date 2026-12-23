import { supabaseAdmin } from './admin-client'
import { isAutoReplyConnectionCurrent, loadAiConfig } from './config'
import { buildReplyContext } from './context'
import { retrieveKnowledge } from './knowledge'
import { generateReply } from './generate'
import { buildSystemPrompt } from './defaults'
import { buildHandoffSummary } from './handoff'
import { runAgentTools } from '@/aglabs/agent/run-tools' // AG LABS
import { isAttendantActive, loadAttendant } from '@/aglabs/attendant/config' // AG LABS
import { attendantSystemPrompt, finishAttendantHandoff } from '@/aglabs/attendant/turn' // AG LABS
import { safeAttendantReply } from '@/aglabs/attendant/guard' // AG LABS
import { autoResumeIfIdle } from '@/aglabs/attendant/auto-resume' // AG LABS
import { loadHandoffSettings } from '@/aglabs/attendant/handoff-settings' // AG LABS
import { ROBOT_SENTINEL, type RobotReason } from '@/aglabs/attendant/robot' // AG LABS
import { SILENCE_SENTINEL } from '@/aglabs/attendant/prompt' // AG LABS
import { checkRobot, freshReplyCount, pauseForRobot } from '@/aglabs/attendant/robot-pause' // AG LABS
import { withCompanyName } from '@/aglabs/ai/company' // AG LABS
import { logAiUsage } from './usage'
import { latestUserMessage } from './query'
import {
  engineSendText,
  loadAccountMetaCredentials,
} from '@/lib/flows/meta-send'
import { sendTypingIndicator } from '@/lib/whatsapp/meta-api'
import { checkRateLimit, RATE_LIMITS } from '@/lib/rate-limit'

/** AG LABS: the turn running on a conversation and what arrived meanwhile. */
interface Turn {
  /** Inbound WhatsApp ids ('' when unknown) that arrived during the turn. */
  pending: string[]
}
const inFlight = new Map<string, Turn>()
/** Each round answers new customer messages; this only bounds a runaway. */
const MAX_ROUNDS = 8
/** Discarding a fresh reply to fold in new messages: at most this many
 *  times in a row, so a customer typing fast still gets an answer. */
const MAX_SUPERSEDED = 2

interface RoundResult {
  /** `superseded`: new messages arrived before the send; nothing was sent.
   *  `ignored`: an automatic message that gets no answer. */
  outcome: 'sent' | 'superseded' | 'ignored'
  customerIds: string[]
}

interface DispatchArgs {
  /** Tenancy key — drives config, contact, and whatsapp_config lookups. */
  accountId: string
  conversationId: string
  contactId: string
  /** The account's WhatsApp config owner, used for the outbound send's
   *  audit columns (mirrors how the flow runner passes it through). */
  configOwnerUserId: string
  /** Meta's wamid of the customer message we're replying to. When set,
   *  a typing indicator (which also marks it read) is shown while the
   *  reply is generated. Optional so older callers keep working. */
  inboundMessageId?: string
}

/**
 * AI auto-reply for a freshly-arrived inbound message.
 *
 * Invoked from the WhatsApp webhook's `after()` block, only when no
 * deterministic flow consumed the message (flows win). Mirrors the flow
 * runner's contract: it owns its try/catch and NEVER throws — a failing
 * or slow LLM call must not affect the webhook's 200 to Meta.
 *
 * Eligibility gates (any → silent no-op):
 *   - AI off / auto-reply disabled for the account
 *   - a human agent is assigned (they own the thread)
 *   - auto-reply was disabled for this conversation (prior handoff)
 *   - the per-conversation reply cap is reached
 *   - there's nothing to reply to
 *
 * The 24h WhatsApp session window is inherently open here — we're
 * reacting to a customer message that just landed — so no separate
 * window check is needed.
 */
export async function dispatchInboundToAiReply(
  args: DispatchArgs,
): Promise<void> {
  // AG LABS: one AI turn per conversation at a time. Every inbound used to
  // start its own turn, so a customer writing two messages in a row got
  // two answers (the second repeating the first), and two messages in the
  // same second could both be answered with the same text. A message that
  // lands while a turn runs is queued on it instead: the turn answers it
  // next, with its own previous reply already in the history.
  const running = inFlight.get(args.conversationId)
  if (running) {
    running.pending.push(args.inboundMessageId ?? '')
    return
  }
  const turn: Turn = { pending: [] }
  inFlight.set(args.conversationId, turn)
  try {
    let newest = args.inboundMessageId ? [args.inboundMessageId] : []
    let superseded = 0
    for (let round = 1; ; round++) {
      const result = await replyOnce(args, newest, turn, superseded < MAX_SUPERSEDED)
      if (!result) return // a gate stopped the turn, or it failed
      const covered = (id: string) => !!id && result.customerIds.includes(id)
      const arrived = turn.pending
        .splice(0)
        .filter((id) => result.outcome === 'superseded' || !covered(id))
      if (!arrived.length) return
      if (round >= MAX_ROUNDS) {
        console.warn('[ai auto-reply] still busy after', MAX_ROUNDS, 'rounds; leaving the rest', { conversationId: args.conversationId })
        return
      }
      superseded = result.outcome === 'superseded' ? superseded + 1 : 0
      newest = [
        ...(result.outcome === 'superseded' ? newest : []),
        ...arrived.filter(Boolean),
      ]
    }
  } finally {
    inFlight.delete(args.conversationId)
  }
}

async function replyOnce(
  args: DispatchArgs,
  newest: string[],
  turn: Turn,
  mayFoldIn: boolean,
): Promise<RoundResult | undefined> {
  const { accountId, conversationId, contactId, configOwnerUserId } = args
  // AG LABS: the typing indicator goes on the latest message of the round.
  const inboundMessageId = newest.at(-1) ?? args.inboundMessageId

  try {
    const db = supabaseAdmin()

    // AG LABS: a company with an agent managed by AG LABS (Bia, Jasmim…)
    // answers only through it; ai_configs stays Tom's and the native agent's.
    const attendant = await loadAttendant(db, accountId)
    if (attendant && !attendant.active) return
    const config = attendant ? attendant.ai : await loadAiConfig(db, accountId)
    if (!config || !config.autoReplyEnabled) return

    // Deterministic, user-configured responders win over the LLM — the
    // caller already excludes messages a Flow consumed. Message-level
    // automations (`new_message_received` / `keyword_match`) are
    // dispatched independently for this same inbound and may send their
    // own reply, so if the account has any active one we stand down to
    // avoid double-texting the customer. (Relationship triggers like
    // `first_inbound_message` don't count — they're not per-message
    // auto-responders.)
    const { data: autoResponders } = await db
      .from('automations')
      .select('id')
      .eq('account_id', accountId)
      .eq('is_active', true)
      .in('trigger_type', ['new_message_received', 'keyword_match'])
      .limit(1)
    if (autoResponders && autoResponders.length > 0) return

    const { data: conv, error: convErr } = await db
      .from('conversations')
      .select('assigned_agent_id, ai_autoreply_disabled, ai_reply_count')
      .eq('id', conversationId)
      .maybeSingle()
    if (convErr || !conv) return
    // AG LABS: a handoff the team left idle comes back to the AI (native or
    // managed), after the company's Transferências time (9036).
    if (
      conv.ai_autoreply_disabled &&
      (await autoResumeIfIdle(db, {
        accountId,
        conversationId,
        autoResumeMinutes: (await loadHandoffSettings(db, accountId)).autoResumeMinutes,
      }))
    ) {
      conv.assigned_agent_id = null
      conv.ai_autoreply_disabled = false
      conv.ai_reply_count = 0
    }
    if (conv.assigned_agent_id) return // a human owns this thread
    if (conv.ai_autoreply_disabled) return // handed off / turned off here
    // AG LABS: another company's robot never gets into a conversation with
    // ours (17/12/2026), and the cap counts a stretch, not a lifetime.
    const pauseRobot = (reason: RobotReason) =>
      pauseForRobot(db, {
        accountId,
        conversationId,
        contactId,
        agentName: attendant?.name ?? 'A IA',
        handoffUserId: attendant ? attendant.handoffUserId : config.handoffAgentId,
        reason,
      })
    conv.ai_reply_count = await freshReplyCount(db, {
      accountId,
      conversationId,
      replyCount: conv.ai_reply_count ?? 0,
    })
    const robot = await checkRobot(db, {
      conversationId,
      newestIds: newest,
      replyCount: conv.ai_reply_count,
    })
    if (robot?.action === 'pause') return void (await pauseRobot(robot.reason))
    if (robot?.action === 'ignore') return { outcome: 'ignored', customerIds: newest }
    // Cheap early-out; the authoritative cap check is the atomic claim
    // below (this read can race a concurrent inbound).
    if (conv.ai_reply_count >= config.autoReplyMaxPerConversation) {
      // AG LABS: tell the team instead of leaving the customer in silence.
      if (attendant) await pauseRobot('limit')
      return
    }

    // AG LABS: the messages this round answers go last (see buildReplyContext).
    const { messages, customerIds } = await buildReplyContext(db, conversationId, newest)
    if (messages.length === 0) return

    // Account-wide throttle on the shared BYO key. The per-conversation
    // cap bounds one thread; this bounds a burst across many threads (a
    // marketing blast landing 200 replies at once) so we never run the
    // owner's key past the provider's rate limit. Over the limit → skip
    // the auto-reply; the inbound still sits in the inbox for a human.
    const acctLimit = checkRateLimit(
      `ai-autoreply:${accountId}`,
      RATE_LIMITS.aiAutoReplyAccount,
    )
    if (!acctLimit.success) {
      console.warn(
        `[ai auto-reply] account ${accountId} hit the per-account rate limit — skipping this inbound.`,
      )
      return
    }

    // AG LABS: a managed agent is gated by its own switch, not ai_configs.
    const stillEnabled = () =>
      attendant
        ? isAttendantActive(db, accountId)
        : isAutoReplyConnectionCurrent(db, accountId, config.id)
    if (!(await stillEnabled())) return

    // Every gate has passed — we're committed to attempting a reply, so
    // show the customer "typing…" (and mark their message read) while the
    // retrieval + LLM round trips run. Meta clears the indicator after
    // 25 s or when our reply lands, whichever is first, so there's
    // nothing to undo on the handoff / no-text path. Strictly
    // best-effort: a failed indicator must never cost us the reply.
    if (inboundMessageId) {
      await showTypingIndicator(db, accountId, inboundMessageId)
    }

    // Ground the reply in the account's knowledge base (best-effort).
    // AG LABS: a managed agent brings its own knowledge and behaviour; the
    // CRM only adds who is talking, the time and how to reach its tools.
    const systemPrompt = attendant
      ? await attendantSystemPrompt(db, attendant, conversationId, contactId)
      : buildSystemPrompt({
          userPrompt: await withCompanyName(db, accountId, config.systemPrompt), // AG LABS
          mode: 'auto_reply',
          knowledge: await retrieveKnowledge(
            db,
            accountId,
            config,
            latestUserMessage(messages),
          ),
        })

    if (!(await stillEnabled())) return

    const generated = await generateReply({
      config,
      systemPrompt,
      messages,
    })
    const { handoff, usage } = generated
    // AG LABS: nothing to say and nothing for the team to do (the customer
    // is answering the team, only thanking, or a company writes to the
    // clinic): no message, no handoff, no notification (22/12/2026).
    if (attendant && generated.text?.includes(SILENCE_SENTINEL)) {
      void logAiUsage(db, { accountId, conversationId, mode: 'auto_reply', provider: config.provider, model: config.model, usage })
      console.info('[aglabs attendant] silent turn', { conversationId })
      return
    }
    // AG LABS: the agent recognised a machine on the other side.
    if (attendant && generated.text?.includes(ROBOT_SENTINEL)) {
      if (await stillEnabled()) await pauseRobot('model')
      return
    }
    // AG LABS: a managed agent's plumbing (errors, tool calls, slash
    // commands) never reaches the customer; the turn hands off instead.
    const text = attendant ? (safeAttendantReply(generated.text) ?? '') : generated.text
    if (attendant && generated.text?.trim() && !text) {
      console.warn('[aglabs attendant] reply blocked by guard; handing off', { conversationId })
    }

    // Record token spend on the account's BYO key. Fire-and-forget so it
    // never adds latency to the customer-facing send: `logAiUsage`
    // swallows its own errors, so the floating promise can't reject.
    // Logged regardless of handoff — the provider call happened either
    // way.
    void logAiUsage(db, {
      accountId,
      conversationId,
      mode: 'auto_reply',
      provider: config.provider,
      model: config.model,
      usage,
    })

    // A disconnect while retrieval or generation was running must not
    // leave a native reply, handoff, or tools job behind.
    if (!(await stillEnabled())) return

    // AG LABS: the agent's tools (Funil, contact card), alongside the send.
    // With a managed agent they run on Tom's AI, never on the agent's.
    void (async () => {
      const toolConfig = attendant
        ? await loadAiConfig(db, accountId).catch(() => null)
        : config
      if (toolConfig) {
        await runAgentTools({ db, accountId, conversationId, contactId, userId: configOwnerUserId, config: toolConfig, messages, reply: text })
      }
    })().catch(() => undefined)

    // AG LABS: the managed agent says goodbye before handing off.
    if (attendant && (handoff || !text)) {
      // The goodbye counts as a reply in the team's note ("após 1 resposta",
      // not "sem responder").
      let farewell = 0
      if (text) {
        const { data: claimed } = await db.rpc('claim_ai_reply_slot', {
          conversation_id: conversationId,
          max_replies: config.autoReplyMaxPerConversation,
        })
        if (claimed === true && (await isAttendantActive(db, accountId))) {
          await engineSendText({ accountId, userId: configOwnerUserId, conversationId, contactId, text, aiGenerated: true })
          farewell = 1
        }
      }
      await finishAttendantHandoff(db, attendant, {
        conversationId,
        contactId,
        messages,
        replyCount: (conv.ai_reply_count ?? 0) + farewell,
      })
      return
    }

    if (handoff || !text) {
      // The model can't (or shouldn't) answer — stop auto-replying on
      // this thread and hand it to a human. We (a) pause the bot here
      // (sticky until re-enabled), (b) route the conversation to the
      // configured handoff agent — null leaves it in the shared queue —
      // and (c) leave a short internal note so whoever picks it up has
      // context. Assigning fires the `on_conversation_assigned` trigger,
      // which notifies the agent.
      const summary = buildHandoffSummary({
        messages,
        replyCount: conv.ai_reply_count ?? 0,
      })
      await db
        .from('conversations')
        .update({ ai_autoreply_disabled: true, ai_handoff_summary: summary })
        .eq('id', conversationId)
      // Only set the assignee when a target is configured AND the thread
      // isn't already owned — never stomp an existing human assignment.
      if (config.handoffAgentId) {
        await db
          .from('conversations')
          .update({ assigned_agent_id: config.handoffAgentId })
          .eq('id', conversationId)
          .is('assigned_agent_id', null)
      }
      return
    }

    // AG LABS: something new arrived while we generated: answer it all at
    // once in the next round instead of sending a reply that ignores it.
    const answered = customerIds.length ? customerIds : inboundMessageId ? [inboundMessageId] : []
    if (mayFoldIn && turn.pending.some((id) => !id || !answered.includes(id))) {
      return { outcome: 'superseded', customerIds: answered }
    }

    if (
      !turn.pending.length &&
      answered.length &&
      (await hasNewerInbound(db, conversationId, answered))
    ) {
      return
    }

    // Atomically claim a reply slot: the cap check + increment happen in
    // one UPDATE, so concurrent inbounds can never overshoot the cap. If
    // another inbound just took the last slot, `claimed` is false and we
    // skip the send. (We consume a slot slightly before the send lands —
    // fail-safe: under-reply rather than over-reply.)
    const { data: claimed, error: claimErr } = await db.rpc(
      'claim_ai_reply_slot',
      {
        conversation_id: conversationId,
        max_replies: config.autoReplyMaxPerConversation,
      },
    )
    if (claimErr) {
      // A real error here (vs. losing the cap race) is almost always a
      // deploy issue — e.g. `claim_ai_reply_slot` not EXECUTE-able by the
      // service role, or the migration not applied. Log it loudly: a
      // silent return makes "auto-reply never fires" undiagnosable.
      console.error('[ai auto-reply] claim_ai_reply_slot failed:', claimErr)
      return
    }
    if (claimed !== true || !(await stillEnabled())) return

    await engineSendText({
      accountId,
      userId: configOwnerUserId,
      conversationId,
      contactId,
      text,
      aiGenerated: true,
    })
    return { outcome: 'sent', customerIds: answered }
  } catch (err) {
    console.error('[ai auto-reply] dispatch failed:', err)
  }
}

/** A customer message newer than the ones this reply answers exists (it
 *  belongs to another run). AG LABS: compares with every answered id, since
 *  two messages sent in the same second tie on created_at. */
async function hasNewerInbound(
  db: ReturnType<typeof supabaseAdmin>,
  conversationId: string,
  answeredIds: string[],
): Promise<boolean> {
  const { data, error } = await db
    .from('messages')
    .select('message_id')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'customer')
    .order('created_at', { ascending: false })
    .limit(1)
  if (error || !data || data.length === 0) return false
  return !answeredIds.includes(data[0].message_id)
}

/**
 * Best-effort "typing…" for the inbound we're about to answer. Swallows
 * every failure (no WhatsApp config, bad token, Meta 4xx) with a warning
 * — the indicator is cosmetic, the reply is not.
 */
async function showTypingIndicator(
  db: ReturnType<typeof supabaseAdmin>,
  accountId: string,
  inboundMessageId: string,
): Promise<void> {
  try {
    const { phoneNumberId, accessToken } = await loadAccountMetaCredentials(
      db,
      accountId,
    )
    await sendTypingIndicator({
      phoneNumberId,
      accessToken,
      messageId: inboundMessageId,
    })
  } catch (err) {
    console.warn('[ai auto-reply] typing indicator failed (continuing):', err)
  }
}
