// AG LABS: every contact already saved in the account, by number, for the
// contact import. Read in pages (the API returns at most 1000 rows) and in
// both spellings of a Brazilian mobile, so a list with the 9 finds the
// contacts WhatsApp created without it.
import type { SupabaseClient } from '@supabase/supabase-js';
import { brazilMobileVariant } from '@/lib/whatsapp/br-mobile';

const PAGE = 1000;

export interface KnownContact {
  id: string;
  name: string | null;
  email: string | null;
  company: string | null;
}

export async function loadKnownPhones(db: SupabaseClient, accountId: string) {
  const known = new Map<string, KnownContact>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db
      .from('contacts')
      .select('id, name, email, company, phone_normalized')
      .eq('account_id', accountId)
      .order('id')
      .range(from, from + PAGE - 1);
    if (error) throw error;
    for (const row of data ?? []) {
      const phone = row.phone_normalized as string | null;
      if (!phone) continue;
      const contact = row as KnownContact;
      known.set(phone, contact);
      const variant = brazilMobileVariant(phone);
      if (variant && !known.has(variant)) known.set(variant, contact);
    }
    if ((data ?? []).length < PAGE) return known;
  }
}

/**
 * What a list row changes on the contact that already has its number, or
 * null. An empty cell never erases what is saved.
 */
export function importPatch(
  saved: KnownContact,
  row: { name?: string; email?: string; company?: string }
): Partial<Pick<KnownContact, 'name' | 'email' | 'company'>> | null {
  const patch: Partial<Pick<KnownContact, 'name' | 'email' | 'company'>> = {};
  for (const field of ['name', 'email', 'company'] as const) {
    const value = row[field]?.trim();
    if (value && value !== (saved[field] ?? '').trim()) patch[field] = value;
  }
  return Object.keys(patch).length ? patch : null;
}

/** Applies the patches, a few at a time. Returns the rows that failed. */
export async function updateImported(
  db: SupabaseClient,
  accountId: string,
  updates: { id: string; patch: Record<string, unknown>; phone: string; name?: string }[]
) {
  const failed: { phone: string; name?: string; reason: string }[] = [];
  const LANES = 8;
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(LANES, updates.length) }, async () => {
      while (next < updates.length) {
        const u = updates[next++];
        const { error } = await db
          .from('contacts')
          .update({ ...u.patch, updated_at: new Date().toISOString() })
          .eq('id', u.id)
          .eq('account_id', accountId);
        if (error) failed.push({ phone: u.phone, name: u.name, reason: error.message });
      }
    })
  );
  return failed;
}

/** Excel in Portuguese saves CSV as Windows-1252; read as UTF-8, "João" breaks. */
export function decodeCsv(bytes: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}
