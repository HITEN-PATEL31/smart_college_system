import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, ChevronDown } from 'lucide-react';
import { api } from '@/lib/api';
import { Card, CardContent } from '@/components/ui/card';
import { Progress, PageHeader, Skeleton, EmptyState } from '@/components/ui/misc';
import { StatusBadge } from '@/components/ui/badge';
import { cn, fmtDate } from '@/lib/utils';

function Log({ subjectId }) {
  const q = useQuery({ queryKey: ['stu', 'att-log', subjectId], queryFn: () => api.get(`/student/attendance/${subjectId}/log`) });
  if (q.isLoading) return <Skeleton className="h-16" />;
  return (
    <div className="flex flex-wrap gap-1.5 border-t bg-muted/30 p-3">
      {q.data.length === 0 && <span className="text-xs text-muted-foreground">No classes recorded yet</span>}
      {q.data.map((r, i) => <span key={i} title={`${fmtDate(r.date)} · period ${r.slot}`} className="flex items-center gap-1 rounded border bg-card px-1.5 py-0.5 text-[11px]"><StatusBadge value={r.status.trim()}>{r.status.trim()}</StatusBadge>{fmtDate(r.date).slice(0, 6)}</span>)}
    </div>
  );
}

export default function Attendance() {
  const [target, setTarget] = useState(75);
  const [open, setOpen] = useState(null);
  const q = useQuery({ queryKey: ['stu', 'attendance', target], queryFn: () => api.get('/student/attendance', { target }), placeholderData: (p) => p });
  if (!q.data) return <Skeleton className="h-96" />;
  const { overall, subjects } = q.data;
  const tone = (p) => (p >= target ? 'success' : p >= target - 10 ? 'warning' : 'danger');

  return (
    <>
      <PageHeader title="Attendance & calculator" description="Leave counts as attended. Move the slider to plan against your institute's minimum." />
      <div className="mb-4 grid gap-4 md:grid-cols-[260px_1fr]">
        <Card><CardContent className="flex flex-col items-center gap-1 py-6">
          <div className="relative grid h-28 w-28 place-items-center rounded-full" style={{ background: `conic-gradient(rgb(var(--${tone(overall) === 'success' ? 'success' : tone(overall) === 'warning' ? 'warning' : 'destructive'})) ${overall * 3.6}deg, rgb(var(--muted)) 0)` }}>
            <div className="grid h-[88px] w-[88px] place-items-center rounded-full bg-card"><span className="tabular text-2xl font-semibold">{overall}%</span></div>
          </div>
          <p className="mt-2 text-sm font-medium">Overall attendance</p>
        </CardContent></Card>
        <Card><CardContent className="flex h-full flex-col justify-center gap-3">
          <div className="flex items-center justify-between"><label htmlFor="target" className="text-sm font-medium">Minimum required</label><span className="tabular rounded-md bg-primary/10 px-2 py-0.5 text-sm font-semibold text-primary">{target}%</span></div>
          <input id="target" type="range" min={50} max={100} step={5} value={target} onChange={(e) => setTarget(+e.target.value)} className="w-full accent-[rgb(var(--primary))]" />
          <p className="text-xs text-muted-foreground">Each subject below shows how many more classes you can skip — or must attend in a row — to stay at or above {target}%.</p>
        </CardContent></Card>
      </div>

      {subjects.length === 0 ? <EmptyState title="No subjects for your semester yet" /> : (
        <div className="space-y-3">
          {subjects.map((s) => {
            const p = s.projection;
            return (
              <Card key={s.subject_id} className="overflow-hidden">
                <button className="flex w-full flex-wrap items-center gap-x-6 gap-y-2 p-4 text-left" onClick={() => setOpen(open === s.subject_id ? null : s.subject_id)} aria-expanded={open === s.subject_id}>
                  <div className="min-w-[180px] flex-1"><p className="font-medium">{s.name}</p><p className="font-mono text-[11px] text-muted-foreground">{s.code} · {s.attended}/{s.total} classes</p></div>
                  <div className="w-full max-w-[220px] flex-1"><div className="mb-1 flex justify-between text-xs"><span className="tabular font-semibold">{s.pct}%</span><span className="text-muted-foreground">{s.present} present · {s.leave} leave</span></div><Progress value={s.pct} tone={tone(s.pct)} /></div>
                  <div className={cn('flex min-w-[210px] items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium', p.safe ? 'bg-success/10 text-success' : 'bg-destructive/10 text-destructive')}>
                    {p.safe ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
                    {s.total === 0 ? 'No classes yet' : p.safe ? (p.canSkip > 0 ? `You can skip ${p.canSkip} more class${p.canSkip > 1 ? 'es' : ''}` : 'Right on the limit — don’t skip') : p.mustAttend === null ? 'Target unreachable' : `Attend next ${p.mustAttend} class${p.mustAttend > 1 ? 'es' : ''} in a row`}
                  </div>
                  <ChevronDown className={cn('h-4 w-4 text-muted-foreground transition-transform', open === s.subject_id && 'rotate-180')} />
                </button>
                {open === s.subject_id && <Log subjectId={s.subject_id} />}
              </Card>
            );
          })}
        </div>
      )}
    </>
  );
}
