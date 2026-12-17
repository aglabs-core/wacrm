import { describe, expect, it } from 'vitest';
import { detectRobot, hasMenuWording, isAutomaticMessage, isIntroduction } from './robot';

const NOW = Date.parse('2026-12-17T16:10:00Z');
const row = (secondsAgo: number, text: string, sender = 'customer') => ({
  sender_type: sender,
  content_text: text,
  created_at: new Date(NOW - secondsAgo * 1000).toISOString(),
  message_id: `m${secondsAgo}`,
});
const bot = (secondsAgo: number) => row(secondsAgo, 'Claro, como posso ajudar?', 'bot');
const judge = (rows: ReturnType<typeof row>[], replyCount: number) =>
  detectRobot(rows, { newestIds: [rows.at(-1)!.message_id], replyCount, now: NOW });

describe('automatic wording', () => {
  it.each([
    'Desculpe, mas não entendi. Tente digitar só o assunto que você precisa.',
    'Escolha uma das opções abaixo:',
    'Para resolver rápido, *acesse o Minha Operadora* e utilize o autoatendimento',
    'Sempre que precisar, estarei por aqui, é só me dar um olá! 😘',
    'Digite 1 para vendas ou 2 para suporte',
    'Para falar com um atendente, digite 0',
  ])('menu: %s', (text) => expect(hasMenuWording(text)).toBe(true));

  it.each([
    'Olá! Eu sou a assistente virtual da Loja Fictícia.',
    'Oi, sou a Lia, assistente virtual da Loja Fictícia',
    'Mensagem automática, não responda.',
    'Você está falando com o atendimento automático da Loja Fictícia',
  ])('introduction: %s', (text) => expect(isIntroduction(text)).toBe(true));

  it.each([
    'Você é assistente virtual?',
    'Quero falar com uma pessoa, não com assistente virtual',
    'Eu não entendi, pode explicar de novo?',
    'não consigo acessar o site do convênio',
    'Cliquei no botão e não abriu',
    'Se precisar eu ligo aí',
    'Obrigada pelo contato! Quero marcar sim',
    'Recebi uma mensagem automática de vocês, é para confirmar?',
    'Escolhi a opção da manhã',
    'Sou atendente de uma loja, só consigo à noite',
  ])('a person: %s', (text) => {
    expect(hasMenuWording(text) || isIntroduction(text) || isAutomaticMessage(text)).toBe(false);
  });
});

describe('detectRobot', () => {
  it('pauses on the second automatic message', () => {
    const rows = [bot(50), row(40, 'Não entendi. Tente digitar só o assunto.'), bot(30)];
    expect(judge([...rows.slice(0, 1), rows[1]], 1)).toBeNull();
    expect(judge([...rows, row(1, 'Escolha uma das opções abaixo:')], 2)).toEqual({ action: 'pause', reason: 'menu' });
  });

  it('pauses on the same long text three times, not on short ones', () => {
    const text = 'Confira as ofertas exclusivas do seu plano hoje mesmo';
    const same = (t: string) => [bot(90), row(80, t), bot(70), row(60, t), bot(50), row(1, t)];
    expect(judge(same(text), 3)).toEqual({ action: 'pause', reason: 'repeat' });
    expect(judge(same('Bom dia'), 3)).toBeNull();
  });

  it('pauses on long texts seconds after each reply', () => {
    const long = (n: number) => `Texto ${n} `.padEnd(120, 'bem comprido ');
    const rows = [bot(60), row(55, long(1)), bot(40), row(34, long(2)), bot(10), row(1, long(3))];
    expect(judge(rows, 3)).toEqual({ action: 'pause', reason: 'pace' });
    const slow = [bot(200), row(160, long(1)), bot(140), row(90, long(2)), bot(60), row(1, long(3))];
    expect(judge(slow, 3)).toBeNull();
  });

  it('stops after fifteen replies in ten minutes', () => {
    const rows = Array.from({ length: 15 }, (_, i) => [bot(590 - i * 38), row(570 - i * 38, `ok ${i}`)]).flat();
    expect(judge(rows, 15)).toEqual({ action: 'pause', reason: 'volume' });
    expect(judge(rows.slice(2), 14)).toBeNull();
  });

  it('only leaves an away message unanswered', () => {
    const away = 'Agradecemos sua mensagem. Não estamos disponíveis no momento, mas responderemos assim que possível.';
    expect(judge([bot(30), row(1, away)], 1)).toEqual({ action: 'ignore' });
    expect(
      detectRobot([row(3, away), row(1, 'Oi, sou eu, quero marcar')], { newestIds: ['m3', 'm1'], replyCount: 0, now: NOW })
    ).toBeNull();
  });

  it('respects "Retomar IA": what came before does not count', () => {
    const before = [
      bot(300),
      row(290, 'Não entendi. Tente digitar só o assunto.'),
      bot(280),
      row(270, 'Escolha uma das opções abaixo:'),
    ];
    expect(judge([...before, row(1, 'Oi, agora é uma pessoa')], 0)).toBeNull();
    expect(judge([...before, row(40, 'Oi, agora é uma pessoa'), bot(30), row(1, 'Quero marcar')], 1)).toBeNull();
  });
});
