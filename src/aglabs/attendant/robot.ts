// AG LABS: do not talk to another company's robot (Bia × assistente virtual
// de uma operadora, 17/12/2026: 30 respostas em 8 minutos, só parou no limite).
//
// Pure rules over the recent messages of the conversation, run before the
// LLM. Two robots answering each other never stop on their own, and WhatsApp
// does not flag a sender as automated, so the signals are what it writes and
// how fast:
//   - menu: two different messages with typical automated-service wording;
//   - repeat: the same long text again and again;
//   - pace: long texts arriving seconds after our replies;
//   - volume: too many replies of ours in a few minutes, whoever it is.
// A lone automatic message (away notice, robot introduction) is only left
// unanswered: the person behind that number may write next.

export type RobotReason = 'menu' | 'repeat' | 'pace' | 'model' | 'volume' | 'limit';
export type RobotVerdict = { action: 'pause'; reason: RobotReason } | { action: 'ignore' } | null;

export interface RobotRow {
  sender_type: string;
  content_type?: string | null;
  content_text: string | null;
  created_at: string;
  message_id?: string | null;
}

/** The model writes this when it is sure the other side is a machine. */
export const ROBOT_SENTINEL = '[[ROBO]]';

export const ROBOT_WINDOW_MS = 30 * 60_000;
const REPEAT_MIN_CHARS = 30;
const REPEAT_TIMES = 3;
const PACE_WINDOW_MS = 15 * 60_000;
const PACE_MAX_GAP_MS = 12_000;
const PACE_MIN_CHARS = 80;
const PACE_TIMES = 3;
const VOLUME_WINDOW_MS = 10 * 60_000;
const VOLUME_REPLIES = 15;

/** Lower case, no accents, no WhatsApp marks or emoji, single spaces. */
export function normalizeText(text: string | null | undefined): string {
  return (text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[*_~`]/g, '')
    .replace(/\p{Extended_Pictographic}|\ufe0f/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The sender says it is a machine. First person only: "quero falar com uma
 *  pessoa, não com assistente virtual" is a customer. */
const INTRODUCTION: RegExp[] = [
  /\b(?:eu )?sou (?:a|o|um|uma)?\s*(?:[\w-]+,? )?(?:a|o|um|uma)?\s*(?:assistente|atendente) (?:virtual|digital|automatic[ao])\b(?![^.!\n]*\?)/,
  /\b(?:esta|essa) e uma mensagem automatica\b/,
  /\bmensagem automatica[.,:;!]? (?:por favor,? )?nao (?:responda|e necessario responder)\b/,
  /\bnao responda (?:a )?(?:esta|essa) mensagem\b/,
  /\b(?:voce esta falando|esta falando) com (?:o|a) (?:assistente|atendente|atendimento) (?:virtual|digital|automatic[ao])\b/,
];

/** Wording of menus and automated services, rare in a customer's mouth. */
const MENU: RegExp[] = [
  /\b(?:escolha|selecione) (?:uma|alguma) (?:das )?opc(?:ao|oes)\b/,
  /\b(?:escolha|selecione|digite|informe) (?:o numero d)?a opcao\b/,
  /\bdigite (?:apenas |somente |so )?(?:o numero|\d|seu cpf|o cpf|sim ou nao)\b/,
  /\b(?:tente|tenta) digitar\b/,
  /\bnao (?:entendi|compreendi|consegui entender)\b.{0,60}\b(?:tente|digite|escolha|selecione|escreva|vamos tentar)\b/,
  /\b(?:clique|clicar|toque) (?:no|em um dos|nos) bot(?:ao|oes)\b/,
  /\bacesse (?:o|a|nosso|nossa)? ?(?:site|app|aplicativo|portal|minha)\b/,
  /\baproveite para acessar\b/,
  /\bautoatendimento\b/,
  /\bposso te ajudar com outros (?:servicos|assuntos)\b/,
  /\b(?:sempre que|qualquer coisa que|se) precisar,? (?:estarei|estou|e so|me da|me de)\b.{0,40}\b(?:aqui|ola|oi|chamar)\b/,
  /\bestou sempre online\b/,
  /\btive um problema para enviar\b/,
  /\bpara falar com (?:um |uma |nossos? )?(?:atendentes?|consultor(?:es)?),? (?:digite|escolha|tecle|clique)\b/,
  /\bainda estamos processando (?:a )?sua\b/,
  /\b(?:atendimento|sessao|conversa) (?:foi )?(?:encerrad[ao]|finalizad[ao]) por (?:falta de interacao|inatividade)\b/,
];

/** Away and greeting messages of WhatsApp Business. One alone proves nothing
 *  ("obrigada pelo contato"); two in the same message do. */
const AWAY: RegExp[] = [
  /\bagradecemos (?:o |a |pelo |pela )?(?:seu |sua )?(?:contato|mensagem)\b/,
  /\bobrigad[oa] por entrar em contato com\b/,
  /\bnao estamos disponiveis\b|\bno momento nao (?:estamos|podemos)\b/,
  /\b(?:responderemos|retornaremos|entraremos em contato) (?:assim que|o mais breve|em breve)\b/,
  /\bfora do (?:nosso )?horario de atendimento\b|\bnosso horario de (?:atendimento|funcionamento)\b/,
  /\bcomo podemos (?:te )?ajudar\b/,
];

const matches = (rules: RegExp[], text: string) => rules.filter((re) => re.test(text)).length;

export const isIntroduction = (text: string) => matches(INTRODUCTION, normalizeText(text)) > 0;
export const hasMenuWording = (text: string) => matches(MENU, normalizeText(text)) > 0;
/** An automatic message nobody wrote by hand: leave it unanswered. */
export const isAutomaticMessage = (text: string) => isIntroduction(text) || matches(AWAY, normalizeText(text)) >= 2;

/**
 * Judge the messages this reply would answer.
 *
 * `rows`: the conversation's recent messages, oldest first.
 * `newestIds`: the WhatsApp ids of the messages being answered.
 * `replyCount`: replies since the AI (re)started here. Someone who clicked
 * "Retomar IA" overrules the past, so only what came after counts.
 */
export function detectRobot(
  rows: readonly RobotRow[],
  args: { newestIds: readonly string[]; replyCount: number; now?: number }
): RobotVerdict {
  const now = args.now ?? Date.now();
  const at = (r: RobotRow) => Date.parse(r.created_at);
  const recent = rows.filter((r) => at(r) > now - ROBOT_WINDOW_MS);
  const ids = new Set(args.newestIds.filter(Boolean));
  const isNew = (r: RobotRow) => r.sender_type === 'customer' && !!r.message_id && ids.has(r.message_id);

  const replies = recent.filter((r) => r.sender_type === 'bot').slice(-args.replyCount || recent.length);
  const since = args.replyCount > 0 && replies.length ? at(replies[0]) : Infinity;
  const customer = recent.filter((r) => r.sender_type === 'customer' && (isNew(r) || at(r) >= since));

  const automated = new Set(
    customer.map((r) => r.content_text ?? '').filter((t) => hasMenuWording(t) || isIntroduction(t)).map(normalizeText)
  );
  if (automated.size >= 2) return { action: 'pause', reason: 'menu' };

  const seen = new Map<string, number>();
  for (const r of customer) {
    const text = normalizeText(r.content_text);
    if (text.length < REPEAT_MIN_CHARS) continue;
    const times = (seen.get(text) ?? 0) + 1;
    if (times >= REPEAT_TIMES) return { action: 'pause', reason: 'repeat' };
    seen.set(text, times);
  }

  if (args.replyCount > 0) {
    const fast = customer.filter((r) => {
      if (at(r) <= now - PACE_WINDOW_MS || (r.content_text ?? '').trim().length < PACE_MIN_CHARS) return false;
      const gap = Math.min(...replies.map((b) => at(r) - at(b)).filter((ms) => ms >= 0));
      return gap <= PACE_MAX_GAP_MS;
    });
    if (fast.length >= PACE_TIMES) return { action: 'pause', reason: 'pace' };
    if (replies.filter((b) => at(b) > now - VOLUME_WINDOW_MS).length >= VOLUME_REPLIES)
      return { action: 'pause', reason: 'volume' };
  }

  const fresh = recent.filter(isNew);
  if (fresh.length && fresh.every((r) => isAutomaticMessage(r.content_text ?? ''))) return { action: 'ignore' };
  return null;
}
