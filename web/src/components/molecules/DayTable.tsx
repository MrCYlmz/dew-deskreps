export interface DayTableRow {
  // YYYY-MM-DD.
  date: string;
  label: string;
  amount: number;
}

interface DayTableProps {
  // Ends the summary's name, visually hidden, so each one is unique.
  subject: string;
  caption: string;
  valueHeader: string;
  rows: readonly DayTableRow[];
}

// A closed disclosure with one row per day: a chart's accessible form
// (GH-11 UI draft §3.5). Left uncontrolled, so an open one stays open while
// its rows change.
export function DayTable({
  subject,
  caption,
  valueHeader,
  rows,
}: DayTableProps) {
  return (
    <details class="day-table">
      <summary class="day-table__summary">
        Days as a table<span class="visually-hidden">, {subject}</span>
      </summary>
      <table class="data-table data-table--small">
        <caption class="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col" class="data-table__number">
              {valueHeader}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.date}>
              <th scope="row">{row.label}</th>
              <td class="data-table__number">{row.amount}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
