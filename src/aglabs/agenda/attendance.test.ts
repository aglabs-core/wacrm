import { describe, expect, it } from 'vitest';
import {
  ageOn,
  ATTENDANCE,
  ATTENDANCE_LABEL,
  birthDate,
  isAttendance,
} from './attendance';

describe('attendance status', () => {
  it('has the five generic statuses with labels', () => {
    expect(ATTENDANCE).toEqual([
      'scheduled',
      'confirmed',
      'present',
      'absent',
      'cancelled',
    ]);
    expect(ATTENDANCE.map((s) => ATTENDANCE_LABEL[s])).toEqual([
      'Marcado',
      'Confirmou',
      'Presente',
      'Ausente',
      'Cancelou',
    ]);
    expect(isAttendance('present')).toBe(true);
    expect(isAttendance('done')).toBe(false);
    expect(isAttendance(undefined)).toBe(false);
  });
});

describe('birthDate', () => {
  const today = new Date('2026-12-15T12:00:00Z');
  it('is optional', () => {
    expect(birthDate(undefined, today)).toBeNull();
    expect(birthDate(null, today)).toBeNull();
    expect(birthDate('', today)).toBeNull();
  });
  it('accepts a real past date', () => {
    expect(birthDate('1990-02-28', today)).toBe('1990-02-28');
  });
  it('rejects bad format, impossible dates, the future and before 1900', () => {
    for (const v of [
      '28/02/1990',
      '1990-02-30',
      '2027-01-01',
      '1899-12-31',
      19900228,
    ])
      expect(birthDate(v, today)).toBeUndefined();
  });
  it('computes age in whole years', () => {
    expect(ageOn('1990-12-16', '2026-12-15')).toBe(35);
    expect(ageOn('1990-12-15', '2026-12-15')).toBe(36);
  });
});
