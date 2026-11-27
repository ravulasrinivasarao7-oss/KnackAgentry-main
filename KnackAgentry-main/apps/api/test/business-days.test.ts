import { describe, expect, it } from 'vitest';
import { addBusinessDays, businessDaysBetween, calendarStrip, holidayName, isBusinessDay, waHolidays } from '../src/lib/business-days.js';

describe('Washington legal holidays (RCW 1.16.050)', () => {
  it('lists the 2026 holidays with observed dates', () => {
    expect([...waHolidays(2026).keys()].sort()).toEqual([
      '2026-01-01', // New Year's Day (Thu)
      '2026-01-19', // MLK Day, 3rd Mon Jan
      '2026-02-16', // Presidents' Day, 3rd Mon Feb
      '2026-05-25', // Memorial Day, last Mon May
      '2026-06-19', // Juneteenth (Fri)
      '2026-07-03', // Independence Day on Sat -> observed Fri
      '2026-09-07', // Labor Day, 1st Mon Sep
      '2026-11-11', // Veterans Day (Wed)
      '2026-11-26', // Thanksgiving, 4th Thu Nov
      '2026-11-27', // Native American Heritage Day
      '2026-12-25', // Christmas (Fri)
    ]);
  });

  it('moves a Sunday holiday to Monday', () => {
    expect(holidayName('2022-12-26')).toMatch(/Christmas/);
    expect(holidayName('2029-11-12')).toMatch(/Veterans/);
    expect(isBusinessDay('2022-12-26')).toBe(false);
  });

  it('moves a Saturday holiday to Friday, even across a year boundary', () => {
    expect(holidayName('2027-06-18')).toMatch(/Juneteenth/);
    expect(holidayName('2021-12-31')).toMatch(/New Year/);
    expect(isBusinessDay('2026-07-03')).toBe(false);
  });

  it('computes floating holidays for other years', () => {
    expect(holidayName('2027-11-25')).toBe('Thanksgiving Day');
    expect(holidayName('2027-11-26')).toBe('Native American Heritage Day');
    expect(holidayName('2025-05-26')).toBe('Memorial Day');
    expect(holidayName('2025-01-20')).toBe('Martin Luther King Jr. Day');
  });
});

describe('business days', () => {
  it('skips weekends', () => {
    expect(isBusinessDay('2026-11-28')).toBe(false);
    expect(isBusinessDay('2026-11-30')).toBe(true);
    expect(addBusinessDays('2026-11-20', 1)).toBe('2026-11-23');
  });

  it('5-day response for a request received Tue Nov 24, 2026 is due Thu Dec 3 (Thanksgiving week)', () => {
    expect(addBusinessDays('2026-11-24', 5)).toBe('2026-12-03');
  });

  it('counts around Christmas and New Year', () => {
    // Dec 24 2026 (Thu) -> Dec 28, 29, 30, 31, Jan 4 (Jan 1 holiday)
    expect(addBusinessDays('2026-12-24', 5)).toBe('2027-01-04');
  });

  it('counts a receipt on a weekend from the next business day', () => {
    expect(addBusinessDays('2026-11-21', 5)).toBe('2026-12-01');
  });

  it('counts business days elapsed', () => {
    expect(businessDaysBetween('2026-11-24', '2026-11-25')).toBe(1);
    expect(businessDaysBetween('2026-11-24', '2026-11-30')).toBe(2);
    expect(businessDaysBetween('2026-11-24', '2026-12-03')).toBe(5);
    expect(businessDaysBetween('2026-11-24', '2026-11-24')).toBe(0);
  });

  it('builds a 30-day calendar strip with weekends, holidays and the due day', () => {
    const s = calendarStrip('2026-11-24', '2026-12-03', '2026-11-25');
    expect(s).toHaveLength(30);
    expect(s[0].kind).toBe('received');
    expect(s[1]).toMatchObject({ date: '2026-11-25', kind: 'business', business_day: 1, today: true });
    expect(s[2]).toMatchObject({ date: '2026-11-26', kind: 'holiday' });
    expect(s[4]).toMatchObject({ date: '2026-11-28', kind: 'weekend' });
    expect(s.find((d) => d.due)).toMatchObject({ date: '2026-12-03', business_day: 5 });
  });

  it('matches the November 26, 2026 F1 receipt scenario day-by-day', () => {
    const strip = calendarStrip('2026-11-26', '2026-12-04', '2026-11-26', 9);
    expect(strip.map((day) => ({ date: day.date, kind: day.kind, business_day: day.business_day, due: day.due }))).toEqual([
      { date: '2026-11-26', kind: 'received', business_day: undefined, due: false },
      { date: '2026-11-27', kind: 'holiday', business_day: undefined, due: false },
      { date: '2026-11-28', kind: 'weekend', business_day: undefined, due: false },
      { date: '2026-11-29', kind: 'weekend', business_day: undefined, due: false },
      { date: '2026-11-30', kind: 'business', business_day: 1, due: false },
      { date: '2026-12-01', kind: 'business', business_day: 2, due: false },
      { date: '2026-12-02', kind: 'business', business_day: 3, due: false },
      { date: '2026-12-03', kind: 'business', business_day: 4, due: false },
      { date: '2026-12-04', kind: 'business', business_day: 5, due: true },
    ]);
  });
});
