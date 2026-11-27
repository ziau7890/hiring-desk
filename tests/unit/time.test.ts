import { describe, expect, it } from 'vitest';
import { addBusinessDays, formatInZone, isValidTimeZone, tzOffsetMinutes, zonedTimeToUtc } from '../../src/server/domain/time';

describe('time zones', () => {
  it('converts local wall-clock times to UTC across DST', () => {
    expect(zonedTimeToUtc(2026, 7, 1, 9, 0, 'America/New_York').toISOString()).toBe('2026-07-01T13:00:00.000Z');
    expect(zonedTimeToUtc(2026, 12, 1, 9, 0, 'America/New_York').toISOString()).toBe('2026-12-01T14:00:00.000Z');
    expect(zonedTimeToUtc(2026, 3, 30, 9, 0, 'Europe/London').toISOString()).toBe('2026-03-30T08:00:00.000Z');
    expect(zonedTimeToUtc(2026, 6, 1, 9, 0, 'Asia/Kolkata').toISOString()).toBe('2026-06-01T03:30:00.000Z');
  });
  it('offsets and formatting are zone-aware', () => {
    expect(tzOffsetMinutes(new Date('2026-01-15T12:00:00Z'), 'Asia/Kolkata')).toBe(330);
    const s = formatInZone(new Date('2026-11-30T17:00:00Z'), 'America/Chicago');
    expect(s).toMatch(/11:00/);
    expect(s).toMatch(/America\/Chicago|CST/);
  });
  it('rejects unknown zones and skips weekends for SLAs', () => {
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(isValidTimeZone('Europe/Dublin')).toBe(true);
    expect(addBusinessDays(new Date('2026-11-27T10:00:00Z'), 1).getUTCDay()).toBe(1); // Fri + 1 => Mon
  });
});
