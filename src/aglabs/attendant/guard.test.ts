import { describe, expect, it } from 'vitest';
import { looksLikeLeak, safeAttendantReply } from './guard';

describe('safeAttendantReply', () => {
  it.each([
    'Olá! Temos horário amanhã às 9h ou às 14h. Qual prefere?',
    'Seu pedido #RJ-123 saiu para entrega 🚚',
    'Desculpe, não entendi. Pode repetir?',
    'Houve um erro no endereço? Me confirme a rua, por favor.',
    'O valor é R$ 50/hora e aceitamos Pix.',
    'Agendado para 12/12 às 10:00 com a Dra. Gabrielle.',
  ])('keeps a normal reply: %s', (text) => {
    expect(looksLikeLeak(text)).toBe(false);
    expect(safeAttendantReply(text)).toBe(text);
  });

  it.each([
    '/reset',
    '/model gpt-4o',
    '⚠️ Error: request timed out',
    'Erro: falha ao chamar a ferramenta',
    'Traceback (most recent call last):',
    'API returned HTTP 500',
    '<tool_call>{"name":"agenda_marcar"}</tool_call>',
    'Executing tool call agenda_marcar',
    'Rate limit reached for gpt-4o',
    'invalid_api_key',
    '{"error":"timeout"}',
    'Olá!\n❌ Erro 502: gateway',
    'Your request was not processed. Send it again.',
  ])('blocks plumbing: %s', (text) => {
    expect(looksLikeLeak(text)).toBe(true);
    expect(safeAttendantReply(text)).toBeNull();
  });

  it('treats empty text as nothing to send', () => {
    expect(safeAttendantReply('  ')).toBeNull();
    expect(safeAttendantReply(null)).toBeNull();
  });
});
