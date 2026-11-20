const clockTime = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

// Always HH:MM in local time; only the digits come from the locale, since some
// locales separate hours and minutes with a dot.
export function formatClockTime(iso: string): string {
  const parts = clockTime.formatToParts(new Date(iso));
  const hour = parts.find((part) => part.type === 'hour')?.value ?? '';
  const minute = parts.find((part) => part.type === 'minute')?.value ?? '';
  return `${hour}:${minute}`;
}
