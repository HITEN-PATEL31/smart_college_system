import { cn } from '@/lib/utils';

export const Card = ({ className, ...p }) => <div className={cn('rounded-lg border bg-card shadow-card', className)} {...p} />;
export const CardHeader = ({ className, ...p }) => <div className={cn('flex items-start justify-between gap-3 border-b px-4 py-3', className)} {...p} />;
export const CardTitle = ({ className, ...p }) => <h3 className={cn('text-sm font-semibold leading-tight', className)} {...p} />;
export const CardDescription = ({ className, ...p }) => <p className={cn('mt-0.5 text-xs text-muted-foreground', className)} {...p} />;
export const CardContent = ({ className, ...p }) => <div className={cn('p-4', className)} {...p} />;
