import type { ComponentChildren } from 'preact';

interface PageLayoutProps {
  title: string;
  children: ComponentChildren;
}

export function PageLayout({ title, children }: PageLayoutProps) {
  return (
    <div class="page-layout">
      <header class="page-layout__header">
        <h1 class="page-layout__title">{title}</h1>
      </header>
      <main class="page-layout__main" aria-live="polite">
        {children}
      </main>
    </div>
  );
}
