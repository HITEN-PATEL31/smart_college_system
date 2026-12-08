import { Inbox, Loader2, TrendingUp } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Card } from './card';

export const Skeleton = ({ className }) => <div className={cn('animate-pulse rounded bg-muted', className)} />;
export const Spinner = ({ className }) => <Loader2 className={cn('h-4 w-4 animate-spin text-muted-foreground', className)} />;

export const EmptyState = ({ title = 'Nothing here yet', hint, icon: Icon = Inbox, className, children }) => (
  <div className={cn('flex flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed px-6 py-10 text-center', className)}>
    <Icon className="h-6 w-6 text-muted-foreground/60" />
    <p className="text-sm font-medium">{title}</p>
    {hint && <p className="max-w-sm text-xs text-muted-foreground">{hint}</p>}
    {children}
  </div>
);

export const PageHeader = ({ title, description, actions }) => (
  <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
    <div>
      <h1 className="text-xl font-semibold">{title}</h1>
      {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
    </div>
    {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
  </div>
);

export function Stat({ label, value, hint, icon: Icon = TrendingUp, tone = 'primary' }) {
  const tones = { primary: 'bg-primary/10 text-primary', success: 'bg-success/12 text-success', warning: 'bg-warning/15 text-warning', danger: 'bg-destructive/12 text-destructive', accent: 'bg-accent/25 text-foreground' };
  return (
    <Card className="flex items-center gap-3 p-4">
      <div className={cn('grid h-10 w-10 shrink-0 place-items-center rounded-lg', tones[tone])}><Icon className="h-5 w-5" /></div>
      <div className="min-w-0">
        <p className="truncate text-xs text-muted-foreground">{label}</p>
        <p className="tabular text-xl font-semibold leading-tight">{value}</p>
        {hint && <p className="truncate text-[11px] text-muted-foreground">{hint}</p>}
      </div>
    </Card>
  );
}

export const Progress = ({ value, tone = 'primary', className }) => (
  <div className={cn('h-1.5 w-full overflow-hidden rounded-full bg-muted', className)}>
    <div className={cn('h-full rounded-full transition-all', { primary: 'bg-primary', success: 'bg-success', warning: 'bg-warning', danger: 'bg-destructive' }[tone])} style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
  </div>
);

export const ErrorBox = ({ error }) => error ? <div className="rounded-md border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive">{error.message}</div> : null;
export const KeyValue = ({ k, v }) => (<div><dt className="text-[11px] uppercase tracking-wide text-muted-foreground">{k}</dt><dd className="mt-0.5 text-sm font-medium">{v || '—'}</dd></div>);
