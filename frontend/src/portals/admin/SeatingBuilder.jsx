import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Armchair, Shuffle, ShieldCheck, Users } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Select, Switch } from '@/components/ui/form';
import { PageHeader, EmptyState, Skeleton } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { cn, fmtDate } from '@/lib/utils';

function HallGrid({ hall, seats, selected, onPick }) {
  const map = useMemo(() => new Map(seats.filter((s) => s.hall_id === hall.id).map((s) => [`${s.row}-${s.col}`, s])), [seats, hall.id]);
  return (
    <div className="scroll-thin overflow-auto rounded-lg border bg-muted/30 p-4">
      <div className="mx-auto mb-3 w-2/3 rounded-md bg-foreground/80 py-1 text-center text-[10px] uppercase tracking-widest text-background">Front / Invigilator</div>
      <div className="mx-auto grid w-max gap-1.5" style={{ gridTemplateColumns: `1.25rem repeat(${hall.cols}, 2.75rem)` }}>
        <span />{Array.from({ length: hall.cols }, (_, c) => <span key={c} className="text-center text-[10px] text-muted-foreground">{c + 1}</span>)}
        {Array.from({ length: hall.rows }, (_, r) => (
          <div key={r} className="contents">
            <span className="self-center text-[10px] text-muted-foreground">{String.fromCharCode(65 + (r % 26))}</span>
            {Array.from({ length: hall.cols }, (_, c) => {
              const s = map.get(`${r + 1}-${c + 1}`);
              const isSel = selected && selected.hallId === hall.id && selected.row === r + 1 && selected.col === c + 1;
              return (
                <button key={c} onClick={() => onPick({ hallId: hall.id, row: r + 1, col: c + 1 }, s)} title={s ? `${s.full_name} · ${s.enrollment_no}` : `Empty · ${String.fromCharCode(65 + (r % 26))}${c + 1}`}
                  className={cn('grid h-10 w-11 place-items-center rounded-md border text-[10px] font-medium transition', s ? 'bg-primary/15 text-primary hover:bg-primary/25' : 'border-dashed bg-card text-muted-foreground/40 hover:bg-card hover:text-muted-foreground', isSel && 'ring-2 ring-accent ring-offset-1')}>
                  {s ? s.enrollment_no.slice(-4) : <Armchair className="h-3.5 w-3.5" />}
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

export default function SeatingBuilder() {
  const qc = useQueryClient(); const toast = useToast();
  const exams = useQuery({ queryKey: ['admin', 'exams'], queryFn: () => api.get('/admin/exams') });
  const profs = useQuery({ queryKey: ['admin', 'professors'], queryFn: () => api.get('/admin/professors') });
  const [examId, setExamId] = useState('');
  const [hallTab, setHallTab] = useState(null);
  const [sel, setSel] = useState(null);
  const [auto, setAuto] = useState(false);
  const [pickHalls, setPickHalls] = useState([]);
  const [spread, setSpread] = useState(true);

  const upcoming = (exams.data || []).filter((e) => e.kind === 'endsem' || new Date(e.exam_date) >= new Date(Date.now() - 864e5));
  useEffect(() => { if (!examId && upcoming[0]) setExamId(String(upcoming[0].id)); }, [upcoming, examId]);

  const seating = useQuery({ queryKey: ['admin', 'seating', examId], queryFn: () => api.get(`/admin/exams/${examId}/seating`), enabled: !!examId });
  const d = seating.data;
  const setData = (x) => qc.setQueryData(['admin', 'seating', examId], x);
  const usedHalls = useMemo(() => (d ? d.halls.filter((h) => d.seats.some((s) => s.hall_id === h.id)) : []), [d]);
  useEffect(() => { if (d && (!hallTab || !d.halls.some((h) => String(h.id) === hallTab))) setHallTab(String((usedHalls[0] || d.halls[0])?.id ?? '')); }, [d, usedHalls, hallTab]);
  useEffect(() => { setSel(null); }, [examId]);

  const run = useMutation({
    mutationFn: () => api.post(`/admin/exams/${examId}/seating/auto`, { hallIds: pickHalls.map(Number), spread }),
    onSuccess: (r) => { setData(r); setAuto(false); qc.invalidateQueries({ queryKey: ['admin', 'exams'] }); r.unplaced ? toast.error(`${r.unplaced} student(s) could not be seated`, 'Add another hall or turn off spacing.') : toast.success(`${r.placed} students seated`); },
    onError: toast.error,
  });
  const move = useMutation({ mutationFn: ({ from, to }) => api.post(`/admin/exams/${examId}/seating/move`, { from, to }), onSuccess: setData, onError: toast.error });
  const duties = useMutation({ mutationFn: (list) => api.put(`/admin/exams/${examId}/duties`, { duties: list }), onSuccess: (r) => { setData(r); toast.success('Invigilation updated'); }, onError: toast.error });

  const onPick = (pos, seat) => {
    if (!sel) { if (seat) setSel(pos); return; }
    if (sel.hallId === pos.hallId && sel.row === pos.row && sel.col === pos.col) return setSel(null);
    move.mutate({ from: sel, to: pos }); setSel(null);
  };

  const hall = d?.halls.find((h) => String(h.id) === hallTab);
  const exam = d?.exam;
  const placed = d?.seats.length || 0;
  const dutyFor = (hallId) => d.duties.filter((x) => x.hall_id === hallId);
  const addDuty = (hallId, profId) => profId && duties.mutate([...d.duties.map((x) => ({ hallId: x.hall_id, professorId: x.professor_id })), { hallId, professorId: profId }]);
  const rmDuty = (hallId, profId) => duties.mutate(d.duties.filter((x) => !(x.hall_id === hallId && x.professor_id === profId)).map((x) => ({ hallId: x.hall_id, professorId: x.professor_id })));

  return (
    <>
      <PageHeader title="Interactive seating builder" description="Auto-allocate with anti-copying gaps, then click one seat and another to move or swap students."
        actions={<>
          <Select value={examId} onChange={(e) => setExamId(e.target.value)} className="w-72" aria-label="Exam">
            <option value="">Select exam…</option>{(exams.data || []).map((e) => <option key={e.id} value={e.id}>{e.dept_code} S{e.semester} · {e.subject_code} · {e.name} · {fmtDate(e.exam_date)}</option>)}
          </Select>
          <Button disabled={!examId} onClick={() => { setPickHalls(usedHalls.map((h) => String(h.id))); setAuto(true); }}><Shuffle className="h-4 w-4" />Auto-allocate</Button>
        </>} />
      {!examId ? <EmptyState icon={Armchair} title="Choose an exam to begin" />
        : seating.isLoading || !d ? <Skeleton className="h-96" />
        : (
          <div className="grid gap-4 xl:grid-cols-[1fr_320px]">
            <Card>
              <CardHeader>
                <div><CardTitle>{exam.subject_name} — {exam.name}</CardTitle><CardDescription>{exam.dept_code} · Semester {exam.semester} · {fmtDate(exam.exam_date)}</CardDescription></div>
                <div className="flex items-center gap-2"><Badge tone={placed === d.cohortSize ? 'success' : 'warning'}><Users className="h-3 w-3" />{placed}/{d.cohortSize} seated</Badge></div>
              </CardHeader>
              <CardContent className="space-y-3">
                <Tabs value={hallTab || ''} onChange={(v) => { setHallTab(v); setSel(null); }} items={d.halls.map((h) => ({ value: String(h.id), label: h.name, count: d.seats.filter((s) => s.hall_id === h.id).length || undefined }))} />
                {hall && <HallGrid hall={hall} seats={d.seats} selected={sel} onPick={onPick} />}
                <p className="text-xs text-muted-foreground">{sel ? 'Now click the destination seat (empty = move, occupied = swap). Click the same seat to cancel.' : 'Click an occupied seat to pick it up. Numbers show the last 4 digits of the enrollment number.'}</p>
              </CardContent>
            </Card>
            <Card className="self-start">
              <CardHeader><div><CardTitle className="flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-primary" />Invigilation duty</CardTitle><CardDescription>Professors see their hall map on their portal</CardDescription></div></CardHeader>
              <CardContent className="space-y-4">
                {(usedHalls.length ? usedHalls : d.halls.slice(0, 1)).map((h) => (
                  <div key={h.id} className="space-y-2">
                    <p className="text-xs font-semibold">{h.name}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {dutyFor(h.id).length === 0 && <span className="text-xs text-muted-foreground">No invigilator yet</span>}
                      {dutyFor(h.id).map((x) => <button key={x.professor_id} onClick={() => rmDuty(h.id, x.professor_id)} className="rounded-full bg-primary/10 px-2.5 py-0.5 text-xs text-primary hover:bg-destructive/10 hover:text-destructive" title="Remove">{x.full_name} ✕</button>)}
                    </div>
                    <Select value="" onChange={(e) => addDuty(h.id, e.target.value)} className="h-8 text-xs" aria-label={`Add invigilator for ${h.name}`}><option value="">Add invigilator…</option>{(profs.data || []).filter((p) => !dutyFor(h.id).some((x) => x.professor_id === p.id)).map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}</Select>
                  </div>
                ))}
              </CardContent>
            </Card>
          </div>
        )}

      <Dialog open={auto} onClose={() => setAuto(false)} title="Auto-allocate seats" description="Replaces the current plan for this exam. Departments are interleaved so neighbours differ."
        footer={<><Button variant="outline" onClick={() => setAuto(false)}>Cancel</Button><Button loading={run.isPending} disabled={!pickHalls.length} onClick={() => run.mutate()}>Allocate {d?.cohortSize} students</Button></>}>
        <div className="space-y-3">
          <div className="flex items-center justify-between rounded-lg border p-3"><div><p className="text-sm font-medium">Leave every second column empty</p><p className="text-xs text-muted-foreground">Falls back to full seating if halls are too small</p></div><Switch checked={spread} onChange={setSpread} label="Spread seating" /></div>
          <p className="text-xs font-medium text-muted-foreground">Halls to use (in order)</p>
          {d?.halls.map((h) => { const on = pickHalls.includes(String(h.id)); return (
            <label key={h.id} className="flex cursor-pointer items-center justify-between rounded-lg border px-3 py-2 hover:bg-muted/50">
              <span className="flex items-center gap-2 text-sm"><input type="checkbox" checked={on} onChange={() => setPickHalls((p) => (on ? p.filter((x) => x !== String(h.id)) : [...p, String(h.id)]))} />{h.name}</span>
              <span className="text-xs text-muted-foreground">{h.rows}×{h.cols} · {spread ? h.rows * Math.ceil(h.cols / 2) : h.rows * h.cols} seats</span>
            </label>); })}
        </div>
      </Dialog>
    </>
  );
}
