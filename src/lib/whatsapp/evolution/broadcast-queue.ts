// AG LABS: server-side broadcast queue for Evolution accounts (issue #10).
// WhatsApp connected by QR code bans numbers that blast messages, so an
// Evolution broadcast is never sent in one go: it is queued, and the cron
// worker below sends one message at a time with a random pause and a
// per-account daily cap. Pacing settings live on whatsapp_config
// (migration 9002). See docs/aglabs/adr/0001.
import type { SupabaseClient } from '@supabase/supabase-js';

import {
  BroadcastError,
  finalizeBroadcastStatus,
  type BroadcastPlan,
} from '@/lib/whatsapp/broadcast-core';
import {
  claimBroadcastDelivery,
  planBroadcastResume,
  releaseBroadcastDelivery,
} from '@/lib/whatsapp/broadcast-resume';
import { sendTemplateMessage } from '@/lib/whatsapp/meta-api';
import { phoneVariants, isRecipientNotAllowedError } from '@/lib/whatsapp/phone-utils';
import { chunk } from '@/lib/supabase/paged-query';
import {
  DAILY_LIMIT_RETRY_MS,
  DAY_MS,
  FIRST_CONTACT_DAILY_LIMIT,
  PACING_COLUMNS,
  nextAllowedAt,
  nextDelayMs,
  pacingFromConfig,
} from './pacing';
import { EvolutionApiError } from './client';
import { evolutionSendComposing } from './send';

export * from './pacing';

/** A send that finds WhatsApp offline marks nobody as failed and tries again;
 * once the account is disconnected, the campaign stops until someone resumes. */
const OFFLINE_RETRY_MS = 5 * 60 * 1000;
/** A tick also takes what is due soon and waits for the exact moment, so the
 * pauses are really random instead of rounded to the cron's minute. */
const LOOK_AHEAD_MS = 40_000;
/** This many unexpected failures stop the campaign. */
const MAX_FAILURES = 3;
const NO_WHATSAPP = 'Este número não tem WhatsApp';
export const OPTED_OUT = 'Pediu para não receber campanhas';
/** Same name as in migration 9051. */
const OPT_OUT_TAG = 'não enviar campanhas';
const OPT_OUT_FOOTER = 'Se não quiser receber estas mensagens, responda SAIR.';

/**
 * Hand a broadcast to the queue instead of sending it now. Called from
 * deliverBroadcast's guard (public API, resume/retry) and by the wizard.
 * Recipients in the plan that had failed go back to pending, so
 * "retry failed" works the same way.
 */
export async function queueEvolutionBroadcast(
  db: SupabaseClient,
  plan: Pick<BroadcastPlan, 'broadcastId' | 'planned'>
): Promise<void> {
  for (const ids of chunk(plan.planned.map((r) => r.recipientRowId))) {
    await db
      .from('broadcast_recipients')
      .update({ status: 'pending', error_message: null })
      .in('id', ids)
      .eq('status', 'failed');
  }
  const { error } = await db
    .from('broadcasts')
    .update({
      status: 'sending',
      aglabs_queued: true,
      aglabs_pause_reason: null,
      aglabs_next_send_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', plan.broadcastId);
  if (error) throw new Error(error.message);
}

export interface QueueDeps {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  random: () => number;
}

const realDeps: QueueDeps = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  random: Math.random,
};

export interface QueueRunResult {
  broadcasts: number;
  sent: number;
  failed: number;
  limited: number;
}

/**
 * One cron tick: for each account with a due queued broadcast, send as
 * many messages as fit in `budgetMs`, pausing randomly between them.
 * Accounts run in parallel; one broadcast per account per tick, oldest
 * first. The delivery lock (broadcast-resume) keeps overlapping ticks
 * from sending the same recipient twice.
 */
export async function runEvolutionBroadcastQueue(
  db: SupabaseClient,
  budgetMs = 50_000,
  deps: QueueDeps = realDeps
): Promise<QueueRunResult> {
  const deadline = deps.now() + budgetMs;
  const result: QueueRunResult = { broadcasts: 0, sent: 0, failed: 0, limited: 0 };

  // A scheduled campaign joins the queue when its time comes.
  const nowIso = new Date(deps.now()).toISOString();
  const promoted = await db
    .from('broadcasts')
    .update({ status: 'sending', updated_at: nowIso })
    .eq('status', 'scheduled')
    .eq('aglabs_queued', true)
    .lte('aglabs_next_send_at', nowIso);
  if (promoted.error) throw new Error(promoted.error.message);

  const { data: due, error } = await db
    .from('broadcasts')
    .select('id, account_id, aglabs_header_media_url, aglabs_next_send_at')
    .eq('aglabs_queued', true)
    .eq('status', 'sending')
    .or(`aglabs_next_send_at.is.null,aglabs_next_send_at.lte.${new Date(deps.now() + LOOK_AHEAD_MS).toISOString()}`)
    .order('created_at', { ascending: true })
    .limit(100);
  if (error) throw new Error(error.message);

  const firstPerAccount = new Map<string, DueBroadcast>();
  for (const row of (due ?? []) as DueBroadcast[]) {
    if (!firstPerAccount.has(row.account_id)) firstPerAccount.set(row.account_id, row);
  }

  await Promise.all(
    [...firstPerAccount.values()].map(async (b) => {
      const r = await runOne(db, b, deadline, deps);
      result.broadcasts += 1;
      result.sent += r.sent;
      result.failed += r.failed;
      if (r.limited) result.limited += 1;
    })
  );
  return result;
}

interface DueBroadcast {
  id: string;
  account_id: string;
  aglabs_header_media_url: string | null;
  aglabs_next_send_at?: string | null;
}

async function setNextSendAt(db: SupabaseClient, id: string, at: number): Promise<void> {
  await db
    .from('broadcasts')
    .update({ aglabs_next_send_at: new Date(at).toISOString() })
    .eq('id', id);
}

/** "Pausar envio" takes the campaign out of the queue, also mid-tick. */
async function isPaused(db: SupabaseClient, id: string): Promise<boolean> {
  const { data } = await db.from('broadcasts').select('aglabs_queued').eq('id', id).maybeSingle();
  return data?.aglabs_queued === false;
}

/** Out of the queue until a person presses Retomar. */
async function stopCampaign(db: SupabaseClient, id: string, reason: 'disconnected' | 'failures'): Promise<void> {
  const { error } = await db
    .from('broadcasts')
    .update({ aglabs_queued: false, aglabs_pause_reason: reason, aglabs_next_send_at: new Date().toISOString() })
    .eq('id', id);
  if (error) throw new Error(error.message);
}

type One<T> = T | T[] | null;
const list = <T>(v: One<T> | undefined): T[] => (Array.isArray(v) ? v : v ? [v] : []);
type ContactFacts = {
  conversations?: One<{ last_inbound_at: string | null }>;
  contact_tags?: One<{ tags: One<{ name: string }> }>;
};
const hasWritten = (c: One<ContactFacts>) =>
  list(c).some((x) => list(x.conversations).some((v) => v.last_inbound_at !== null));

/** Campaign messages of the last 24h, and how many went to who never wrote. */
async function sentInLastDay(db: SupabaseClient, accountId: string, now: number): Promise<{ total: number; first: number }> {
  const { data, error } = await db
    .from('broadcast_recipients')
    .select('id, broadcasts!inner(account_id), contact:contacts(conversations(last_inbound_at))')
    .eq('broadcasts.account_id', accountId)
    .gte('sent_at', new Date(now - DAY_MS).toISOString())
    .limit(1000);
  // Unknown is not zero: without the count nothing goes out.
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as unknown as { contact: One<ContactFacts> }[];
  return { total: rows.length, first: rows.filter((r) => !hasWritten(r.contact)).length };
}

type Planned = BroadcastPlan['planned'][number];

/** Who already talks to the company goes first; who asked to stop goes out. */
async function sortAudience(db: SupabaseClient, planned: Planned[]): Promise<{ known: Planned[]; first: Planned[] }> {
  const facts = new Map<string, One<ContactFacts>>();
  for (const ids of chunk(planned.map((p) => p.recipientRowId))) {
    const { data, error } = await db
      .from('broadcast_recipients')
      .select('id, contact:contacts(conversations(last_inbound_at), contact_tags(tags(name)))')
      .in('id', ids);
    if (error) throw new Error(error.message);
    for (const r of (data ?? []) as unknown as { id: string; contact: One<ContactFacts> }[]) facts.set(r.id, r.contact);
  }
  const out: { known: Planned[]; first: Planned[] } = { known: [], first: [] };
  const optedOut: string[] = [];
  for (const p of planned) {
    const contact = facts.get(p.recipientRowId) ?? null;
    const tags = list(contact).flatMap((c) => list(c.contact_tags)).flatMap((t) => list(t.tags));
    if (tags.some((t) => t.name.trim().toLowerCase() === OPT_OUT_TAG)) optedOut.push(p.recipientRowId);
    else (hasWritten(contact) ? out.known : out.first).push(p);
  }
  for (const ids of chunk(optedOut)) {
    const { error } = await db.from('broadcast_recipients').update({ status: 'failed', error_message: OPTED_OUT }).in('id', ids);
    if (error) throw new Error(error.message);
  }
  return out;
}

async function tooManyFailures(db: SupabaseClient, id: string): Promise<boolean> {
  const { count } = await db
    .from('broadcast_recipients')
    .select('id', { count: 'exact', head: true })
    .eq('broadcast_id', id)
    .eq('status', 'failed')
    .not('error_message', 'in', `("${NO_WHATSAPP}","${OPTED_OUT}","No valid phone number on contact")`);
  return (count ?? 0) >= MAX_FAILURES;
}

async function runOne(
  db: SupabaseClient,
  b: DueBroadcast,
  deadline: number,
  deps: QueueDeps
): Promise<{ sent: number; failed: number; limited: boolean }> {
  const out = { sent: 0, failed: 0, limited: false };
  if (!(await claimBroadcastDelivery(db, b.account_id, b.id, new Date(deps.now())))) return out;

  try {
    const { data: config } = await db
      .from('whatsapp_config')
      .select(`status, ${PACING_COLUMNS}`)
      .eq('account_id', b.account_id)
      .maybeSingle();
    const pacing = pacingFromConfig(config as Record<string, unknown> | null);
    const opensAt = nextAllowedAt(deps.now(), pacing);
    if (opensAt > deps.now()) {
      await setNextSendAt(db, b.id, opensAt);
      return out;
    }
    if (config && (config as { status?: string }).status === 'disconnected') {
      await stopCampaign(db, b.id, 'disconnected');
      return out;
    }

    let plan: BroadcastPlan;
    try {
      ({ plan } = await planBroadcastResume(db, b.account_id, b.id, 'pending'));
    } catch (e) {
      if (e instanceof BroadcastError && e.code === 'nothing_to_resume') {
        await finalizeBroadcastStatus(db, b.id);
        return out;
      }
      throw e;
    }
    if (b.aglabs_header_media_url && plan.templateRow) {
      plan = { ...plan, templateRow: { ...plan.templateRow, header_media_url: b.aglabs_header_media_url } };
    }

    const body = plan.templateRow?.body_text ?? '';
    const footer = plan.templateRow?.footer_text ?? '';
    if (plan.templateRow && !/\bsair\b/i.test(`${body} ${footer}`)) {
      plan = { ...plan, templateRow: { ...plan.templateRow, footer_text: [footer, OPT_OUT_FOOTER].filter(Boolean).join('\n') } };
    }

    const today = await sentInLastDay(db, b.account_id, deps.now());
    const audience = await sortAudience(db, plan.planned);
    const planned = [...audience.known, ...audience.first];

    const due = b.aglabs_next_send_at ? Date.parse(b.aglabs_next_send_at) : 0;
    if (due > deps.now()) await deps.sleep(due - deps.now());

    for (let i = 0; i < planned.length; i++) {
      const isFirst = i >= audience.known.length;
      if (await isPaused(db, b.id)) break;
      if (today.total >= pacing.dailyLimit || (isFirst && today.first >= FIRST_CONTACT_DAILY_LIMIT)) {
        out.limited = true;
        await setNextSendAt(db, b.id, deps.now() + DAILY_LIMIT_RETRY_MS);
        break;
      }
      const outcome = await sendOne(db, plan, planned[i], deps);
      if (outcome === 'sent') {
        out.sent += 1;
        today.total += 1;
        if (isFirst) today.first += 1;
      } else if (outcome === 'failed') {
        out.failed += 1;
        if (await tooManyFailures(db, b.id)) {
          await stopCampaign(db, b.id, 'failures');
          break;
        }
      } else {
        await setNextSendAt(db, b.id, deps.now() + OFFLINE_RETRY_MS);
        break;
      }

      const next = nextAllowedAt(deps.now() + nextDelayMs(pacing, deps.random, today.total), pacing);
      if (i === planned.length - 1) break;
      if (next > deadline) {
        await setNextSendAt(db, b.id, next);
        break;
      }
      await deps.sleep(next - deps.now());
    }

    await finalizeBroadcastStatus(db, b.id);
    return out;
  } catch (e) {
    console.error('[aglabs/broadcast-queue]', b.id, e instanceof Error ? e.message : e);
    return out;
  } finally {
    await releaseBroadcastDelivery(db, b.id);
  }
}

/** The number is not connected: this message certainly did not go out. */
function isOffline(e: unknown): boolean {
  return e instanceof EvolutionApiError && !e.timedOut && /connection closed|not connected|disconnected/i.test(e.message);
}

/** Losing "sent" would send the same message again on the next tick. */
async function saveOutcome(db: SupabaseClient, id: string, row: Record<string, unknown>, deps: QueueDeps): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const { error } = await db.from('broadcast_recipients').update(row).eq('id', id);
    if (!error) return;
    if (attempt === 4) throw new Error(`recipient ${id} not saved: ${error.message}`);
    await deps.sleep(attempt * 500);
  }
}

async function sendOne(
  db: SupabaseClient,
  plan: BroadcastPlan,
  recipient: BroadcastPlan['planned'][number],
  deps: QueueDeps
): Promise<'sent' | 'failed' | 'offline'> {
  let messageId: string | null = null;
  let lastError: string | null = null;
  // "digitando…" for a few seconds, as when the team writes by hand.
  const typingMs = Math.round(3000 + deps.random() * 5000);
  await evolutionSendComposing({
    phoneNumberId: plan.phoneNumberId,
    accessToken: plan.accessToken,
    to: recipient.phone,
    delayMs: typingMs,
  }).catch(() => undefined);
  await deps.sleep(typingMs);
  for (const variant of phoneVariants(recipient.phone)) {
    try {
      const r = await sendTemplateMessage({
        accountId: plan.accountId,
        phoneNumberId: plan.phoneNumberId,
        accessToken: plan.accessToken,
        to: variant,
        templateName: plan.templateName,
        language: plan.templateLanguage,
        template: plan.templateRow ?? undefined,
        params: recipient.params,
      });
      messageId = r.messageId;
      lastError = null;
      break;
    } catch (e) {
      if (isOffline(e)) return 'offline';
      lastError = e instanceof Error ? e.message : 'Unknown error';
      if (/"exists":\s*false/.test(lastError)) lastError = NO_WHATSAPP;
      if (!isRecipientNotAllowedError(lastError)) break;
    }
  }

  await saveOutcome(
    db,
    recipient.recipientRowId,
    messageId
      ? { status: 'sent', sent_at: new Date().toISOString(), whatsapp_message_id: messageId, error_message: null }
      : { status: 'failed', error_message: lastError || 'Unknown error' },
    deps
  );
  return messageId !== null ? 'sent' : 'failed';
}
