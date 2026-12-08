import { useQuery } from '@tanstack/react-query';
import { Armchair, CalendarDays, Clock, DoorOpen, UserRound } from 'lucide-react';
import { api } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { PageHeader, EmptyState, Skeleton } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { useState } from 'react';
import { cn, fmtDate, WEEKDAYS } from '@/lib/utils';

function SeatMap({ s }) {
  return (
    <div className="scroll-thin overflow-auto rounded-lg border bg-muted/30 p-3">
      <div className="mx-auto mb-2 w-1/2 rounded bg-foreground/80 py-0.5 text-center text-[9px] uppercase tracking-widest text-background">Front</div>
      <div className="mx-auto grid w-max gap-1" style={{ gridTemplateColumns: `repeat(${s.cols}, 1.6rem)` }}>
        {Array.from({ length: s.rows * s.cols }, (_, i) => {
          const r = Math.floor(i / s.cols) + 1; const c = (i % s.cols) + 1; const me = r === s.row && c === s.col;
          return <div key={i} className={cn('h-6 rounded-sm text-center text-[9px] leading-6', me ? 'animate-pulse bg-accent font-bold text-accent-foreground ring-2 ring-accent' : 'bg-card border')}>{me ? '★' : ''}</div>;
        })}
      </div>
    </div>
  );
}

export default function SeatCabin() {
  const [tab, setTab] = useState('seats');
  const seats = useQuery({ queryKey: ['stu', 'seats'], queryFn: () => api.get('/student/seats') });
  const cabins = useQuery({ queryKey: ['stu', 'cabins'], queryFn: () => api.get('/student/cabins') });
  const today = new Date().getDay();
  // group by professor
  const profs = Object.values((cabins.data || []).reduce((a, r) => { (a[r.id] ??= { ...r, subjects: [] }).subjects.push(`${r.subject_code}`); return a; }, {}));

  return (
    <>
      <PageHeader title="Seat & cabin finder" description="Find your exam seat and when each of your professors is in their cabin." />
      <Tabs className="mb-4" value={tab} onChange={setTab} items={[{ value: 'seats', label: 'Exam seats', icon: Armchair, count: seats.data?.length }, { value: 'cabins', label: 'Professor cabins', icon: DoorOpen }]} />
      {tab === 'seats' && (seats.isLoading ? <Skeleton className="h-64" /> : !seats.data.length ? <EmptyState icon={Armchair} title="No seat allotted yet" hint="Seating plans appear here once the exam cell publishes them." /> : (
        <div className="grid gap-4 lg:grid-cols-2">
          {seats.data.map((s) => (
            <Card key={s.exam_id}>
              <CardHeader><div><CardTitle>{s.subject_name}</CardTitle><CardDescription>{s.code} · {s.exam_name}</CardDescription></div><Badge tone="primary">{fmtDate(s.exam_date)}</Badge></CardHeader>
              <CardContent className="space-y-3">
                <div className="flex items-center gap-4">
                  <div className="grid h-16 w-16 place-items-center rounded-xl bg-accent text-accent-foreground"><span className="text-xl font-bold">{String.fromCharCode(64 + s.row)}{s.col}</span></div>
                  <div><p className="font-semibold">{s.hall_name}</p><p className="text-xs text-muted-foreground">Row {s.row} ({String.fromCharCode(64 + s.row)}), seat {s.col}{s.start_time && <> · reporting by {s.start_time}</>}</p></div>
                </div>
                <SeatMap s={s} />
              </CardContent>
            </Card>
          ))}
        </div>
      ))}
      {tab === 'cabins' && (cabins.isLoading ? <Skeleton className="h-64" /> : !profs.length ? <EmptyState icon={UserRound} title="No faculty assigned to your subjects" /> : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {profs.map((p) => {
            const hrsToday = p.hours.filter((h) => h.weekday === today);
            return (
              <Card key={p.id}><CardContent className="space-y-3">
                <div className="flex items-start justify-between gap-2"><div><p className="font-semibold">{p.full_name}</p><p className="text-xs text-muted-foreground">{p.designation} · {p.subjects.join(', ')}</p></div>{hrsToday.length > 0 && <Badge tone="success">in today</Badge>}</div>
                <div className="flex items-center gap-2 rounded-md bg-muted/60 px-3 py-2 text-sm"><DoorOpen className="h-4 w-4 text-primary" />{p.cabin ? <span><b>{p.cabin}</b> <span className="text-muted-foreground">· {[p.building, p.floor && `Floor ${p.floor}`].filter(Boolean).join(', ')}</span></span> : <span className="text-muted-foreground">Cabin not assigned</span>}</div>
                <div className="space-y-1">
                  {p.hours.length === 0 && <p className="text-xs text-muted-foreground">Hours not published yet</p>}
                  {p.hours.map((h, i) => <div key={i} className={cn('flex items-center justify-between rounded px-2 py-1 text-xs', h.weekday === today ? 'bg-primary/10 font-medium text-primary' : 'text-muted-foreground')}><span className="flex items-center gap-1.5"><CalendarDays className="h-3 w-3" />{WEEKDAYS[h.weekday]}</span><span className="flex items-center gap-1 tabular"><Clock className="h-3 w-3" />{h.start} – {h.end}</span></div>)}
                </div>
              </CardContent></Card>
            );
          })}
        </div>
      ))}
    </>
  );
}
