// AG LABS: campaign messages are not saved in Conversas when they go out
// (a campaign would open one conversation per contact). When the customer
// answers one, the message that was sent is placed in the conversation,
// at the time it was sent, so the team and the agent know what the answer
// is about. Best effort: never blocks the inbound message.
import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveTemplateRow } from '@/lib/whatsapp/template-body';
import { templateAsText } from '@/lib/whatsapp/evolution/template-text';

export async function recordRepliedCampaign(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
  conversationId: string
): Promise<void> {
  const { data, error } = await db
    .from('broadcast_recipients')
    .select(
      'whatsapp_message_id, sent_at, template_params, broadcasts!inner(account_id, template_name, template_language, aglabs_header_media_url)'
    )
    .eq('contact_id', contactId)
    .eq('broadcasts.account_id', accountId)
    .eq('status', 'replied')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data?.whatsapp_message_id || !data.sent_at) return;

  const campaign = (Array.isArray(data.broadcasts) ? data.broadcasts[0] : data.broadcasts) as {
    template_name: string;
    template_language: string | null;
    aglabs_header_media_url: string | null;
  };
  const { row } = await resolveTemplateRow(db, accountId, campaign.template_name, campaign.template_language);
  if (!row) return;

  const params = Array.isArray(data.template_params) ? (data.template_params as string[]) : [];
  const media = ['image', 'video', 'document'].includes(row.header_type ?? '');
  const { error: saveError } = await db.from('messages').upsert(
    {
      conversation_id: conversationId,
      sender_type: 'agent',
      content_type: 'template',
      content_text: templateAsText(row, { body: params }),
      media_url: media ? campaign.aglabs_header_media_url || row.header_media_url || null : null,
      template_name: campaign.template_name,
      message_id: data.whatsapp_message_id,
      status: 'read',
      created_at: data.sent_at,
    },
    { onConflict: 'conversation_id,message_id', ignoreDuplicates: true }
  );
  if (saveError) throw new Error(saveError.message);
}
