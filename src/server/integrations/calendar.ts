import { partsInZone, zonedTimeToUtc } from '../domain/time';

export interface BusyBlock { start: Date; end: Date }
export interface CalendarProvider {
  name: string;
  /** Free slots for an interviewer between `from` and `to`. */
  freeSlots(args: { interviewerTz: string; busy: BusyBlock[]; from: Date; days: number; durationMinutes: number; max: number }): Promise<Date[]>;
  createEvent(args: { start: Date; end: Date; title: string }): Promise<{ eventId: string }>;
  cancelEvent(eventId: string): Promise<void>;
}

/**
 * Mock calendar: working hours 09:00–17:00 Monday–Friday in the INTERVIEWER's time zone, on the hour,
 * minus existing interviews. A real Google/Microsoft adapter would call free/busy APIs instead.
 */
export class MockCalendarProvider implements CalendarProvider {
  name = 'mock';
  async freeSlots({ interviewerTz, busy, from, days, durationMinutes, max }: Parameters<CalendarProvider['freeSlots']>[0]) {
    const out: Date[] = [];
    const start = new Date(from.getTime() + 24 * 3600 * 1000); // at least one day's notice
    for (let dayOffset = 0; dayOffset < days && out.length < max; dayOffset++) {
      const day = partsInZone(new Date(start.getTime() + dayOffset * 86400000), interviewerTz);
      const wd = new Date(Date.UTC(day.year, day.month - 1, day.day)).getUTCDay();
      if (wd === 0 || wd === 6) continue;
      for (let hour = 9; hour + durationMinutes / 60 <= 17 && out.length < max; hour += 2) {
        const s = zonedTimeToUtc(day.year, day.month, day.day, hour, 0, interviewerTz);
        const e = new Date(s.getTime() + durationMinutes * 60000);
        if (s <= from) continue;
        if (busy.some((b) => s < b.end && e > b.start)) continue;
        out.push(s);
      }
    }
    return out;
  }
  async createEvent() {
    return { eventId: `mock-cal-${Math.random().toString(36).slice(2, 10)}` };
  }
  async cancelEvent() {}
}
