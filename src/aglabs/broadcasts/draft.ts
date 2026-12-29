// AG LABS: reopen a campaign saved as draft in the wizard. What the list
// can't bring back (a CSV file) comes empty, so the person picks it again
// instead of sending to someone else.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AudienceConfig } from '@/lib/broadcast-audience';
import type { VariableMapping } from '@/hooks/use-broadcast-sending';
import type { MessageTemplate } from '@/types';

export interface BroadcastDraft {
  id: string;
  name: string;
  template: MessageTemplate | null;
  audience: AudienceConfig;
  variables: Record<string, VariableMapping>;
  headerMediaUrl: string;
}

const TYPES = ['all', 'tags', 'custom_field', 'csv'];

export async function loadBroadcastDraft(db: SupabaseClient, id: string): Promise<BroadcastDraft | null> {
  const { data } = await db
    .from('broadcasts')
    .select('id, name, account_id, template_name, template_language, template_variables, audience_filter, aglabs_header_media_url')
    .eq('id', id)
    .eq('status', 'draft')
    .maybeSingle();
  if (!data) return null;
  const { data: templates } = await db
    .from('message_templates')
    .select('*')
    .eq('account_id', data.account_id)
    .eq('name', data.template_name)
    .eq('language', data.template_language)
    .eq('status', 'APPROVED')
    .limit(1);
  const filter = (data.audience_filter ?? {}) as Partial<AudienceConfig>;
  return {
    id: data.id,
    name: data.name,
    template: (templates?.[0] as MessageTemplate | undefined) ?? null,
    audience: {
      type: TYPES.includes(filter.type ?? '') ? filter.type! : 'tags',
      tagIds: filter.tagIds,
      customField: filter.customField,
      excludeTagIds: filter.excludeTagIds,
      countryCode: filter.countryCode,
    },
    variables: (data.template_variables ?? {}) as Record<string, VariableMapping>,
    headerMediaUrl: data.aglabs_header_media_url ?? '',
  };
}
