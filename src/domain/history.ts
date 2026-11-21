// Listing entries and reminders by local day, newest first, in pages (SPEC
// §3.4, §7).

export interface HistoryWindow {
  // Local dates YYYY-MM-DD, both inclusive.
  from?: string | undefined;
  to?: string | undefined;
  limit: number;
  offset: number;
}

export interface HistoryPage<T> {
  items: T[];
  total: number;
}

// The local date, in the system time zone, of a UTC timestamp.
export function localDateOf(timestamp: string): string {
  const time = new Date(timestamp);
  const month = String(time.getMonth() + 1).padStart(2, '0');
  const day = String(time.getDate()).padStart(2, '0');
  return `${String(time.getFullYear())}-${month}-${day}`;
}

export function historyPage<T>(
  items: readonly T[],
  timestampOf: (item: T) => string,
  { from, to, limit, offset }: HistoryWindow,
): HistoryPage<T> {
  const selected = items
    .filter((item) => {
      // YYYY-MM-DD dates compare in order as strings.
      const date = localDateOf(timestampOf(item));
      return (
        (from === undefined || date >= from) && (to === undefined || date <= to)
      );
    })
    .sort(
      (first, second) =>
        Date.parse(timestampOf(second)) - Date.parse(timestampOf(first)),
    );
  return {
    items: selected.slice(offset, offset + limit),
    total: selected.length,
  };
}
