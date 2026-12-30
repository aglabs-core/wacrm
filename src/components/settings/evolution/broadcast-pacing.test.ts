import { describe, expect, it } from 'vitest';
import { isValidPacing } from './broadcast-pacing';

describe('isValidPacing', () => {
  it('matches the database check', () => {
    expect(isValidPacing({ min: 45, max: 150, daily: 40, start: 8, end: 20 })).toBe(true);
    expect(isValidPacing({ min: 29, max: 150, daily: 40, start: 8, end: 20 })).toBe(false);
    expect(isValidPacing({ min: 45, max: 60, daily: 40, start: 8, end: 20 })).toBe(false);
    expect(isValidPacing({ min: 45, max: 601, daily: 40, start: 8, end: 20 })).toBe(false);
    expect(isValidPacing({ min: 45, max: 150, daily: 0, start: 8, end: 20 })).toBe(false);
    expect(isValidPacing({ min: 45, max: 150, daily: 101, start: 8, end: 20 })).toBe(false);
    expect(isValidPacing({ min: 45, max: 150, daily: 40, start: 20, end: 8 })).toBe(false);
    expect(isValidPacing({ min: 45, max: 150, daily: 40, start: 0, end: 24 })).toBe(true);
    expect(isValidPacing({ min: 45.5, max: 150, daily: 40, start: 8, end: 20 })).toBe(false);
  });
});
