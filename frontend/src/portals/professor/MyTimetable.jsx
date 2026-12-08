import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AlertTriangle, CalendarClock, Info, Lightbulb, Save, Sparkles, SlidersHorizontal } from 'lucide-react';
import { api } from '@/lib/api';
import { useSite } from '@/context/ThemeContext';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input, Switch } from '@/components/ui/form';
import { Badge } from '@/components/ui/badge';
import { EmptyState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { TimetableGrid } from '@/components/TimetableGrid';
import { cn, WEEKDAYS } from '@/lib/utils';

const PRESETS = [
  ['Full day', (g) => [g.first, g.last]],
  ['Morning (till break)', (g) => [g.first, g.beforeBreak]],
  ['Afternoon', (g) => [g.afterBreak, g.last]],
];

function Availability({ cfg }) {
  const toast = useToast(); const qc = useQueryClient();
  const cur = useQuery({ queryKey: ['tt', 'avail'], queryFn: () => api.get('/timetable/availability/me') });
  const [rows, setRows] = useState(null);
  const periods = cfg.periods;
  const g = useMemo(() => {
    const br = periods.find((p, i) => periods[i + 1] && periods[i + 1].startMin > p.endMin);
    const nextAfter = br ? periods[periods.indexOf(br) + 1] : null;
    return { first: periods[0].start, last: periods.at(-1).end, beforeBreak: (br || periods.at(-1)).end, afterBreak: (nextAfter || periods[0]).start };
  }, [periods]);

  useEffect(() => {
    if (!cur.data) return;
    const m = new Map(cur.data.windows.map((w) => [w.weekday, w]));
    setRows(cfg.config.workingDays.map((d) => ({ weekday: d, on: !cur.data.restricted || m.has(d), start: m.get(d)?.start || g.first, end: m.get(d)?.end || g.last })));
  }, [cur.data, cfg.config.workingDays, g]);

  const windows = useMemo(() => (rows || []).filter((r) => r.on).map((r) => ({ weekday: r.weekday, start: r.start, end: r.end })), [rows]);
  const allFull = rows?.every((r) => r.on && r.start === g.first && r.end === g.last);
  const body = allFull ? [] : windows; // unrestricted = no rows stored
  const invalid = rows?.some((r) => r.on && r.end <= r.start) || (rows && !windows.length && !allFull);

  const [dq, setDq] = useState(body);
  useEffect(() => { const t = setTimeout(() => setDq(body), 350); return () => clearTimeout(t); }, [JSON.stringify(body)]); // eslint-disable-line
  const impact = useQuery({ queryKey: ['tt', 'impact', JSON.stringify(dq)], queryFn: () => api.post('/timetable/availability/preview', { windows: dq }), enabled: !!rows && !invalid, placeholderData: (p) => p });
  const dirty = rows && JSON.stringify(body) !== JSON.stringify(cur.data.windows.map((w) => ({ weekday: w.weekday, start: w.start, end: w.end })));

  const save = useMutation({
    mutationFn: () => api.put('/timetable/availability/me', { windows: body }),
    onSuccess: (r) => { toast.success('Availability saved', r.conflicts.length ? `${r.conflicts.length} existing lecture(s) now fall outside your window — the timetable manager will see them.` : 'No existing lectures are affected.'); qc.invalidateQueries({ queryKey: ['tt'] }); },
    onError: (e) => toast.error(e),
  });
  if (!rows) return <Skeleton className="h-64" />;
  const set = (i, patch) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_380px]">
      <Card>
        <CardHeader><div><CardTitle>When can you teach?</CardTitle><CardDescription>Set a window per day — e.g. 09:00–15:00 on Monday, 09:00–13:00 on Tuesday. The generator never schedules you outside it.</CardDescription></div>
          <Button onClick={() => save.mutate()} loading={save.isPending} disabled={!dirty || invalid}><Save className="h-4 w-4" />Save</Button></CardHeader>
        <CardContent className="space-y-2">
          <div className="mb-3 flex flex-wrap gap-2">
            {PRESETS.map(([label, fn]) => <Button key={label} size="sm" variant="outline" onClick={() => { const [s, e] = fn(g); setRows((r) => r.map((x) => ({ ...x, on: true, start: s, end: e }))); }}>{label}</Button>)}
            <Button size="sm" variant="ghost" onClick={() => setRows((r) => r.map((x) => ({ ...x, on: true, start: g.first, end: g.last })))}>Reset</Button>
          </div>
          {rows.map((r, i) => (
            <div key={r.weekday} className={cn('grid grid-cols-[110px_auto_1fr_1fr] items-center gap-3 rounded-lg border px-3 py-2', !r.on && 'bg-muted/40')}>
              <span className="text-sm font-medium">{WEEKDAYS[r.weekday]}</span>
              <Switch checked={r.on} onChange={(v) => set(i, { on: v })} label={`${WEEKDAYS[r.weekday]} available`} />
              {r.on ? <>
                <Input type="time" step={300} value={r.start} onChange={(e) => set(i, { start: e.target.value })} aria-label="From" />
                <Input type="time" step={300} value={r.end} onChange={(e) => set(i, { end: e.target.value })} aria-label="To" className={r.end <= r.start ? 'border-destructive' : ''} />
              </> : <span className="col-span-2 text-xs text-muted-foreground">Day off — no lectures</span>}
            </div>
          ))}
          <p className="pt-1 text-xs text-muted-foreground">Only whole periods that fit inside your window are used. Period times: {periods.map((p) => `P${p.period} ${p.start}`).join(' · ')}.</p>
        </CardContent>
      </Card>

      <Card className="self-start">
        <CardHeader><div><CardTitle className="flex items-center gap-2"><Sparkles className="h-4 w-4 text-accent" />Impact preview</CardTitle><CardDescription>What this change would do to today’s timetable</CardDescription></div></CardHeader>
        <CardContent className="space-y-3">
          {invalid ? <p className="text-sm text-destructive">Fix the highlighted times first.</p>
            : !impact.data ? <Skeleton className="h-20" />
            : impact.data.conflicts.length === 0 ? <p className="flex items-center gap-2 text-sm text-success"><Info className="h-4 w-4" />All your current lectures fit inside this window.</p>
            : (<>
              <p className="flex items-center gap-2 text-sm text-warning"><AlertTriangle className="h-4 w-4" />{impact.data.conflicts.length} lecture(s) would fall outside</p>
              <ul className="space-y-2">
                {impact.data.conflicts.map((c) => (
                  <li key={c.slotId} className="rounded-md border p-2 text-xs">
                    <p className="font-medium">{c.subjectName} · {c.divisionLabel}</p>
                    <p className="text-muted-foreground">{WEEKDAYS[c.weekday]} {c.start}–{c.end}</p>
                    <p className="mt-1">{c.alternatives.length ? <>Could move to: {c.alternatives.map((a) => `${WEEKDAYS[a.weekday].slice(0, 3)} ${a.start}`).join(', ')}</> : <span className="text-destructive">No free alternative — the manager must resolve it.</span>}</p>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground">Saving does not move anything by itself; the timetable manager is shown these clashes with one-click fixes.</p>
            </>)}
        </CardContent>
      </Card>
    </div>
  );
}

function Assistant() {
  const { site } = useSite();
  const q = useQuery({ queryKey: ['tt', 'sugg-me'], queryFn: () => api.get('/timetable/suggestions/me') });
  if (q.isLoading) return <Skeleton className="h-64" />;
  const data = Object.entries(q.data.loadByDay).map(([d, n]) => ({ day: WEEKDAYS[d].slice(0, 3), periods: n }));
  const ICON = { high: AlertTriangle, medium: Lightbulb, info: Info };
  const TONE = { high: 'text-destructive', medium: 'text-warning', info: 'text-primary' };
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
      <Card>
        <CardHeader><div><CardTitle className="flex items-center gap-2"><Sparkles className="h-4 w-4 text-accent" />Smart assistant</CardTitle><CardDescription>Rule-based analysis of your timetable — no data leaves this server</CardDescription></div></CardHeader>
        <CardContent className="space-y-2">
          {q.data.suggestions.length === 0 && <EmptyState title="Nothing to improve" hint="Your timetable looks well balanced." />}
          {q.data.suggestions.map((s) => { const I = ICON[s.severity]; return (
            <div key={s.id} className="flex gap-3 rounded-lg border p-3"><I className={cn('mt-0.5 h-4 w-4 shrink-0', TONE[s.severity])} /><p className="text-sm">{s.message}</p></div>); })}
        </CardContent>
      </Card>
      <Card className="self-start"><CardHeader><div><CardTitle>Your weekly load</CardTitle><CardDescription>{q.data.totalPeriods} periods per week</CardDescription></div></CardHeader>
        <CardContent className="h-48">
          <ResponsiveContainer width="100%" height="100%"><BarChart data={data} margin={{ left: -24 }}><CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgb(128 128 128 / .2)" /><XAxis dataKey="day" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} /><YAxis allowDecimals={false} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} /><Tooltip cursor={{ fill: 'rgb(128 128 128 / .08)' }} contentStyle={{ borderRadius: 8, fontSize: 12 }} /><Bar dataKey="periods" fill={site.theme.primary} radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer>
        </CardContent></Card>
    </div>
  );
}

export default function MyTimetable() {
  const [tab, setTab] = useState('grid');
  const me = useQuery({ queryKey: ['tt', 'me'], queryFn: () => api.get('/timetable/me') });
  const cfg = useQuery({ queryKey: ['tt', 'config'], queryFn: () => api.get('/timetable/config') });
  if (me.isLoading || cfg.isLoading) return <Skeleton className="h-96" />;
  const { slots, periods, config } = me.data;
  return (
    <>
      <PageHeader title="My timetable" description="Your lectures across all divisions, your availability and AI-style suggestions." />
      <Tabs className="mb-4" value={tab} onChange={setTab} items={[{ value: 'grid', label: 'Timetable', icon: CalendarClock, count: slots.length }, { value: 'avail', label: 'My availability', icon: SlidersHorizontal }, { value: 'assist', label: 'Suggestions', icon: Sparkles }]} />
      {tab === 'grid' && (slots.length === 0 ? <EmptyState icon={CalendarClock} title="No lectures scheduled yet" hint="Once a timetable is generated, your classes appear here." /> : (
        <TimetableGrid periods={periods} config={config} slots={slots}
          cell={(s) => (<><p className="truncate font-semibold leading-tight">{s.subjectName}</p><p className="truncate text-[11px] text-muted-foreground">{s.deptCode} S{s.semester}-{s.divisionName}</p>{s.roomName && <Badge className="mt-0.5">{s.roomName}</Badge>}</>)} />
      ))}
      {tab === 'avail' && <Availability cfg={cfg.data} />}
      {tab === 'assist' && <Assistant />}
    </>
  );
}
