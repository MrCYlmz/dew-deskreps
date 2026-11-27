import type { ComponentChildren } from 'preact';

interface PageLayoutProps {
  title: string;
  summary?: ComponentChildren;
  children: ComponentChildren;
}

export function PageLayout({ title, summary, children }: PageLayoutProps) {
  return (
    <div class="page-layout">
      <header class="page-layout__header">
        <h1 class="page-layout__title">{title}</h1>
        {summary}
      </header>
      <main class="page-layout__main">{children}</main>
    </div>
  );
}
