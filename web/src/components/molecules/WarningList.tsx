interface WarningListProps {
  warnings: readonly { code: string; message: string }[];
}

// Not a live region: warnings come and go with the daemon and would interrupt.
export function WarningList({ warnings }: WarningListProps) {
  return (
    <section>
      <h2 class="visually-hidden">Warnings</h2>
      <ul class="warning-list">
        {warnings.map((warning) => (
          <li key={warning.code} class="warning-list__item">
            <span class="warning-list__prefix">Warning:</span> {warning.message}
          </li>
        ))}
      </ul>
    </section>
  );
}
