/**
 * Korean business-day arithmetic for the paid API.
 * Holiday dataset: 2023-2027 (2027 provisional), same dataset as the Korea BizKit MCP server.
 */

import { HOLIDAY_BY_DATE, type Holiday } from "../data/holidays.js";
import { daysBetween, iso, shift, weekday, WEEKDAY_EN, type YMD } from "./dates.js";

const MAX_SPAN_DAYS = 3660;

export interface CalendarOptions {
  /** kr = Sat+Sun off with holidays | kr_sat_half = Sun off | none = no weekend rule */
  calendar?: "kr" | "kr_sat_half" | "none";
  extraClosedDates?: string[];
}

function weekendOff(mode: string): number[] {
  if (mode === "none") return [];
  if (mode === "kr_sat_half") return [0];
  return [0, 6];
}

export function holidaysOn(ymd: YMD): Holiday[] {
  return HOLIDAY_BY_DATE[iso(ymd)] ?? [];
}

export function isBusinessDay(ymd: YMD, options: CalendarOptions = {}): boolean {
  const mode = options.calendar ?? "kr";
  if (weekendOff(mode).includes(weekday(ymd))) return false;
  if ((options.extraClosedDates ?? []).includes(iso(ymd))) return false;
  if (mode === "none") return true;
  return holidaysOn(ymd).length === 0;
}

export function addBusinessDays(start: YMD, count: number, options: CalendarOptions = {}) {
  if (!Number.isInteger(count)) throw new Error("days must be an integer");
  if (Math.abs(count) > MAX_SPAN_DAYS) throw new Error(`days must be within ±${MAX_SPAN_DAYS}`);
  const step = count > 0 ? 1 : count < 0 ? -1 : 0;
  let cursor = start;
  let remaining = Math.abs(count);
  const skipped: { date: string; reason: string }[] = [];
  let guard = 0;
  while (remaining > 0) {
    cursor = shift(cursor, step);
    guard += 1;
    if (guard > MAX_SPAN_DAYS * 3) throw new Error("calculation exceeded the guard limit");
    if (isBusinessDay(cursor, options)) {
      remaining -= 1;
    } else if (skipped.length < 300) {
      const holiday = holidaysOn(cursor);
      skipped.push({
        date: iso(cursor),
        reason: holiday.length ? `holiday: ${holiday.map((h) => h.name).join(" / ")}` : "weekend",
      });
    }
  }
  return {
    start: iso(start),
    days: count,
    result: iso(cursor),
    result_weekday: WEEKDAY_EN[weekday(cursor)],
    skipped,
  };
}

export function countBusinessDays(from: YMD, to: YMD, options: CalendarOptions & { inclusive?: boolean } = {}) {
  let start = from;
  let end = to;
  if (daysBetween(from, to) < 0) [start, end] = [to, from];
  const span = daysBetween(start, end);
  if (span > MAX_SPAN_DAYS) throw new Error(`range must be within ${MAX_SPAN_DAYS} days`);
  const inclusive = options.inclusive ?? true;
  let businessDays = 0;
  const last = inclusive ? span : span - 1;
  for (let i = 0; i <= last; i += 1) if (isBusinessDay(shift(start, i), options)) businessDays += 1;
  const totalDays = inclusive ? span + 1 : span;
  return {
    from: iso(start),
    to: iso(end),
    business_days: businessDays,
    total_days: totalDays,
    non_business_days: totalDays - businessDays,
  };
}

export function nextBusinessDay(from: YMD, options: CalendarOptions & { includeToday?: boolean } = {}) {
  if (options.includeToday && isBusinessDay(from, options)) {
    return { date: iso(from), weekday: WEEKDAY_EN[weekday(from)] };
  }
  let cursor = from;
  for (let i = 0; i < MAX_SPAN_DAYS; i += 1) {
    cursor = shift(cursor, 1);
    if (isBusinessDay(cursor, options)) return { date: iso(cursor), weekday: WEEKDAY_EN[weekday(cursor)] };
  }
  throw new Error("no business day found within the guard limit");
}

export function describeDay(ymd: YMD, options: CalendarOptions = {}) {
  return {
    date: iso(ymd),
    weekday: WEEKDAY_EN[weekday(ymd)],
    holidays: holidaysOn(ymd).map((h) => ({ name: h.name, name_en: h.name_en, type: h.type })),
    is_business_day: isBusinessDay(ymd, options),
  };
}
