import type { Bar } from '../../logic/stats';

interface BarChartProps {
  // In viewBox units of 300 × 100, standing on the bottom edge.
  bars: readonly Bar[];
  startLabel: string;
  endLabel: string;
}

// Hidden from assistive tech: the table next to it carries the same numbers
// (GH-11 UI draft §3.4).
export function BarChart({ bars, startLabel, endLabel }: BarChartProps) {
  return (
    <div class="bar-chart" aria-hidden="true">
      <svg
        class="bar-chart__plot"
        viewBox="0 0 300 100"
        preserveAspectRatio="none"
        aria-hidden="true"
        focusable="false"
      >
        {bars.map((bar) => (
          <rect
            key={bar.date}
            x={bar.x}
            y={bar.y}
            width={bar.width}
            height={bar.height}
            fill="currentColor"
          />
        ))}
      </svg>
      <div class="bar-chart__axis">
        <span>{startLabel}</span>
        <span>{endLabel}</span>
      </div>
    </div>
  );
}
