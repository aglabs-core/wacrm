// AG LABS: Tom's campaigns. The model proposes who and what; everything
// that reaches a customer is resolved here from the account's own data
// (template, image, audience, count) and shown on the card. Nothing is
// sent until the person confirms, and the confirmation is refused when the
// number of people changed after the card was shown. Sending reuses the
// CRM's own paths: the paced queue on QR Code, the resumable delivery on
// the official API.
import { after } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { hasMinRole, type AccountRole } from '@/lib/auth/roles';
import { supabaseAdmin } from '@/lib/ai/admin-client';
import { resolveAudienceContacts, type AudienceConfig } from '@/lib/broadcast-audience';
import { contactVariableValue, isContactVariableField } from '@/lib/broadcast-variables';
import { isUniqueViolation } from '@/lib/contacts/dedupe';
import { fetchAllInChunks } from '@/lib/supabase/paged-query';
import { deliverBroadcast, finalizeBroadcastStatus } from '@/lib/whatsapp/broadcast-core';
import { claimBroadcastDelivery, planBroadcastResume, releaseBroadcastDelivery } from '@/lib/whatsapp/broadcast-resume';
import { PACING_COLUMNS, brasiliaInstant, etaText, nextAllowedAt, pacingFromConfig, scheduleProblem, whenText } from '@/lib/whatsapp/evolution/pacing';
import { whatsappProviderOf } from '@/lib/whatsapp/evolution/provider';
import { localTemplateId } from '@/lib/whatsapp/evolution/template';
import { isValidE164, normalizePhone } from '@/lib/whatsapp/phone-utils';
import { extractTemplateVariables, validateTemplatePayload } from '@/lib/whatsapp/template-validators';
import type { Contact, MessageTemplate } from '@/types';
import type { CampaignAction } from './protocol';

export type Actor = { accountId: string; userId: string; role: AccountRole; supabase: SupabaseClient };

interface Prepared {
  action: CampaignAction;
  contacts: Contact[];
  evolution: boolean;
  template: MessageTemplate | null;
  audience: AudienceConfig;
}

/** Why the campaign can't go as asked, in words for the person. */
export class CampaignProblem extends Error {}

const MAX_RECIPIENTS = 5000;

export async function prepareCampaign(actor: Actor, action: CampaignAction, imageUrl: string | null): Promise<Prepared> {
  const { supabase, accountId } = actor;
  if (!hasMinRole(actor.role, 'agent')) throw new CampaignProblem('Seu acesso é somente para leitura.');

  const { data: wa, error: waError } = await supabase
    .from('whatsapp_config')
    .select(`phone_number_id, provider, status, ${PACING_COLUMNS}`)
    .eq('account_id', accountId)
    .maybeSingle();
  if (waError) throw waError;
  if (!wa || wa.status !== 'connected')
    throw new CampaignProblem('O WhatsApp não está conectado. Conecte em Configurações → WhatsApp e me peça de novo.');
  const evolution = whatsappProviderOf(wa) === 'evolution';
  const pacing = pacingFromConfig(wa as unknown as Record<string, unknown>);
  const now = Date.now();
  const startsAt = action.sendAt ? brasiliaInstant(action.sendAt) : now;
  if (action.sendAt) {
    if (!evolution) throw new CampaignProblem('Na API oficial ainda não consigo agendar. Me peça de novo na hora do envio.');
    const problem = scheduleProblem(startsAt, now, pacing);
    if (problem) throw new CampaignProblem(problem);
  }

  let template: MessageTemplate | null = null;
  let body = action.body;
  let image = action.image ? imageUrl : null;
  if (action.templateName) {
    const { data, error } = await supabase
      .from('message_templates')
      .select('*')
      .eq('account_id', accountId)
      .eq('name', action.templateName)
      .eq('status', 'APPROVED')
      .limit(1);
    if (error) throw error;
    template = (data?.[0] as MessageTemplate | undefined) ?? null;
    if (!template) throw new CampaignProblem(`Não achei o modelo "${action.templateName}" pronto para uso.`);
    body = template.body_text;
    if (image && template.header_type !== 'image')
      throw new CampaignProblem(`O modelo "${template.name}" não tem espaço para imagem. Posso criar um novo com a imagem, se você quiser.`);
    if (!image && template.header_type === 'image') image = template.header_media_url ?? null;
  } else {
    if (!hasMinRole(actor.role, 'admin')) throw new CampaignProblem('Só um administrador pode criar o modelo da campanha. Escolha um modelo que já existe.');
    if (!evolution)
      throw new CampaignProblem('Na API oficial, a Meta precisa aprovar o texto antes. Peça primeiro para eu criar o modelo; quando for aprovado, eu disparo.');
  }
  if (action.image && !image) throw new CampaignProblem('Não encontrei a imagem. Anexe de novo aqui no chat.');

  const keys = extractTemplateVariables(body);
  const variables = keys.map((_, i) => action.variables[i] ?? (i === 0 ? 'first_name' : ''));
  if (variables.some((v) => !v || /\{\{/.test(v))) throw new CampaignProblem('Falta dizer o que entra em cada variável do texto.');

  const audience = await resolveAudience(actor, action);
  const found = await resolveAudienceContacts(supabase, audience.config, async () => []);
  const all = audience.contacts ?? found;
  const contacts = all.filter((c) => c.account_id === accountId && isValidE164(normalizePhone(c.phone ?? '')));
  if (contacts.length === 0) throw new CampaignProblem('Nenhum contato com telefone válido nesse público.');
  if (contacts.length > MAX_RECIPIENTS) throw new CampaignProblem(`São ${contacts.length} pessoas. O máximo por campanha é ${MAX_RECIPIENTS}: divida por tag.`);

  return {
    contacts,
    evolution,
    template,
    audience: audience.config,
    action: {
      ...action,
      body,
      variables,
      image: !!image,
      imageUrl: image ?? undefined,
      count: contacts.length,
      audienceLabel: audience.label,
      eta: evolution ? etaText(contacts.length, pacing) : undefined,
      when: action.sendAt || nextAllowedAt(now, pacing) !== now ? whenText(nextAllowedAt(startsAt!, pacing)) : undefined,
    },
  };
}

async function resolveAudience(actor: Actor, action: CampaignAction): Promise<{ config: AudienceConfig; label: string; contacts?: Contact[] }> {
  const { supabase, accountId } = actor;
  const { type, tags, excludeTags, contactIds } = action.audience;
  const names = [...tags, ...excludeTags];
  const idByName = new Map<string, string>();
  if (names.length) {
    const { data, error } = await supabase.from('tags').select('id, name').eq('account_id', accountId);
    if (error) throw error;
    for (const t of data ?? []) idByName.set(t.name.trim().toLowerCase(), t.id);
    const missing = names.filter((n) => !idByName.has(n.toLowerCase()));
    if (missing.length) throw new CampaignProblem(`Não encontrei a tag ${missing.map((n) => `"${n}"`).join(', ')}.`);
  }
  const ids = (list: string[]) => list.map((n) => idByName.get(n.toLowerCase())!);
  const except = excludeTags.length ? `, menos ${excludeTags.join(', ')}` : '';
  const excludeTagIds = ids(excludeTags);
  if (type === 'contacts') {
    const contacts = await fetchAllInChunks<Contact, string>(contactIds, (slice, from, to) =>
      supabase.from('contacts').select('*').eq('account_id', accountId).in('id', slice).order('id').range(from, to)
    );
    const shown = contacts.slice(0, 5).map((c) => c.name || c.phone).join(', ');
    return { config: { type: 'all' }, contacts, label: contacts.length > 5 ? `${shown} e mais ${contacts.length - 5}` : shown };
  }
  if (type === 'tags') return { config: { type: 'tags', tagIds: ids(tags), excludeTagIds }, label: `Tag ${tags.join(', ')}${except}` };
  return { config: { type: 'all', excludeTagIds }, label: `Todos os contatos${except}` };
}

async function createTemplate(db: SupabaseClient, actor: Actor, action: CampaignAction): Promise<{ name: string; language: string }> {
  const samples = action.variables.map((v) => (v === 'first_name' || v === 'name' ? 'Maria' : isContactVariableField(v) ? 'exemplo' : v));
  const base = action.name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 45) || 'campanha';
  const { data: taken, error } = await db.from('message_templates').select('name').eq('account_id', actor.accountId).like('name', `${base}%`);
  if (error) throw error;
  const used = new Set((taken ?? []).map((t) => t.name));
  let name = base;
  for (let n = 2; used.has(name); n++) name = `${base}_${n}`;
  const payload = {
    name,
    category: 'Marketing' as const,
    language: 'pt_BR',
    body_text: action.body,
    ...(action.imageUrl && { header_type: 'image' as const, header_media_url: action.imageUrl }),
    ...(samples.length && { sample_values: { body: samples } }),
  };
  try {
    validateTemplatePayload(payload);
  } catch (e) {
    throw new CampaignProblem(e instanceof Error ? e.message : 'O texto do modelo não é válido.');
  }
  const { error: saveError } = await db.from('message_templates').insert({
    ...payload,
    account_id: actor.accountId,
    user_id: actor.userId,
    status: 'APPROVED',
    meta_template_id: localTemplateId(),
    last_submitted_at: new Date().toISOString(),
  });
  if (saveError) throw saveError;
  return { name, language: payload.language };
}

export async function applyCampaign(actor: Actor, id: string, input: CampaignAction): Promise<{ status?: number; error?: string; href?: string }> {
  const db = supabaseAdmin();
  const { accountId, userId } = actor;

  // One card, one campaign.
  const claim = await db.from('aglabs_assistant_actions').insert({ id, account_id: accountId, user_id: userId, kind: 'campaign', status: 'running' });
  if (claim.error) {
    if (!isUniqueViolation(claim.error)) throw claim.error;
    const prior = await db.from('aglabs_assistant_actions').select('status, href').eq('id', id).eq('account_id', accountId).eq('kind', 'campaign').maybeSingle();
    if (prior.data?.status === 'done') return { href: prior.data.href };
    return { status: 422, error: 'Esta campanha já foi confirmada. Confira em Campanhas antes de pedir outra.' };
  }

  let createdId: string | null = null;
  try {
    const { action, contacts, evolution, template, audience } = await prepareCampaign(actor, input, input.imageUrl ?? null);
    if (action.count !== input.count)
      throw new CampaignProblem(`O público mudou: agora são ${action.count} pessoas, e o cartão mostrava ${input.count}. Peça de novo para conferir.`);

    const chosen = template ? { name: template.name, language: template.language ?? 'pt_BR' } : await createTemplate(db, actor, action);
    const params = contacts.map((c) =>
      action.variables.map((v) => (isContactVariableField(v) ? (contactVariableValue(c, v) ?? (evolution ? '' : 'cliente')) : v))
    );
    const { data: rows, error } = await db.rpc('create_broadcast_with_recipients', {
      p_account_id: accountId,
      p_user_id: userId,
      p_name: action.name,
      p_template_name: chosen.name,
      p_template_language: chosen.language,
      p_total_recipients: contacts.length,
      p_contact_ids: contacts.map((c) => c.id),
      p_template_params: params,
    });
    if (error || !rows?.length) throw error ?? new Error('campaign not created');
    const broadcastId = rows[0].broadcast_id as string;
    createdId = broadcastId;

    const at = action.sendAt ? brasiliaInstant(action.sendAt) : null;
    const startsAt = at ? new Date(at).toISOString() : null;
    const { error: updateError } = await db
      .from('broadcasts')
      .update({
        audience_filter: { type: audience.type, tagIds: audience.tagIds, excludeTagIds: audience.excludeTagIds },
        template_variables: Object.fromEntries(
          action.variables.map((v, i) => [String(i + 1), isContactVariableField(v) ? { type: 'field', value: v } : { type: 'static', value: v }])
        ),
        ...(evolution && {
          ...(startsAt && { status: 'scheduled', scheduled_at: startsAt }),
          aglabs_queued: true,
          aglabs_next_send_at: startsAt ?? new Date().toISOString(),
          aglabs_header_media_url: action.imageUrl ?? null,
        }),
      })
      .eq('id', broadcastId);
    if (updateError) throw updateError;

    const href = `/broadcasts/${broadcastId}`;
    await db.from('aglabs_assistant_actions').update({ status: 'done', href }).eq('id', id).eq('account_id', accountId);
    if (!evolution) after(() => deliverOfficial(db, accountId, broadcastId, action.imageUrl));
    return { href };
  } catch (err) {
    // Nothing was created: the card may be confirmed again.
    if (!createdId) await db.from('aglabs_assistant_actions').delete().eq('id', id).eq('account_id', accountId);
    if (err instanceof CampaignProblem) return { status: 422, error: err.message };
    console.error('[tom/campaign]', err instanceof Error ? err.message : err);
    return {
      status: 422,
      error: createdId ? 'A campanha foi criada, mas não consegui iniciar o envio. Abra Campanhas e use Retomar.' : 'Não consegui criar a campanha. Nada foi enviado.',
    };
  }
}

async function deliverOfficial(db: SupabaseClient, accountId: string, id: string, imageUrl?: string) {
  if (!(await claimBroadcastDelivery(db, accountId, id))) return;
  try {
    const { plan } = await planBroadcastResume(db, accountId, id, 'pending');
    await deliverBroadcast(db, imageUrl && plan.templateRow ? { ...plan, templateRow: { ...plan.templateRow, header_media_url: imageUrl } } : plan);
  } catch (err) {
    console.error('[tom/campaign] delivery', err instanceof Error ? err.message : err);
    await finalizeBroadcastStatus(db, id).catch(() => {});
  } finally {
    await releaseBroadcastDelivery(db, id);
  }
}
