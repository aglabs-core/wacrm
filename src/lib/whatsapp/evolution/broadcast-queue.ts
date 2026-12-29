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
  PACING_COLUMNS,
  nextAllowedAt,
  nextDelayMs,
  pacingFromConfig,
} from './pacing';
import { EvolutionApiError } from './client';

export * from './pacing';

/** WhatsApp offline: nobody is marked as failed, the queue tries again later. */
const OFFLINE_RETRY_MS = 5 * 60 * 1000;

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
    .select('id, account_id, aglabs_header_media_url')
    .eq('aglabs_queued', true)
    .eq('status', 'sending')
    .or(`aglabs_next_send_at.is.null,aglabs_next_send_at.lte.${nowIso}`)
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

async function sentInLastDay(db: SupabaseClient, accountId: string, now: number): Promise<number> {
  const { count } = await db
    .from('broadcast_recipients')
    .select('id, broadcasts!inner(account_id)', { count: 'exact', head: true })
    .eq('broadcasts.account_id', accountId)
    .gte('sent_at', new Date(now - DAY_MS).toISOString());
  return count ?? 0;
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
      await setNextSendAt(db, b.id, deps.now() + OFFLINE_RETRY_MS);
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

    let used = await sentInLastDay(db, b.account_id, deps.now());

    for (let i = 0; i < plan.planned.length; i++) {
      if (i > 0 && (await isPaused(db, b.id))) break;
      if (used >= pacing.dailyLimit) {
        out.limited = true;
        await setNextSendAt(db, b.id, deps.now() + DAILY_LIMIT_RETRY_MS);
        break;
      }
      const outcome = await sendOne(db, plan, plan.planned[i], deps);
      if (outcome === 'sent') {
        out.sent += 1;
        used += 1;
      } else if (outcome === 'failed') {
        out.failed += 1;
      } else {
        await setNextSendAt(db, b.id, deps.now() + OFFLINE_RETRY_MS);
        break;
      }

      const next = nextAllowedAt(deps.now() + nextDelayMs(pacing, deps.random), pacing);
      if (i === plan.planned.length - 1) break;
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
