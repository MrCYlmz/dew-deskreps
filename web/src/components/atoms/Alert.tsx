import type { ComponentChildren } from 'preact';

interface AlertProps {
  children: ComponentChildren;
}

export function Alert({ children }: AlertProps) {
  return (
    <p role="alert" class="alert">
      {children}
    </p>
  );
}
