// AG LABS: the booking's reminder text and conversation, for the WhatsApp
// button in the booking panel (the team reviews and sends it in the Inbox).
import { toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { hidden, json, requireAgenda, uuid } from '@/aglabs/agenda/http';
import {
  MESSAGE_INFO,
  conversationFor,
  patientName,
  renderMessage,
} from '@/aglabs/agenda/messages';
import { parsePolicy } from '@/aglabs/agenda/policy';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const ctx = await requireAgenda('agent');
    if (!ctx) return hidden();
    const id = new URL(req.url).searchParams.get('id');
    if (!id || !uuid.test(id)) return json({ error: 'Pedido inválido.' }, 400);
    const db = supabaseAdmin();
    const { data: booking, error } = await db
      .from('aglabs_agenda_reservations')
      .select('id,title,starts_at,contact_id,professional_id')
      .eq('account_id', ctx.accountId)
      .eq('id', id)
      .maybeSingle();
    if (error) throw error;
    if (!booking) return json({ error: 'Agendamento não encontrado.' }, 404);
    const contactId = booking.contact_id as string | null;
    if (!contactId)
      return json(
        { error: 'Ligue um contato ao agendamento para enviar o lembrete.' },
        409
      );
    const [{ data: contact }, conversation, { data: custom }, { data: pro }] =
      await Promise.all([
        db
          .from('contacts')
          .select('name')
          .eq('account_id', ctx.accountId)
          .eq('id', contactId)
          .maybeSingle(),
        conversationFor(db, ctx.accountId, contactId),
        db
          .from('aglabs_agenda_messages')
          .select('body')
          .eq('account_id', ctx.accountId)
          .eq('kind', 'reminder')
          .maybeSingle(),
        db
          .from('aglabs_agenda_professionals')
          .select('display_name,scheduling_policy')
          .eq('account_id', ctx.accountId)
          .eq('id', booking.professional_id as string)
          .maybeSingle(),
      ]);
    if (!conversation)
      return json(
        {
          error:
            'Este contato ainda não tem conversa no WhatsApp. Comece uma pela Caixa de entrada.',
        },
        409
      );
    const text = renderMessage(
      (custom?.body as string | null) || MESSAGE_INFO.reminder.body,
      {
        name: patientName(
          contact?.name as string | null,
          booking.title as string | null
        ),
        professional: (pro?.display_name as string | undefined) ?? '',
        startsAt: booking.starts_at as string,
        timeZone:
          parsePolicy(pro?.scheduling_policy)?.timeZone ?? 'America/Sao_Paulo',
      }
    );
    return json({ conversationId: conversation.id, text });
  } catch (error) {
    return toErrorResponse(error);
  }
}
