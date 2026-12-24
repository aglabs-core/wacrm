import { describe, expect, it } from 'vitest';
import { localInstant, localParts } from './time';

describe('local time', () => {
  it('round-trips wall clock times in a zone', () => {
    const ms = localInstant('2026-12-10', '09:30', 'America/Sao_Paulo');
    expect(new Date(ms).toISOString()).toBe('2026-12-10T12:30:00.000Z');
    expect(localParts(ms, 'America/Sao_Paulo')).toEqual({
      date: '2026-12-10',
      time: '09:30',
    });
  });
  it('handles DST changes', () => {
    expect(
      new Date(
        localInstant('2026-07-01', '09:00', 'Europe/Lisbon')
      ).toISOString()
    ).toBe('2026-07-01T08:00:00.000Z');
    expect(
      new Date(
        localInstant('2026-01-15', '09:00', 'Europe/Lisbon')
      ).toISOString()
    ).toBe('2026-01-15T09:00:00.000Z');
    // 02:30 does not exist on 2026-03-08 in New York; the later offset is used.
    expect(
      Number.isFinite(localInstant('2026-03-08', '02:30', 'America/New_York'))
    ).toBe(true);
  });
  it('rejects invalid input', () => {
    expect(localInstant('2026-13-01', '09:00', 'UTC')).toBeNaN();
    expect(localInstant('2026-12-01', '9:00', 'UTC')).toBeNaN();
  });
});
