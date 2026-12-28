import { describe, expect, it } from 'vitest';
import {
  conversationFor,
  firstMessageBlock,
  openConversation,
} from './conversation';
import { loadKnownPhones } from '@/aglabs/contacts/known-phones';
import { dedupeByPhone } from '@/lib/contacts/dedupe';

type Row = Record<string, unknown>;

/** Just enough of the Supabase query builder, over plain rows. */
function fakeDb(tables: Record<string, Row[]>, raceWith?: Row) {
  return {
    from(table: string) {
      let rows = tables[table] ?? [];
      let failure: { code: string } | null = null;
      const q = {
        select: () => q,
        order: () => q,
        limit: () => q,
        range: (a: number, b: number) => ((rows = rows.slice(a, b + 1)), q),
        eq: (k: string, v: unknown) => (
          (rows = rows.filter((r) => r[k] === v)),
          q
        ),
        in: (k: string, v: unknown[]) => (
          (rows = rows.filter((r) => v.includes(r[k]))),
          q
        ),
        insert: (row: Row) => {
          if (raceWith) {
            tables[table].push(raceWith);
            failure = { code: '23505' };
          } else {
            const created = { id: 'new', ai_handoff_summary: null, ...row };
            tables[table].push(created);
            rows = [created];
          }
          return q;
        },
        single: async () => ({ data: rows[0] ?? null, error: failure }),
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then: (done: (r: unknown) => unknown) =>
          Promise.resolve({ data: rows, error: null }).then(done),
      };
      return q;
    },
  } as never;
}

const contact = (id: string, digits: string, account_id = 'a') => ({
  id,
  account_id,
  phone: `+${digits}`,
  phone_normalized: digits,
});
const conversation = (id: string, contact_id: string, account_id = 'a') => ({
  id,
  account_id,
  contact_id,
  ai_handoff_summary: null,
});
const QR = { account_id: 'a', provider: 'evolution', phone_number_id: 'evo:x' };
const META = { account_id: 'a', provider: 'meta', phone_number_id: '123' };

describe('Agenda conversation', () => {
  it('uses the conversation of the same mobile saved without the 9', async () => {
    const db = fakeDb({
      contacts: [
        contact('imported', '5564999990000'),
        contact('whatsapp', '556499990000'),
      ],
      conversations: [conversation('c1', 'whatsapp')],
    });
    expect(await conversationFor(db, 'a', 'imported')).toMatchObject({
      id: 'c1',
      contact_id: 'whatsapp',
    });
  });

  it("never reaches another company's conversation", async () => {
    const db = fakeDb({
      contacts: [
        contact('imported', '5564999990000'),
        contact('other', '556499990000', 'b'),
      ],
      conversations: [conversation('c1', 'other', 'b')],
    });
    expect(await conversationFor(db, 'a', 'imported')).toBeNull();
  });

  it('opens one conversation and reuses it', async () => {
    const tables = {
      contacts: [contact('p', '5564999990000')],
      conversations: [] as Row[],
    };
    const first = await openConversation(fakeDb(tables), 'a', 'p', 'u');
    const second = await openConversation(fakeDb(tables), 'a', 'p', 'u');
    expect(second.id).toBe(first.id);
    expect(tables.conversations).toHaveLength(1);
    expect(tables.conversations[0]).toMatchObject({ user_id: 'u' });
    expect(tables.conversations[0].last_message_at).toBeTruthy();
  });

  it('uses the winner when two clicks race', async () => {
    const db = fakeDb(
      { contacts: [contact('p', '5564999990000')], conversations: [] },
      conversation('winner', 'p')
    );
    expect((await openConversation(db, 'a', 'p', 'u')).id).toBe('winner');
  });

  it('allows a first message only by QR and to a valid phone', async () => {
    const contacts = [contact('p', '5564999990000'), contact('bad', '12')];
    const block = (config: Row[], id = 'p') =>
      firstMessageBlock(fakeDb({ contacts, whatsapp_config: config }), 'a', id);
    expect(await block([QR])).toBeNull();
    expect(await block([QR], 'bad')).toContain('telefone válido');
    expect(await block([META])).toContain('modelo aprovado');
    expect(await block([])).toContain('Conecte o WhatsApp');
  });
});

describe('contact import', () => {
  it('knows both spellings, beyond the first 1000 contacts', async () => {
    const contacts = Array.from({ length: 1001 }, (_, i) =>
      contact(`c${i}`, `5564${99990000 + i}`)
    );
    const known = await loadKnownPhones(fakeDb({ contacts }), 'a');
    expect(known.has('556499991000')).toBe(true);
    expect(known.has('5564999991000')).toBe(true);
  });

  it('keeps one row per mobile within the file', () => {
    const { unique, duplicates } = dedupeByPhone([
      { phone: '+5564999990000' },
      { phone: '+556499990000' },
      { phone: '+5564988880000' },
    ]);
    expect(unique).toHaveLength(2);
    expect(duplicates).toBe(1);
  });
});
