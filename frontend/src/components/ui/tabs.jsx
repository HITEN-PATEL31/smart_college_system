import { cn } from '@/lib/utils';

/** Controlled tabs: <Tabs value onChange items=[{value,label,icon?,count?}] /> then render your own panel. */
export function Tabs({ value, onChange, items, className }) {
  return (
    <div role="tablist" className={cn('inline-flex max-w-full gap-1 overflow-x-auto rounded-lg bg-muted p-1 scroll-thin', className)}>
      {items.map((t) => (
        <button key={t.value} role="tab" aria-selected={value === t.value} onClick={() => onChange(t.value)}
          className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
            value === t.value ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
          {t.icon && <t.icon className="h-3.5 w-3.5" />}
          {t.label}
          {t.count != null && <span className="rounded-full bg-primary/10 px-1.5 text-[10px] text-primary">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}
