/** NYSE trading calendar: regular hours 09:30–16:00 America/New_York, full-day holidays. */
const HOLIDAYS = new Set([
  // 2024
  "2024-01-01", "2024-01-15", "2024-02-19", "2024-03-29", "2024-05-27", "2024-06-19", "2024-07-04", "2024-09-02", "2024-11-28", "2024-12-25",
  // 2025
  "2025-01-01", "2025-01-09", "2025-01-20", "2025-02-17", "2025-04-18", "2025-05-26", "2025-06-19", "2025-07-04", "2025-09-01", "2025-11-27", "2025-12-25",
  // 2026
  "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
  // 2027
  "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24",
]);
/** Early closes (13:00 ET). */
const EARLY = new Set(["2024-07-03", "2024-11-29", "2024-12-24", "2025-07-03", "2025-11-28", "2025-12-24", "2026-11-27", "2026-12-24", "2027-11-26"]);

const fmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hour12: false });

export function nyParts(d: Date) {
  const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
  const hour = Number(p.hour) % 24;
  return { date: `${p.year}-${p.month}-${p.day}`, weekday: p.weekday as string, minutes: hour * 60 + Number(p.minute) };
}

export const isHoliday = (date: string) => HOLIDAYS.has(date);
export function isTradingDate(date: string) {
  const wd = new Date(date + "T12:00:00Z").getUTCDay();
  return wd !== 0 && wd !== 6 && !HOLIDAYS.has(date);
}

export type Session = "pre" | "regular" | "post" | "closed";
export function marketSession(d = new Date()): { session: Session; date: string; isHoliday: boolean; closesAt: string } {
  const { date, minutes } = nyParts(d);
  const close = EARLY.has(date) ? 13 * 60 : 16 * 60;
  const closesAt = EARLY.has(date) ? "13:00 ET" : "16:00 ET";
  if (!isTradingDate(date)) return { session: "closed", date, isHoliday: isHoliday(date), closesAt };
  if (minutes >= 570 && minutes < close) return { session: "regular", date, isHoliday: false, closesAt };
  if (minutes >= 240 && minutes < 570) return { session: "pre", date, isHoliday: false, closesAt };
  if (minutes >= close && minutes < 20 * 60) return { session: "post", date, isHoliday: false, closesAt };
  return { session: "closed", date, isHoliday: false, closesAt };
}

/** Last `n` trading dates up to and including `end` (YYYY-MM-DD), ascending. */
export function tradingDates(n: number, end: string): string[] {
  const out: string[] = [];
  const d = new Date(end + "T12:00:00Z");
  while (out.length < n) {
    const s = d.toISOString().slice(0, 10);
    if (isTradingDate(s)) out.push(s);
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return out.reverse();
}
export function previousTradingDate(date: string) {
  const d = new Date(date + "T12:00:00Z");
  do d.setUTCDate(d.getUTCDate() - 1); while (!isTradingDate(d.toISOString().slice(0, 10)));
  return d.toISOString().slice(0, 10);
}
