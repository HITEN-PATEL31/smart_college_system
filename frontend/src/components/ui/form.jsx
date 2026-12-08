import { forwardRef, useId } from 'react';
import { cn } from '@/lib/utils';

const base = 'flex w-full rounded-md border bg-card px-3 text-sm shadow-sm transition-colors placeholder:text-muted-foreground/70 disabled:cursor-not-allowed disabled:opacity-60';

export const Input = forwardRef(({ className, ...p }, ref) => <input ref={ref} className={cn(base, 'h-9', className)} {...p} />);
Input.displayName = 'Input';
export const Textarea = forwardRef(({ className, ...p }, ref) => <textarea ref={ref} className={cn(base, 'min-h-[72px] py-2', className)} {...p} />);
Textarea.displayName = 'Textarea';
export const Select = forwardRef(({ className, children, ...p }, ref) => (
  <select ref={ref} className={cn(base, 'h-9 pr-8', className)} {...p}>{children}</select>
));
Select.displayName = 'Select';
export const Label = ({ className, ...p }) => <label className={cn('text-xs font-medium text-muted-foreground', className)} {...p} />;

/** Label + control + hint/error in one tidy block. Children receive the generated id via render-prop or are cloned as-is. */
export function Field({ label, hint, error, className, children }) {
  const id = useId();
  return (
    <div className={cn('space-y-1.5', className)}>
      {label && <Label htmlFor={id}>{label}</Label>}
      {typeof children === 'function' ? children(id) : children}
      {error ? <p className="text-xs text-destructive">{error}</p> : hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

export function Switch({ checked, onChange, label, disabled, id }) {
  return (
    <button
      type="button" role="switch" aria-checked={checked} aria-label={label} id={id} disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn('relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-50', checked ? 'bg-primary' : 'bg-muted-foreground/30')}
    >
      <span className={cn('inline-block h-4 w-4 rounded-full bg-white shadow transition-transform', checked ? 'translate-x-[18px]' : 'translate-x-0.5')} />
    </button>
  );
}
