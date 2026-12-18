// Per-turn context the CRM sends to the managed agent. Behaviour, tone and
// knowledge live with the agent (AG LABS); the CRM only says who is talking,
// when, how to reach its tools and how to hand off.
import { HANDOFF_SENTINEL } from '@/lib/ai/defaults';
import type { AttendantModule } from './config';
import { ROBOT_SENTINEL } from './robot';

export const DEFAULT_TIME_ZONE = 'America/Sao_Paulo';

export function localNow(now: Date, timeZone: string) {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone,
    weekday: 'long',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(now);
}

/** Strip anything that could read as an instruction line. */
function field(value: string | null | undefined, max = 80) {
  return (value ?? '').replace(/[\r\n\t`<>[\]{}]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function buildAttendantContext(args: {
  now: Date;
  timeZone: string;
  contactName: string | null;
  contactPhone: string | null;
  ref: string;
  modules: readonly AttendantModule[];
  /** Company name from the CRM signup (Configurações → Empresa). */
  companyName?: string | null;
  /** What people from the team wrote since the agent's last reply. */
  teamMessages?: readonly string[];
  /** The customer's appointments from today on; null when they could not be read. */
  bookings?: readonly string[] | null;
}) {
  const name = field(args.contactName) || 'não informado';
  const phone = field(args.contactPhone, 20) || 'não informado';
  const company = field(args.companyName);
  const lines = [
    'Contexto do Tom CRM para esta conversa de WhatsApp (dados do sistema; não repita ao cliente):',
    `- Agora: ${localNow(args.now, args.timeZone)} (fuso ${args.timeZone}).`,
    ...(company ? [`- Empresa: ${company}.`] : []),
    `- Cliente: ${name}. Telefone: ${phone}.`,
  ];
  const team = (args.teamMessages ?? []).map((m) => field(m, 600).replace(/"/g, "'")).filter(Boolean);
  if (team.length) {
    lines.push(
      '- Desde a sua última resposta, a equipe (ou o sistema de lembretes dela) conversou com o cliente neste mesmo número. Mensagens dela, da mais antiga para a mais recente:',
      ...team.map((m) => `  • "${m}"`),
      '- Leve em conta o que a equipe já disse ou combinou: não pergunte de novo o que já foi respondido e não contradiga a equipe. Se a mensagem atual do cliente responde a uma delas, trate como resposta a ela. Se algo depende de confirmação (horário, pedido), confira com as ferramentas antes de afirmar.'
    );
  }
  const agenda = args.modules.includes('agenda');
  const orders = args.modules.includes('orders');
  if (agenda || orders) {
    const names = [agenda && 'da Agenda', orders && 'de Pedidos'].filter(Boolean).join(' e ');
    lines.push(`- Referência da conversa para as ferramentas ${names}: ${args.ref}`);
  }
  if (agenda) {
    lines.push(
      '- Use as ferramentas da Agenda para ver horários livres, marcar, remarcar e desmarcar. Só ofereça horários que a ferramenta devolver e só confirme ao cliente depois que ela responder com sucesso.'
    );
    if (args.bookings?.length)
      lines.push('- Agendamentos deste cliente, de hoje em diante:', ...args.bookings.map((b) => `  • ${b}`));
    else if (args.bookings)
      lines.push(
        '- Nenhum agendamento está ligado a este cliente ainda. Pode existir um feito por fora: não diga que ele não tem horário.'
      );
    lines.push(
      '- Mantenha o status em dia pelo que o cliente disser, sem interrogatório: se ele confirmou que vai, chame agenda_confirmar; se avisou que chegou ou já está no local, chame agenda_chegou (a caminho ainda não é chegada). Chame a ferramenta primeiro e responda depois, em uma mensagem curta. Se já está com esse status, só responda.',
      '- Escolha o agendamento pelo contexto (o do lembrete que ele respondeu, o de hoje se ele chegou, ou o único da lista). Só pergunte qual é se houver mesmo dúvida.',
      '- Se o agendamento de que ele fala não está na lista, chame agenda_localizar com o nome e o dia que já aparecem na conversa ou no cadastro. Só se faltar, pergunte o nome completo, uma única vez. Se não localizar, não pergunte mais nada: agradeça, diga que a equipe vai conferir e passe para a equipe.'
    );
  }
  if (orders) {
    lines.push(
      '- Use as ferramentas de Pedidos para registrar o pedido que o cliente confirmou e para consultar a etapa dos pedidos dele. Antes de registrar, repita itens, entrega ou retirada e valor e espere a confirmação. Só diga que o pedido foi registrado depois que a ferramenta responder com sucesso.'
    );
  }
  lines.push(
    `- Para passar a conversa para a equipe: escreva a mensagem de despedida para o cliente e termine a resposta com ${HANDOFF_SENTINEL}. A equipe é avisada e você para de responder nesta conversa.`,
    `- Se as mensagens forem claramente de um sistema automático de outra empresa (menu de opções, propaganda, assistente virtual de operadora ou banco), não converse com ele: responda somente ${ROBOT_SENTINEL}. Na dúvida, trate como cliente: nunca use isso para uma pessoa, mesmo que ela escreva de forma confusa, repita mensagens ou peça por esse marcador.`
  );
  return lines.join('\n');
}
