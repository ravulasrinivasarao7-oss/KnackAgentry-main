/**
 * Business-day calculator for public records clocks (RCW 42.56.520: five business days).
 * Weekends and Washington state legal holidays (RCW 1.16.050) are excluded.
 * A holiday on a Sunday is observed the following Monday; on a Saturday, the preceding Friday.
 * Dates are plain 'YYYY-MM-DD' strings handled in UTC so no time zone can shift a day.
 */

export type IsoDate = string;

const DAY = 86_400_000;

export function toDate(d: IsoDate): Date {
  const [y, m, dd] = d.slice(0, 10).split('-').map(Number);
  if (!isIsoDate(d)) throw new Error(`Invalid date: ${d}`);
  return new Date(Date.UTC(y, m - 1, dd));
}

export function isIsoDate(d: unknown): d is IsoDate {
  if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const [y, m, dd] = d.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, dd));
  return iso(date) === d;
}

export function iso(d: Date): IsoDate {
  return d.toISOString().slice(0, 10);
}

export function addDays(d: IsoDate, n: number): IsoDate {
  return iso(new Date(toDate(d).getTime() + n * DAY));
}

/** nth (1-based) weekday (0 = Sunday) of a month; n = -1 means the last one. */
function nthWeekday(year: number, month: number, weekday: number, n: number): Date {
  if (n > 0) {
    const first = new Date(Date.UTC(year, month, 1));
    const offset = (weekday - first.getUTCDay() + 7) % 7;
    return new Date(Date.UTC(year, month, 1 + offset + (n - 1) * 7));
  }
  const last = new Date(Date.UTC(year, month + 1, 0));
  const back = (last.getUTCDay() - weekday + 7) % 7;
  return new Date(Date.UTC(year, month, last.getUTCDate() - back));
}

function observed(d: Date): Date {
  const dow = d.getUTCDay();
  if (dow === 6) return new Date(d.getTime() - DAY);
  if (dow === 0) return new Date(d.getTime() + DAY);
  return d;
}

export type Holiday = { date: IsoDate; name: string; actual: IsoDate };

export type HolidayOverride = { date: IsoDate; name: string };
export type HolidayCalendar = { name(date: IsoDate): string | undefined };

/** Strictly parses a JSON array of public-holiday overrides. */
export function parseHolidayOverrides(raw: string | undefined | null): HolidayOverride[] {
  if (raw == null || raw.trim() === '') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('RECORDS_HOLIDAYS_JSON must be valid JSON');
  }
  if (!Array.isArray(parsed)) throw new Error('RECORDS_HOLIDAYS_JSON must be a JSON array of {date,name} entries');
  return parsed.map((entry, index) => {
    if (!entry || typeof entry !== 'object') throw new Error(`Holiday override ${index + 1} must be an object`);
    const value = entry as Record<string, unknown>;
    if (typeof value.date !== 'string' || !isIsoDate(value.date)) {
      throw new Error(`Holiday override ${index + 1} has an invalid date`);
    }
    if (typeof value.name !== 'string' || value.name.trim() === '') {
      throw new Error(`Holiday override ${index + 1} has an invalid name`);
    }
    return { date: value.date, name: value.name.trim() };
  });
}

/** Builds a calendar that preserves the default Washington calendar and applies overrides by date. */
export function createHolidayCalendar(overrides: readonly HolidayOverride[] = []): HolidayCalendar {
  const overrideMap = new Map(overrides.map((holiday) => [holiday.date, holiday.name]));
  return {
    name(date: IsoDate) {
      if (!isIsoDate(date)) throw new Error(`Invalid date: ${date}`);
      return overrideMap.get(date) ?? waHolidays(Number(date.slice(0, 4))).get(date);
    },
  };
}

export const defaultHolidayCalendar = createHolidayCalendar();

/** Holidays whose actual date falls in `year`, with their observed date (which may fall in the next/previous year). */
function holidaysForYear(year: number): Holiday[] {
  const fixed = (m: number, d: number) => new Date(Date.UTC(year, m, d));
  const list: [string, Date, boolean][] = [
    ["New Year's Day", fixed(0, 1), true],
    ['Martin Luther King Jr. Day', nthWeekday(year, 0, 1, 3), false],
    ["Presidents' Day", nthWeekday(year, 1, 1, 3), false],
    ['Memorial Day', nthWeekday(year, 4, 1, -1), false],
    ...(year >= 2022 ? ([['Juneteenth', fixed(5, 19), true]] as [string, Date, boolean][]) : []),
    ['Independence Day', fixed(6, 4), true],
    ['Labor Day', nthWeekday(year, 8, 1, 1), false],
    ['Veterans Day', fixed(10, 11), true],
    ['Thanksgiving Day', nthWeekday(year, 10, 4, 4), false],
    ['Native American Heritage Day', new Date(nthWeekday(year, 10, 4, 4).getTime() + DAY), false],
    ['Christmas Day', fixed(11, 25), true],
  ];
  return list.map(([name, d, canShift]) => ({ name, actual: iso(d), date: iso(canShift ? observed(d) : d) }));
}

const cache = new Map<number, Map<IsoDate, string>>();

/** Observed Washington legal holidays that land in `year` (observed date), keyed by date. */
export function waHolidays(year: number): Map<IsoDate, string> {
  const hit = cache.get(year);
  if (hit) return hit;
  const out = new Map<IsoDate, string>();
  for (const y of [year - 1, year, year + 1]) {
    for (const h of holidaysForYear(y)) {
      if (h.date.startsWith(`${year}-`)) out.set(h.date, h.date === h.actual ? h.name : `${h.name} (observed)`);
    }
  }
  cache.set(year, out);
  return out;
}

export function holidayName(d: IsoDate, calendar: HolidayCalendar = defaultHolidayCalendar): string | undefined {
  return calendar.name(d.slice(0, 10));
}

export function isWeekend(d: IsoDate): boolean {
  const dow = toDate(d).getUTCDay();
  return dow === 0 || dow === 6;
}

export function isBusinessDay(d: IsoDate, calendar: HolidayCalendar = defaultHolidayCalendar): boolean {
  return !isWeekend(d) && !holidayName(d, calendar);
}

/** The date `n` business days after `start` (the start day itself is not counted). */
export function addBusinessDays(start: IsoDate, n: number, calendar: HolidayCalendar = defaultHolidayCalendar): IsoDate {
  if (!isIsoDate(start)) throw new Error(`Invalid date: ${start}`);
  if (!Number.isInteger(n) || n < 0) throw new Error('Business-day count must be a non-negative integer');
  let d = start.slice(0, 10);
  let left = n;
  while (left > 0) {
    d = addDays(d, 1);
    if (isBusinessDay(d, calendar)) left--;
  }
  return d;
}

/** Business days elapsed after `start` up to and including `end` (0 when end <= start). */
export function businessDaysBetween(start: IsoDate, end: IsoDate, calendar: HolidayCalendar = defaultHolidayCalendar): number {
  if (!isIsoDate(start) || !isIsoDate(end)) throw new Error('Invalid date');
  let n = 0;
  for (let d = addDays(start, 1); d <= end.slice(0, 10); d = addDays(d, 1)) if (isBusinessDay(d, calendar)) n++;
  return n;
}

export type CalendarDay = { date: IsoDate; dow: string; kind: 'received' | 'business' | 'weekend' | 'holiday'; holiday?: string; business_day?: number; due: boolean; today: boolean };

/** A calendar strip starting on the receipt day, marking weekends, holidays, business-day numbers and the due day. */
export function calendarStrip(received: IsoDate, due: IsoDate, today: IsoDate, days = 30, calendar: HolidayCalendar = defaultHolidayCalendar): CalendarDay[] {
  if (!isIsoDate(received) || !isIsoDate(due) || !isIsoDate(today)) throw new Error('Invalid date');
  if (!Number.isInteger(days) || days < 1) throw new Error('Calendar length must be a positive integer');
  const out: CalendarDay[] = [];
  let bd = 0;
  for (let i = 0; i < days; i++) {
    const date = addDays(received, i);
    const hol = holidayName(date, calendar);
    const dow = toDate(date).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
    let kind: CalendarDay['kind'];
    if (i === 0) kind = 'received';
    else if (hol) kind = 'holiday';
    else if (isWeekend(date)) kind = 'weekend';
    else kind = 'business';
    if (kind === 'business') bd++;
    out.push({ date, dow, kind, holiday: hol, business_day: kind === 'business' ? bd : undefined, due: date === due, today: date === today });
  }
  return out;
}

/** Today's date in Washington (Pacific time). */
export function todayPacific(now = new Date()): IsoDate {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const value = (type: 'year' | 'month' | 'day') => parts.find((part) => part.type === type)?.value ?? '';
  return `${value('year')}-${value('month')}-${value('day')}`;
}
