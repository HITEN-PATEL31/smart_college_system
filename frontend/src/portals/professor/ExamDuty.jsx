import { useQuery } from '@tanstack/react-query';
import { CalendarDays, Clock, ShieldCheck } from 'lucide-react';
import { api } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { PageHeader, EmptyState, Skeleton } from '@/components/ui/misc';
import { Badge } from '@/components/ui/badge';
import { fmtDate } from '@/lib/utils';

function Map({ d }) {
  const seat = new window.Map(d.seats.map((s) => [`${s.row}-${s.col}`, s]));
  return (
    <div className="scroll-thin overflow-auto rounded-lg border bg-muted/30 p-3">
      <div className="mx-auto mb-2 w-1/2 rounded bg-foreground/80 py-0.5 text-center text-[9px] uppercase tracking-widest text-background">Front</div>
      <div className="mx-auto grid w-max gap-1" style={{ gridTemplateColumns: `repeat(${d.cols}, 2.4rem)` }}>
        {Array.from({ length: d.rows * d.cols }, (_, i) => {
          const r = Math.floor(i / d.cols) + 1; const c = (i % d.cols) + 1; const s = seat.get(`${r}-${c}`);
          return <div key={i} title={s ? `${s.name} · ${s.enrollmentNo}` : 'Empty'} className={`grid h-8 place-items-center rounded text-[9px] font-medium ${s ? 'bg-primary/15 text-primary' : 'border border-dashed text-transparent'}`}>{s ? s.enrollmentNo.slice(-4) : '·'}</div>;
        })}
      </div>
    </div>
  );
}

export default function ExamDuty() {
  const q = useQuery({ queryKey: ['prof', 'duties'], queryFn: () => api.get('/professor/duties') });
  if (q.isLoading) return <Skeleton className="h-72" />;
  return (
    <>
      <PageHeader title="Exam duty" description="Your invigilation assignments with the seating plan of each hall." />
      {!q.data.length ? <EmptyState icon={ShieldCheck} title="No upcoming duties" hint="When the administrator assigns you to an exam hall it will show up here." /> : (
        <div className="grid gap-4 xl:grid-cols-2">
          {q.data.map((d) => (
            <Card key={`${d.exam_id}-${d.hall_id}`}>
              <CardHeader><div><CardTitle>{d.subject_name}</CardTitle><CardDescription>{d.code} · {d.exam_name}</CardDescription></div><Badge tone="primary">{d.hall_name}</Badge></CardHeader>
              <CardContent className="space-y-3">
                <div className="flex flex-wrap gap-4 text-xs text-muted-foreground"><span className="flex items-center gap-1.5"><CalendarDays className="h-3.5 w-3.5" />{fmtDate(d.exam_date)}</span>{d.start_time && <span className="flex items-center gap-1.5"><Clock className="h-3.5 w-3.5" />{d.start_time}</span>}<span>{d.seats.length} candidates</span></div>
                <Map d={d} />
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
