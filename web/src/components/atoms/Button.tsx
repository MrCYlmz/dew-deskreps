import type { ComponentChildren, Ref } from 'preact';

interface ButtonProps {
  children: ComponentChildren;
  variant?: 'primary' | 'secondary';
  type?: 'button' | 'submit';
  // Busy keeps the button focusable (aria-disabled, not disabled) and ignores
  // its clicks; a busy button does not take focus from a click either, so
  // focus stays on the button that started the action.
  busy?: boolean;
  label?: string;
  onClick?: () => void;
  ref?: Ref<HTMLButtonElement> | undefined;
}

export function Button({
  children,
  variant = 'secondary',
  type = 'button',
  busy = false,
  label,
  onClick,
  ref,
}: ButtonProps) {
  return (
    <button
      ref={ref ?? null}
      type={type}
      class={variant === 'primary' ? 'button button--primary' : 'button'}
      aria-disabled={busy ? 'true' : undefined}
      aria-label={label}
      onMouseDown={(event) => {
        if (busy) event.preventDefault();
      }}
      onClick={(event) => {
        if (busy) {
          event.preventDefault();
          return;
        }
        onClick?.();
      }}
    >
      {children}
    </button>
  );
}
