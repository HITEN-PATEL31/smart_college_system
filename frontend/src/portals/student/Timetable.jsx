import { useQuery } from '@tanstack/react-query';
import { CalendarClock, DoorOpen, Printer, UserRound } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { EmptyState, PageHeader, Skeleton } from '@/components/ui/misc';
import { TimetableGrid } from '@/components/TimetableGrid';
import { WEEKDAYS } from '@/lib/utils';

export default function Timetable() {
  const q = useQuery({ queryKey: ['tt', 'me'], queryFn: () => api.get('/timetable/me') });
  if (q.isLoading) return <Skeleton className="h-96" />;
  const { division, slots, periods, config } = q.data;
  if (!division) return <><PageHeader title="My timetable" /><EmptyState icon={CalendarClock} title="You are not in a division yet" hint="Your administrator will assign you to a division (A, B…) — your timetable appears here right after." /></>;
  if (!slots.length) return <><PageHeader title="My timetable" description={`Division ${division.label}`} /><EmptyState icon={CalendarClock} title="Timetable not published yet" hint="It will show up here as soon as it is generated." /></>;

  // next class from "now"
  const now = new Date(); const nowMin = now.getHours() * 60 + now.getMinutes(); const today = now.getDay();
  const per = new Map(periods.map((p) => [p.period, p]));
  const upcoming = slots.map((s) => ({ ...s, p: per.get(s.period) })).filter((s) => s.p)
    .map((s) => ({ ...s, delta: ((s.weekday - today + 7) % 7) * 1440 + s.p.startMin - nowMin }))
    .filter((s) => s.delta >= 0).sort((a, b) => a.delta - b.delta)[0];
  const subjects = [...new Map(slots.map((s) => [s.subjectId, s])).values()];

  return (
    <>
      <PageHeader title="My timetable" description={`Division ${division.label} · weekly schedule`} actions={<Button variant="outline" onClick={() => window.print()}><Printer className="h-4 w-4" />Print</Button>} />
      {upcoming && (
        <Card className="mb-4 border-primary/30 bg-primary/5"><CardContent className="flex flex-wrap items-center gap-x-6 gap-y-1">
          <Badge tone="primary">{upcoming.delta < 90 ? 'Up next' : 'Next class'}</Badge>
          <p className="font-medium">{upcoming.subjectName}</p>
          <p className="text-sm text-muted-foreground">{WEEKDAYS[upcoming.weekday]} · {upcoming.p.start}–{upcoming.p.end}</p>
          <p className="flex items-center gap-1.5 text-sm text-muted-foreground"><UserRound className="h-3.5 w-3.5" />{upcoming.professorName}</p>
          {upcoming.roomName && <p className="flex items-center gap-1.5 text-sm text-muted-foreground"><DoorOpen className="h-3.5 w-3.5" />{upcoming.roomName}</p>}
        </CardContent></Card>
      )}
      <TimetableGrid periods={periods} config={config} slots={slots}
        cell={(s) => (<><p className="truncate font-semibold leading-tight">{s.subjectName}</p><p className="truncate text-[11px] text-muted-foreground">{s.professorName}</p>{s.roomName && <p className="text-[11px] text-muted-foreground">{s.roomName}</p>}</>)} />
      <div className="mt-4 flex flex-wrap gap-2 text-xs">
        {subjects.map((s) => <span key={s.subjectId} className="rounded-full border px-2.5 py-1"><b>{s.subjectCode}</b> · {s.subjectName} · {s.professorName}</span>)}
      </div>
    </>
  );
}
