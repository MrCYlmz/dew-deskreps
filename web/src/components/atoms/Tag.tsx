import type { ComponentChildren } from 'preact';

interface TagProps {
  children: ComponentChildren;
}

export function Tag({ children }: TagProps) {
  return <span class="tag">{children}</span>;
}
