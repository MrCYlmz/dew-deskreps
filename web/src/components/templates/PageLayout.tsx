import type { ComponentChildren } from 'preact';

interface PageLayoutProps {
  title: string;
  nav: ComponentChildren;
  summary?: ComponentChildren;
  children: ComponentChildren;
}

export function PageLayout({ title, nav, summary, children }: PageLayoutProps) {
  return (
    <div class="page-layout">
      <header class="page-layout__header">
        <div class="page-layout__header-inner">
          <div class="page-layout__bar">
            <h1 class="page-layout__title">{title}</h1>
            {nav}
          </div>
          {summary}
        </div>
      </header>
      <main class="page-layout__main">{children}</main>
    </div>
  );
}
