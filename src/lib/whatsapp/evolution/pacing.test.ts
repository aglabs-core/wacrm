import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PACING,
  brasiliaInstant,
  estimateQueueMinutes,
  etaText,
  nextAllowedAt,
  nextDelayMs,
  pacingFromConfig,
  scheduleProblem,
  whenText,
} from './pacing';

describe('broadcast pacing', () => {
  it('uses safe defaults when the account has no settings', () => {
    expect(pacingFromConfig(null)).toEqual(DEFAULT_PACING);
  });

  it('never lets the max pause go below the min', () => {
    expect(
      pacingFromConfig({ aglabs_broadcast_min_delay_s: 30, aglabs_broadcast_max_delay_s: 10 })
    ).toMatchObject({ minDelayS: 30, maxDelayS: 30 });
  });

  it('picks a pause between min and max', () => {
    const p = { ...DEFAULT_PACING, minDelayS: 8, maxDelayS: 20, dailyLimit: 200 };
    expect(nextDelayMs(p, () => 0)).toBe(8000);
    expect(nextDelayMs(p, () => 1)).toBe(20000);
    expect(nextDelayMs(p, () => 0.5)).toBe(14000);
  });

  it('takes a longer break every ten messages', () => {
    expect(nextDelayMs(DEFAULT_PACING, () => 0, 10)).toBe(600_000);
    expect(nextDelayMs(DEFAULT_PACING, () => 1, 20)).toBe(1_200_000);
    expect(nextDelayMs(DEFAULT_PACING, () => 0, 11)).toBe(45_000);
  });

  it('estimates the queue time from the average pause and breaks', () => {
    expect(estimateQueueMinutes(1)).toBe(0);
    expect(estimateQueueMinutes(41)).toBe(125);
  });
});

describe('sending hours', () => {
  const at = (t: string) => Date.parse(`${t}-03:00`);
  it('allows from the opening to the closing hour, in Brasília', () => {
    expect(nextAllowedAt(at('2026-12-29T08:00:00'), DEFAULT_PACING)).toBe(at('2026-12-29T08:00:00'));
    expect(nextAllowedAt(at('2026-12-29T19:59:59'), DEFAULT_PACING)).toBe(at('2026-12-29T19:59:59'));
    expect(nextAllowedAt(at('2026-12-29T20:00:00'), DEFAULT_PACING)).toBe(at('2026-12-30T08:00:00'));
    expect(nextAllowedAt(at('2026-12-31T23:59:00'), DEFAULT_PACING)).toBe(at('2027-01-01T08:00:00'));
    expect(nextAllowedAt(at('2026-12-29T00:05:00'), DEFAULT_PACING)).toBe(at('2026-12-29T08:00:00'));
  });

  it('allows the whole day when set so', () => {
    const always = pacingFromConfig({ aglabs_broadcast_start_hour: 0, aglabs_broadcast_end_hour: 24 });
    expect(nextAllowedAt(at('2026-12-29T03:00:00'), always)).toBe(at('2026-12-29T03:00:00'));
    expect(pacingFromConfig({ aglabs_broadcast_start_hour: 20, aglabs_broadcast_end_hour: 8 })).toEqual(DEFAULT_PACING);
  });

  it('reads and writes Brasília times', () => {
    expect(brasiliaInstant('2026-12-31T09:00')).toBe(Date.parse('2026-12-31T12:00:00Z'));
    expect(brasiliaInstant('amanhã')).toBeNull();
    expect(brasiliaInstant('2026-13-40T09:00')).toBeNull();
    expect(whenText(at('2026-12-31T09:05:00'))).toBe('31/12 às 09:05');
  });

  it('refuses times that would not be kept', () => {
    const now = at('2026-12-29T10:00:00');
    expect(scheduleProblem(at('2026-12-31T09:00:00'), now, DEFAULT_PACING)).toBeNull();
    expect(scheduleProblem(at('2026-12-28T09:00:00'), now, DEFAULT_PACING)).toContain('futuro');
    expect(scheduleProblem(at('2026-12-31T23:00:00'), now, DEFAULT_PACING)).toContain('das 8h às 20h');
    expect(scheduleProblem(null, now, DEFAULT_PACING)).toContain('Escolha');
  });

  it('counts the hours of the day in the estimate', () => {
    expect(etaText(1, DEFAULT_PACING)).toBe('cerca de 1 minuto');
    expect(etaText(626, DEFAULT_PACING)).toBe('até 40 por dia: cerca de 16 dias');
    expect(etaText(5000, { ...DEFAULT_PACING, dailyLimit: 5000 })).toContain('dias');
  });
});
