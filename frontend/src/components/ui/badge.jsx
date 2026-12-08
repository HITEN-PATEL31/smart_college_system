import { cva } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badge = cva('inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium leading-4', {
  variants: {
    tone: {
      neutral: 'bg-muted text-muted-foreground',
      primary: 'bg-primary/10 text-primary',
      success: 'bg-success/12 text-success',
      warning: 'bg-warning/15 text-warning',
      danger: 'bg-destructive/12 text-destructive',
      accent: 'bg-accent/20 text-foreground',
    },
  },
  defaultVariants: { tone: 'neutral' },
});
export const Badge = ({ className, tone, ...p }) => <span className={cn(badge({ tone }), className)} {...p} />;

const STATUS = { active: 'success', pending: 'warning', suspended: 'danger', P: 'success', A: 'danger', L: 'warning', paid: 'success', due: 'warning', overdue: 'danger' };
export const StatusBadge = ({ value, children }) => <Badge tone={STATUS[value] || 'neutral'}>{children ?? value}</Badge>;
