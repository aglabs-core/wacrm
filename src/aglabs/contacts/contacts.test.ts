import { describe, expect, it } from 'vitest';
import { isExactMatch } from '@/lib/contacts/dedupe';
import { parseContactCsv } from '@/lib/contacts/parse-contact-csv';
import { droppedKind } from '@/aglabs/inbox/media-drop';
import { decodeCsv, importPatch } from './known-phones';
import { withCountryCode } from './typed-phone';

describe('typed phones', () => {
  it('understands Brazilian numbers without +55', () => {
    for (const raw of ['64 99999-1234', '(64) 99999-1234', '5564999991234', '064999991234', '+5564999991234'])
      expect(withCountryCode(raw), raw).toBe('+5564999991234');
    expect(withCountryCode('55 64 3621-0000')).toBe('+556436210000');
  });
  it('leaves other countries for the existing check', () => {
    expect(withCountryCode('+1 415 555-0100')).toBe('+1 415 555-0100');
    expect(withCountryCode('4155551212')).toBe('4155551212');
    expect(withCountryCode('351912345678')).toBe('351912345678');
  });
  it('treats the same mobile with and without the 9 as one contact', () => {
    expect(isExactMatch({ id: 'a', phone: '556499991234' }, '+5564999991234')).toBe(true);
    expect(isExactMatch({ id: 'a', phone: '556499991235' }, '+5564999991234')).toBe(false);
  });
});

describe('contact import', () => {
  it('reads Portuguese headers and Brazilian numbers', () => {
    const { rows } = parseContactCsv('Nome;Telefone;E-mail;Etiquetas\nMaria Exemplo;64 99999-1234;m@example.com;VIP');
    expect(rows).toEqual([{ phone: '+5564999991234', name: 'Maria Exemplo', email: 'm@example.com', company: undefined, tagNames: ['VIP'] }]);
  });
  it('updates only filled cells that changed', () => {
    const saved = { id: '1', name: '🎶', email: 'a@example.com', company: null };
    expect(importPatch(saved, { name: 'Antonio', email: '', company: undefined })).toEqual({ name: 'Antonio' });
    expect(importPatch(saved, { name: ' 🎶 ', email: 'a@example.com' })).toBeNull();
  });
  it('reads files saved by Excel in Portuguese', () => {
    expect(decodeCsv(new Uint8Array([0x4a, 0x6f, 0xe3, 0x6f]).buffer)).toBe('João');
    expect(decodeCsv(new TextEncoder().encode('João').buffer as ArrayBuffer)).toBe('João');
  });
});

it('knows which dropped files WhatsApp accepts', () => {
  expect(droppedKind({ type: 'image/png' })).toBe('image');
  expect(droppedKind({ type: 'application/pdf' })).toBe('document');
  expect(droppedKind({ type: 'image/heic' })).toBeNull();
  expect(droppedKind({ type: '' })).toBeNull();
});
