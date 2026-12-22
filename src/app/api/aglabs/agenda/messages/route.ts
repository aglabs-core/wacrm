// AG LABS: Agenda → Configurações → Mensagens automáticas. Off by default;
// the default text lives in the code until the company edits it.
import { toErrorResponse } from '@/lib/auth/account';
import { canEditSettings } from '@/lib/auth/roles';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { boundedJson, hidden, json, requireAgenda } from '@/aglabs/agenda/http';
import {
  MESSAGE_INFO,
  MESSAGE_KINDS,
  MESSAGE_VARIABLES,
  isMessageKind,
} from '@/aglabs/agenda/messages';

export const dynamic = 'force-dynamic';

async function load(accountId: string) {
  const { data, error } = await supabaseAdmin()
    .from('aglabs_agenda_messages')
    .select('kind,enabled,body')
    .eq('account_id', accountId);
  if (error) throw error;
  const saved = new Map((data ?? []).map((r) => [r.kind as string, r]));
  return MESSAGE_KINDS.map((kind) => {
    const row = saved.get(kind);
    const info = MESSAGE_INFO[kind];
    return {
      kind,
      label: info.label,
      description: info.description,
      defaultBody: info.body,
      body: (row?.body as string | null) || info.body,
      enabled: row?.enabled === true,
    };
  });
}

export async function GET() {
  try {
    const ctx = await requireAgenda('agent');
    if (!ctx) return hidden();
    return json({
      messages: await load(ctx.accountId),
      variables: MESSAGE_VARIABLES,
      canEdit: canEditSettings(ctx.role),
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function PUT(req: Request) {
  try {
    const ctx = await requireAgenda('admin');
    if (!ctx) return hidden();
    let input: { kind?: unknown; enabled?: unknown; body?: unknown };
    try {
      input = (await boundedJson(req)) as typeof input;
    } catch {
      return json({ error: 'Pedido inválido.' }, 400);
    }
    if (!isMessageKind(input.kind))
      return json({ error: 'Mensagem desconhecida.' }, 400);
    if (input.enabled !== undefined && typeof input.enabled !== 'boolean')
      return json({ error: 'Pedido inválido.' }, 400);
    let body: string | null | undefined;
    if (input.body !== undefined) {
      if (input.body !== null && typeof input.body !== 'string')
        return json({ error: 'Texto inválido.' }, 400);
      const trimmed = (input.body ?? '').trim();
      if (trimmed.length > 1000)
        return json(
          { error: 'Texto longo demais (máximo 1.000 caracteres).' },
          400
        );
      // Empty or the default text: keep following the default.
      body =
        !trimmed || trimmed === MESSAGE_INFO[input.kind].body ? null : trimmed;
    }
    const db = supabaseAdmin();
    const { data: current, error: currentError } = await db
      .from('aglabs_agenda_messages')
      .select('enabled,enabled_at,body')
      .eq('account_id', ctx.accountId)
      .eq('kind', input.kind)
      .maybeSingle();
    if (currentError) throw currentError;
    const enabled = input.enabled ?? current?.enabled ?? false;
    const now = new Date().toISOString();
    const { error } = await db.from('aglabs_agenda_messages').upsert({
      account_id: ctx.accountId,
      kind: input.kind,
      enabled,
      enabled_at: enabled
        ? current?.enabled
          ? current.enabled_at
          : now
        : null,
      body: body === undefined ? (current?.body ?? null) : body,
      updated_at: now,
      updated_by: ctx.userId,
    });
    if (error) throw error;
    return json({ messages: await load(ctx.accountId) });
  } catch (error) {
    return toErrorResponse(error);
  }
}
