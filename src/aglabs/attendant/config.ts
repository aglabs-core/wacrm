// AG LABS: the customer-facing agent a company gets from AG LABS (Bia,
// Jasmim…), kept apart from ai_configs, which stays the AI the company
// connects for Tom and for the native agent. Server only.
import { aiAllowed } from '@/aglabs/billing/ledger'
import type { SupabaseClient } from '@supabase/supabase-js';
import { decrypt } from '@/lib/whatsapp/encryption';
import { AiKeyUnreadableError } from '@/lib/ai/config';
import type { AiConfig } from '@/lib/ai/types';
import { type AccountModule, accountModules } from '@/aglabs/modules/account-modules';

/** The agent gets the tools of the modules its company has (MODULOS.md). */
export type AttendantModule = AccountModule;

export interface Attendant {
  accountId: string;
  name: string;
  /** Answers customers: enabled by AG LABS and not paused by the company. */
  active: boolean;
  enabled: boolean;
  paused: boolean;
  maxRepliesPerConversation: number;
  handoffUserId: string | null;
  modules: AttendantModule[];
  agendaNoticeHours: number;
  agendaHorizonDays: number;
  /** Provider settings for generateReply (external agent, no BYO prompt).
   *  `id` names the managed agent, never an ai_configs row. */
  ai: AiConfig & { id: string };
}

/** What a browser session may see: no endpoint and no key. */
export interface AttendantSummary {
  managed: true;
  name: string;
  enabled: boolean;
  paused: boolean;
  modules: AttendantModule[];
  /** Active message-level automations: while any exists the agent stands
   *  down (upstream rule against double replies), so the dashboard warns. */
  blockingAutomations: string[];
}

const COLUMNS =
  'account_id,name,base_url,model,api_key,enabled,paused,max_replies_per_conversation,handoff_user_id,agenda_notice_hours,agenda_horizon_days';

type Row = {
  account_id: string;
  name: string;
  base_url: string;
  model: string;
  api_key: string;
  enabled: boolean;
  paused: boolean;
  max_replies_per_conversation: number;
  handoff_user_id: string | null;
  agenda_notice_hours: number;
  agenda_horizon_days: number;
};

/** The company's managed agent, or null when it uses the native one. */
export async function loadAttendant(
  db: SupabaseClient,
  accountId: string
): Promise<Attendant | null> {
  if (!aiAllowed(accountId)) return null
  const [{ data, error }, modules] = await Promise.all([
    db.from('aglabs_attendants').select(COLUMNS).eq('account_id', accountId).maybeSingle(),
    accountModules(db, accountId),
  ]);
  if (error) throw error;
  if (!data) return null;
  const row = data as Row;
  let apiKey: string;
  try {
    apiKey = decrypt(row.api_key);
  } catch (err) {
    throw new AiKeyUnreadableError(err);
  }
  const ai = {
    id: `aglabs-attendant:${row.account_id}`,
    provider: 'openai_compatible' as const,
    model: row.model,
    baseUrl: row.base_url,
    apiKey,
    systemPrompt: null,
    isActive: row.enabled,
    autoReplyEnabled: row.enabled && !row.paused,
    autoReplyMaxPerConversation: row.max_replies_per_conversation,
    handoffAgentId: null,
    embeddingsApiKey: null,
  };
  return {
    accountId: row.account_id,
    name: row.name,
    active: row.enabled && !row.paused,
    enabled: row.enabled,
    paused: row.paused,
    maxRepliesPerConversation: row.max_replies_per_conversation,
    handoffUserId: row.handoff_user_id,
    modules,
    agendaNoticeHours: row.agenda_notice_hours,
    agendaHorizonDays: row.agenda_horizon_days,
    ai,
  };
}

/** Still answering? Checked again right before sending a reply. */
export async function isAttendantActive(db: SupabaseClient, accountId: string): Promise<boolean> {
  const { data, error } = await db
    .from('aglabs_attendants')
    .select('account_id')
    .eq('account_id', accountId)
    .eq('enabled', true)
    .eq('paused', false)
    .maybeSingle();
  if (error) throw error;
  return !!data;
}

/** Message-level automations that make any auto-reply stand down
 *  (src/lib/ai/auto-reply.ts). */
export async function blockingAutomations(db: SupabaseClient, accountId: string): Promise<string[]> {
  const { data, error } = await db
    .from('automations')
    .select('name')
    .eq('account_id', accountId)
    .eq('is_active', true)
    .in('trigger_type', ['new_message_received', 'keyword_match'])
    .limit(10);
  if (error) throw error;
  return (data ?? []).map((r) => r.name as string);
}

/** Summary without secrets, for the dashboard. Never decrypts. */
export async function loadAttendantSummary(
  db: SupabaseClient,
  accountId: string
): Promise<AttendantSummary | null> {
  const [{ data, error }, modules, blocking] = await Promise.all([
    db
      .from('aglabs_attendants')
      .select('name,enabled,paused')
      .eq('account_id', accountId)
      .maybeSingle(),
    accountModules(db, accountId),
    blockingAutomations(db, accountId),
  ]);
  if (error) throw error;
  if (!data) return null;
  return {
    managed: true,
    name: data.name as string,
    enabled: data.enabled as boolean,
    paused: data.paused as boolean,
    modules,
    blockingAutomations: blocking,
  };
}
