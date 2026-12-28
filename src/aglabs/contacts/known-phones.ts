// AG LABS: every number already saved in the account, for the contact import.
// Read in pages (the API returns at most 1000 rows) and in both spellings of
// a Brazilian mobile, so a list with the 9 does not duplicate the contacts
// WhatsApp created without it.
import type { SupabaseClient } from '@supabase/supabase-js';
import { brazilMobileVariant } from '@/lib/whatsapp/br-mobile';

const PAGE = 1000;

export async function loadKnownPhones(db: SupabaseClient, accountId: string) {
  const known = new Set<string>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db
      .from('contacts')
      .select('phone_normalized')
      .eq('account_id', accountId)
      .order('id')
      .range(from, from + PAGE - 1);
    if (error) throw error;
    for (const row of data ?? []) {
      const phone = row.phone_normalized as string | null;
      if (!phone) continue;
      known.add(phone);
      const variant = brazilMobileVariant(phone);
      if (variant) known.add(variant);
    }
    if ((data ?? []).length < PAGE) return known;
  }
}
