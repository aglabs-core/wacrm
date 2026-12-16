import type { Booking } from '@/aglabs/agenda/ui/types';

/**
 * Who the card is about, and the extra detail. An appointment that came from
 * Google already has the person's full name in the title; the linked contact
 * is the WhatsApp profile ("Ju 🌸", or a parent), so it goes second.
 */
export function bookingNames(b: Pick<Booking, 'source' | 'title' | 'contact'>) {
  const contact = b.contact?.name || null;
  const [name, detail] =
    b.source === 'google' ? [b.title, contact] : [contact, b.title];
  return {
    name: name || detail || 'Agendamento',
    detail: name && detail ? detail : null,
  };
}
