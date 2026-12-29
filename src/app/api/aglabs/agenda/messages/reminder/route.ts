// AG LABS: the booking's reminder text and conversation, for the WhatsApp
// button in the booking panel (the team reviews and sends it in the Inbox).
// GET prepares it without changing anything; POST, on the click, also opens
// the conversation of a contact that has none yet.
import { toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { hidden, json, requireAgenda, uuid } from '@/aglabs/agenda/http';
import {
  MESSAGE_INFO,
  patientName,
  renderMessage,
} from '@/aglabs/agenda/messages';
import {
  conversationFor,
  firstMessageBlock,
  openConversation,
} from '@/aglabs/agenda/conversation';
import { parsePolicy } from '@/aglabs/agenda/policy';

export const dynamic = 'force-dynamic';

async function prepare(req: Request, open: boolean) {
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
    let conversationId = conversation?.id ?? null;
    if (!conversationId) {
      const block = await firstMessageBlock(db, ctx.accountId, contactId);
      if (block) return json({ error: block }, 409);
      if (open)
        conversationId = (
          await openConversation(db, ctx.accountId, contactId, ctx.userId)
        ).id;
    }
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
    return json({ conversationId, text });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export const GET = (req: Request) => prepare(req, false);
export const POST = (req: Request) => prepare(req, true);
