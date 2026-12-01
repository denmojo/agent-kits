import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MONTH = 30 * DAY;
const YEAR = 365 * DAY;

/** "2 hours ago", "yesterday", "3 months ago". Coarsens as the gap widens. */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const delta = new Date(iso).getTime() - now; // negative in the past
  const gap = Math.abs(delta);
  if (gap < MINUTE) return "just now";
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  if (gap < HOUR) return rtf.format(Math.round(delta / MINUTE), "minute");
  if (gap < DAY) return rtf.format(Math.round(delta / HOUR), "hour");
  if (gap < MONTH) return rtf.format(Math.round(delta / DAY), "day");
  if (gap < YEAR) return rtf.format(Math.round(delta / MONTH), "month");
  return rtf.format(Math.round(delta / YEAR), "year");
}
