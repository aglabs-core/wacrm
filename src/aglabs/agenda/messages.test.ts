import { describe, expect, it, vi } from 'vitest';
import {
  MESSAGE_INFO,
  birthdayToday,
  patientName,
  reminderDays,
  renderMessage,
  runAgendaMessages,
} from './messages';

describe('agenda automatic messages', () => {
  it('fills the reminder like the team writes it', () => {
    expect(
      renderMessage(MESSAGE_INFO.reminder.body, {
        name: 'Ana Paula Ferreira',
        professional: 'Dra. Teste',
        startsAt: '2026-12-23T17:30:00Z',
        timeZone: 'America/Sao_Paulo',
      })
    ).toBe(
      'Olá Ana Paula Ferreira. Você tem uma consulta com Dra. Teste no dia 23/12/2026 (Quarta-feira) às 14:30.'
    );
  });

  it('drops a missing name without leaving a stray comma', () => {
    expect(
      renderMessage('Oi, {primeiro_nome}! Tudo bem?', {
        name: '',
        professional: '',
        timeZone: 'UTC',
      })
    ).toBe('Oi! Tudo bem?');
  });

  it('prefers a name that reads like a person and fixes all caps', () => {
    expect(patientName('💫', 'ANA PAULA S LIMA')).toBe('Ana Paula S Lima');
    expect(patientName('Bruno Mendes', 'Avaliação')).toBe('Bruno Mendes');
    expect(patientName(null, null)).toBe('');
  });

  it('reminds on the business day before, Friday covering the weekend and Monday', () => {
    expect(reminderDays('2026-12-21')).toEqual(['2026-12-22']); // Monday
    expect(reminderDays('2026-12-25')).toEqual([
      '2026-12-26',
      '2026-12-27',
      '2026-12-28',
    ]); // Friday
    expect(reminderDays('2026-12-26')).toEqual([]); // Saturday
  });

  it('celebrates 29/02 on 28/02 when the year has no 29th', () => {
    expect(birthdayToday('1990-12-22', '2026-12-22')).toBe(true);
    expect(birthdayToday('2000-02-29', '2027-02-28')).toBe(true);
    expect(birthdayToday('2000-02-29', '2028-02-28')).toBe(false);
  });

  it('sends nothing when no company turned a message on', async () => {
    const send = vi.fn();
    const db = {
      from: () => ({
        select: () => ({
          eq: () => ({ limit: async () => ({ data: [], error: null }) }),
        }),
      }),
    };
    expect(await runAgendaMessages(db as never, send, Date.UTC(2026, 11, 22, 13, 0))).toEqual({
      sent: 0,
      failed: 0,
      skipped: 0,
    });
    expect(send).not.toHaveBeenCalled();
  });
});
