// The browser's local calendar date as YYYY-MM-DD (§3.4).
export function localDate(moment: Date): string {
  const year = String(moment.getFullYear()).padStart(4, '0');
  const month = String(moment.getMonth() + 1).padStart(2, '0');
  const day = String(moment.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function isOnLaterLocalDate(moment: Date, now: Date): boolean {
  return localDate(moment) > localDate(now);
}
