import { describe, expect, it } from 'vitest';
import { formatStampDate, todayLocalIso, yesterdayLocalIso } from '../src/lib/date';

describe('date helpers', () => {
  it('formats local date as DD MMM YYYY in uppercase', () => {
    expect(formatStampDate('2026-11-27')).toBe('27 NOV 2026');
    expect(formatStampDate('2026-01-05')).toBe('05 JAN 2026');
    expect(formatStampDate('2026-12-31')).toBe('31 DEC 2026');
  });

  it('uses local calendar year, month, and day in todayLocalIso and yesterdayLocalIso', () => {
    const sample = new Date(2026, 10, 27, 23, 59, 59);
    expect(todayLocalIso(sample)).toBe('2026-11-27');
    expect(yesterdayLocalIso(sample)).toBe('2026-11-26');

    const jan1 = new Date(2027, 0, 1, 0, 1, 0);
    expect(todayLocalIso(jan1)).toBe('2027-01-01');
    expect(yesterdayLocalIso(jan1)).toBe('2026-12-31');
  });

  it('rejects malformed or nonexistent calendar dates', () => {
    expect(() => formatStampDate('27-11-2026')).toThrow(/Expected YYYY-MM-DD/);
    expect(() => formatStampDate('2026-02-30')).toThrow(/Invalid calendar date/);
    expect(() => formatStampDate('2026-13-01')).toThrow(/Invalid calendar date/);
  });
});
