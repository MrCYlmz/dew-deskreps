import type { ComponentChildren } from 'preact';

interface PageColumnsProps {
  primary: ComponentChildren;
  secondary: ComponentChildren;
}

// Plain divs, not aside: the columns add no landmark (GH-56 UI draft §2).
export function PageColumns({ primary, secondary }: PageColumnsProps) {
  return (
    <div class="page-columns">
      <div class="page-columns__primary">{primary}</div>
      <div class="page-columns__secondary">{secondary}</div>
    </div>
  );
}
