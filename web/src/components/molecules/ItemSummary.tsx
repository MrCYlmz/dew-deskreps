import type { ComponentChildren } from 'preact';

interface ItemSummaryProps {
  title: string;
  // Shown after the title, such as a Tag.
  marks?: ComponentChildren;
  details: string;
}

export function ItemSummary({ title, marks, details }: ItemSummaryProps) {
  return (
    <div class="item-summary">
      <p class="item-summary__title">
        {title}
        {marks}
      </p>
      <p class="item-summary__details">{details}</p>
    </div>
  );
}
