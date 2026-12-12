/** Date helpers for Korea (KST, calendar days, no time zones inside the logic). */

export interface YMD {
  y: number;
  m: number;
  d: number;
}

const DATE_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;
const COMPACT_RE = /^(\d{4})(\d{2})(\d{2})$/;

/** Accepts 2026-12-13, 2026.12.13, 2026/12/13, 2026년 12월 13일, 20261213. */
export function parseDate(value: unknown, field = "date"): YMD {
  if (value === null || value === undefined || value === "") {
    throw new Error(`"${field}" is required (format YYYY-MM-DD)`);
  }
  const raw = String(value).trim();
  const normalized = raw
    .replace(/[./]/g, "-")
    .replace(/년|월/g, "-")
    .replace(/일/g, "")
    .replace(/\s+/g, "");
  const m = DATE_RE.exec(normalized) ?? COMPACT_RE.exec(normalized);
  if (!m) throw new Error(`"${field}" is not a date: ${raw} (expected YYYY-MM-DD)`);
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    throw new Error(`"${field}" is not a valid calendar date: ${raw}`);
  }
  return { y, m: mo, d };
}

export function iso(ymd: YMD): string {
  return `${ymd.y}-${String(ymd.m).padStart(2, "0")}-${String(ymd.d).padStart(2, "0")}`;
}

export function toUTC(ymd: YMD): Date {
  return new Date(Date.UTC(ymd.y, ymd.m - 1, ymd.d));
}

export function fromUTC(dt: Date): YMD {
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}

export function shift(ymd: YMD, deltaDays: number): YMD {
  const dt = toUTC(ymd);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return fromUTC(dt);
}

/** 0 = Sunday ... 6 = Saturday */
export function weekday(ymd: YMD): number {
  return toUTC(ymd).getUTCDay();
}

export function daysBetween(a: YMD, b: YMD): number {
  return Math.round((toUTC(b).getTime() - toUTC(a).getTime()) / 86400000);
}

/** Today in KST, regardless of the server time zone. */
export function todayKST(): YMD {
  const now = new Date(Date.now() + 9 * 3600 * 1000);
  return {
    y: now.getUTCFullYear(),
    m: now.getUTCMonth() + 1,
    d: now.getUTCDate(),
  };
}

export const WEEKDAY_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const WEEKDAY_KO = ["일요일", "월요일", "화요일", "수요일", "목요일", "금요일", "토요일"];
