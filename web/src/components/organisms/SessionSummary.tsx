import { formatClockTime } from '../../logic/formatClockTime';

interface SessionSummaryProps {
  startedAt: string;
}

export function SessionSummary({ startedAt }: SessionSummaryProps) {
  return (
    <p class="session-summary">{`Session started at ${formatClockTime(startedAt)}`}</p>
  );
}
