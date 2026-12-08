import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCheck, Save, Search } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input, Select, Field } from '@/components/ui/form';
import { PageHeader, EmptyState, Skeleton, Progress } from '@/components/ui/misc';
import { Badge } from '@/components/ui/badge';
import { cn, initials, newIdempotencyKey, todayISO } from '@/lib/utils';
import { StudentInfoDialog } from '@/components/StudentInfoDialog';

const STATES = [['P', 'Present', 'bg-success text-white'], ['A', 'Absent', 'bg-destructive text-white'], ['L', 'Leave', 'bg-warning text-white']];

export default function Attendance() {
  const toast = useToast(); const qc = useQueryClient();
  const subjects = useQuery({ queryKey: ['prof', 'subjects'], queryFn: () => api.get('/professor/subjects') });
  const [entryKey, setEntryKey] = useState(''); // `${subjectId}:${divisionId || 0}`
  const [date, setDate] = useState(todayISO());
  const [slot, setSlot] = useState(1);
  const [marks, setMarks] = useState({});
  const [filter, setFilter] = useState('');
  const [info, setInfo] = useState(null);
  const keyRef = useRef(newIdempotencyKey());

  const entry = useMemo(() => (subjects.data || []).find((x) => `${x.id}:${x.divisionId || 0}` === entryKey), [subjects.data, entryKey]);
  const subjectId = entry ? String(entry.id) : ''; const divisionId = entry?.divisionId || undefined;
  useEffect(() => { if (!entryKey && subjects.data?.[0]) setEntryKey(`${subjects.data[0].id}:${subjects.data[0].divisionId || 0}`); }, [subjects.data, entryKey]);
  const roster = useQuery({ queryKey: ['prof', 'roster', subjectId, divisionId], queryFn: () => api.get(`/professor/subjects/${subjectId}/students`, { divisionId }), enabled: !!subjectId });
  const existing = useQuery({ queryKey: ['prof', 'att', subjectId, divisionId, date, slot], queryFn: () => api.get(`/professor/subjects/${subjectId}/attendance`, { date, slot, divisionId }), enabled: !!subjectId });

  // Start everyone Present (the common case) and overlay anything already submitted
  useEffect(() => {
    if (!roster.data || !existing.data) return;
    const base = Object.fromEntries(roster.data.map((s) => [s.id, 'P']));
    for (const r of existing.data.records) base[r.student_id] = r.status.trim();
    setMarks(base); keyRef.current = newIdempotencyKey();
  }, [roster.data, existing.data]);

  const students = roster.data || [];
  const counts = useMemo(() => Object.values(marks).reduce((a, s) => ({ ...a, [s]: (a[s] || 0) + 1 }), {}), [marks]);
  const shown = students.filter((s) => !filter || s.full_name.toLowerCase().includes(filter.toLowerCase()) || s.enrollment_no.toLowerCase().includes(filter.toLowerCase()));
  const set = (id, st) => { setMarks((m) => ({ ...m, [id]: st })); };

  const submit = useMutation({
    mutationFn: () => api.post('/professor/attendance', { subjectId: +subjectId, ...(divisionId && { divisionId }), date, slot: +slot, records: students.map((s) => ({ studentId: s.id, status: marks[s.id] || 'P' })) }, { headers: { 'Idempotency-Key': keyRef.current } }),
    onSuccess: (r) => { toast.success('Attendance saved', `${r.present} of ${r.total} present`); keyRef.current = newIdempotencyKey(); qc.invalidateQueries({ queryKey: ['prof', 'att'] }); },
    onError: (e) => { toast.error(e); if (e.status !== 409) keyRef.current = newIdempotencyKey(); },
  });

  const onKey = (e, id) => {
    const k = e.key.toUpperCase();
    if (['P', 'A', 'L'].includes(k)) { set(id, k); e.preventDefault(); const next = e.currentTarget.nextElementSibling; next?.focus(); }
    if (e.key === 'ArrowDown') { e.currentTarget.nextElementSibling?.focus(); e.preventDefault(); }
    if (e.key === 'ArrowUp') { e.currentTarget.previousElementSibling?.focus(); e.preventDefault(); }
  };

  const pctPresent = students.length ? Math.round(((counts.P || 0) / students.length) * 100) : 0;
  return (
    <>
      <PageHeader title="Bulk attendance" description="Everyone starts as present — mark the exceptions. Tip: focus a row and press P, A or L; ↑ ↓ to move." />
      <Card className="mb-4"><CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_auto]">
        <Field label="Subject"><Select value={entryKey} onChange={(e) => setEntryKey(e.target.value)}>{(subjects.data || []).map((s) => <option key={`${s.id}:${s.divisionId || 0}`} value={`${s.id}:${s.divisionId || 0}`}>{s.code} · {s.name} — {s.dept_code} S{s.semester}{s.divisionName ? ` · Division ${s.divisionName}` : ''}</option>)}</Select></Field>
        <Field label="Date"><Input type="date" value={date} max={todayISO()} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Period / slot"><Select value={slot} onChange={(e) => setSlot(e.target.value)}>{Array.from({ length: 8 }, (_, i) => <option key={i} value={i + 1}>Period {i + 1}</option>)}</Select></Field>
        <div className="flex items-end"><Button className="w-full" loading={submit.isPending} disabled={!students.length || !date} onClick={() => submit.mutate()}><Save className="h-4 w-4" />{existing.data?.submitted ? 'Update' : 'Submit'}</Button></div>
      </CardContent></Card>

      {existing.data?.submitted && <p className="mb-3 rounded-md bg-primary/10 px-3 py-2 text-xs text-primary">Attendance for this period was already submitted — edits will update it.</p>}
      {roster.isLoading || existing.isLoading ? <Skeleton className="h-96" /> : !students.length ? <EmptyState title="No students in this class" /> : (
        <Card>
          <div className="flex flex-wrap items-center gap-3 border-b p-3">
            <div className="relative"><Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" /><Input className="w-56 pl-8" placeholder="Find student…" value={filter} onChange={(e) => setFilter(e.target.value)} /></div>
            <Button size="sm" variant="outline" onClick={() => setMarks(Object.fromEntries(students.map((s) => [s.id, 'P'])))}><CheckCheck className="h-3.5 w-3.5" />All present</Button>
            <div className="ml-auto flex items-center gap-2 text-xs">
              {STATES.map(([k, l]) => <Badge key={k} tone={{ P: 'success', A: 'danger', L: 'warning' }[k]}>{l} {counts[k] || 0}</Badge>)}
              <div className="hidden w-24 sm:block"><Progress value={pctPresent} tone="success" /></div>
            </div>
          </div>
          <ul className="divide-y" role="listbox" aria-label="Students">
            {shown.map((s) => (
              <li key={s.id} tabIndex={0} onKeyDown={(e) => onKey(e, s.id)} className={cn('flex items-center gap-3 px-3 py-2 outline-none focus-visible:bg-primary/5', marks[s.id] === 'A' && 'bg-destructive/5')}>
                <div className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-muted text-xs font-semibold">{initials(s.full_name)}</div>
                <div className="min-w-0 flex-1"><button type="button" tabIndex={-1} onClick={() => setInfo(s.id)} className="truncate text-left text-sm font-medium hover:text-primary hover:underline" title="Attendance & details">{s.full_name}</button><p className="font-mono text-[11px] text-muted-foreground">{s.enrollment_no}</p></div>
                <div className="flex gap-1" role="group" aria-label={`Status for ${s.full_name}`}>
                  {STATES.map(([k, l, on]) => (
                    <button key={k} tabIndex={-1} onClick={() => set(s.id, k)} aria-pressed={marks[s.id] === k} title={l}
                      className={cn('h-8 w-9 rounded-md border text-xs font-semibold transition-colors', marks[s.id] === k ? on + ' border-transparent' : 'bg-card text-muted-foreground hover:bg-muted')}>{k}</button>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {info && <StudentInfoDialog studentId={info} onClose={() => setInfo(null)} />}
    </>
  );
}
