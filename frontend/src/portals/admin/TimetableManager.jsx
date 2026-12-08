import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, Info, Lightbulb, Lock, LockOpen, Plus, Shuffle, Sparkles, Trash2, Users, Wand2, X } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Field, Select } from '@/components/ui/form';
import { Badge } from '@/components/ui/badge';
import { EmptyState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { TimetableGrid } from '@/components/TimetableGrid';
import { TeachingAssignments } from './TeachingAssignments';
import { cn, WEEKDAYS } from '@/lib/utils';

const ICON = { high: AlertTriangle, medium: Lightbulb, info: Info };
const TONE = { high: 'text-destructive', medium: 'text-warning', info: 'text-primary' };

/** Used by the admin and by professors the admin has given permission. The server enforces the scope. */
export default function TimetableManager() {
  const toast = useToast(); const qc = useQueryClient();
  const classes = useQuery({ queryKey: ['tt', 'classes'], queryFn: () => api.get('/timetable/classes'), retry: false });
  const [clsKey, setClsKey] = useState('');
  const [tab, setTab] = useState('schedule');
  const [divId, setDivId] = useState(null);
  const [preview, setPreview] = useState(null);
  const [sel, setSel] = useState(null);
  const [adding, setAdding] = useState(null);
  const [addForm, setAddForm] = useState({ subjectId: '', roomId: '' });

  const cls = classes.data?.find((c) => `${c.deptId}-${c.semester}` === clsKey);
  useEffect(() => { if (!clsKey && classes.data?.[0]) setClsKey(`${classes.data[0].deptId}-${classes.data[0].semester}`); }, [classes.data, clsKey]);
  useEffect(() => { setPreview(null); setSel(null); setDivId(cls?.divisions[0]?.id ?? null); }, [clsKey]); // eslint-disable-line

  const saved = useQuery({ queryKey: ['tt', 'slots', divId], queryFn: () => api.get('/timetable/slots', { divisionId: divId }), enabled: !!divId });
  const subjects = useQuery({ queryKey: ['tt', 'subjects', clsKey], queryFn: () => api.get('/timetable/subjects', { deptId: cls.deptId, semester: cls.semester }), enabled: !!cls });
  const rooms = useQuery({ queryKey: ['tt', 'rooms'], queryFn: () => api.get('/timetable/rooms') });
  const sugg = useQuery({ queryKey: ['tt', 'sugg', clsKey, saved.dataUpdatedAt], queryFn: () => api.get('/timetable/suggestions', { deptId: cls.deptId, semester: cls.semester }), enabled: !!cls && !preview });
  const alts = useQuery({ queryKey: ['tt', 'alts', sel?.id], queryFn: () => api.get(`/timetable/slots/${sel.id}/alternatives`), enabled: !!sel?.id });

  const refresh = () => { qc.invalidateQueries({ queryKey: ['tt'] }); };
  const err = (e) => toast.error(e.message, e.code === 'VALIDATION' ? e.details?.map((d) => d.message).join(' · ') : undefined);

  /** Soft conflicts (professor outside their window) can be overridden after confirmation. */
  const withForce = async (fn) => {
    try { return await fn(false); } catch (e) {
      if (e.code === 'PROFESSOR_UNAVAILABLE' && confirm(`${e.message}. Place it anyway?`)) return fn(true);
      throw e;
    }
  };

  const gen = useMutation({
    mutationFn: ({ commit, seed }) => api.post('/timetable/generate', { deptId: cls.deptId, semester: cls.semester, commit, ...(seed && { seed }) }),
    onSuccess: (r) => {
      if (r.committed) { setPreview(null); toast.success(`Timetable saved — ${r.placed} lectures placed${r.kept ? `, ${r.kept} locked kept` : ''}`); refresh(); }
      else setPreview(r);
    },
    onError: err,
  });
  const place = useMutation({ mutationFn: (b) => withForce((force) => api.put('/timetable/slots', { ...b, ...(force && { force: true }) })), onSuccess: () => { setAdding(null); refresh(); }, onError: err });
  const move = useMutation({ mutationFn: ({ id, weekday, period, roomId }) => withForce((force) => api.post(`/timetable/slots/${id}/move`, { weekday, period, ...(roomId !== undefined && { roomId }), ...(force && { force: true }) })), onSuccess: () => { setSel(null); refresh(); }, onError: err });
  const lock = useMutation({ mutationFn: ({ id, locked }) => api.post(`/timetable/slots/${id}/lock`, { locked }), onSuccess: (_r, v) => { setSel((s) => s && { ...s, locked: v.locked }); refresh(); }, onError: err });
  const del = useMutation({ mutationFn: (id) => api.del(`/timetable/slots/${id}`), onSuccess: () => { setSel(null); refresh(); }, onError: err });

  const slots = useMemo(() => (preview ? preview.slots.filter((s) => s.divisionId === divId).map((s) => ({ ...s, preview: true })) : saved.data?.slots || []), [preview, saved.data, divId]);
  const grid = saved.data;

  const onCell = (weekday, period, slot) => {
    if (preview) return;
    if (!sel) { if (slot) setSel(slot); else setAdding({ weekday, period }); return; }
    if (slot && slot.id === sel.id) return setSel(null);
    if (slot) return setSel(slot);
    move.mutate({ id: sel.id, weekday, period });
  };

  if (classes.isLoading) return <Skeleton className="h-96" />;
  if (classes.error) return <EmptyState icon={AlertTriangle} title="You can’t manage timetables" hint="Ask the administrator to give you timetable permission." />;
  if (!classes.data.length) return <EmptyState title="No classes found" hint="Create departments and subjects first." />;
  const divisions = cls?.divisions || [];
  const needed = subjects.data?.reduce((a, s) => a + (s.teachers?.some((t) => t.divisionId === divId) ? s.weekly : 0), 0) || 0;

  return (
    <>
      <PageHeader title="Timetable manager" description="Generate a conflict-free timetable per division, then fine-tune it. Every division gets its own."
        actions={<>
          <Select value={clsKey} onChange={(e) => setClsKey(e.target.value)} className="w-56" aria-label="Class">{classes.data.map((c) => <option key={`${c.deptId}-${c.semester}`} value={`${c.deptId}-${c.semester}`}>{c.deptCode} · Semester {c.semester}</option>)}</Select>
          <Button variant="outline" onClick={() => gen.mutate({ commit: false })} loading={gen.isPending && !gen.variables?.commit} disabled={!divisions.length}><Wand2 className="h-4 w-4" />Generate preview</Button>
        </>} />

      <Tabs className="mb-4" value={tab} onChange={setTab} items={[{ value: 'schedule', label: 'Timetable', icon: Wand2 }, { value: 'teachers', label: 'Who teaches what', icon: Users }]} />
      {tab === 'teachers' ? <TeachingAssignments cls={cls} /> : !divisions.length ? <EmptyState title="No divisions in this class yet" hint="The administrator creates divisions (A, B…) and assigns students in Timetable setup." /> : (<>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <Tabs value={String(divId)} onChange={(v) => { setDivId(Number(v)); setSel(null); }} items={divisions.map((d) => ({ value: String(d.id), label: `Division ${d.name}`, count: d.students }))} />
          <p className="text-xs text-muted-foreground">{subjects.data?.length || 0} subjects · {needed} lectures/week per division</p>
        </div>

        {preview && (
          <Card className="mb-4 border-accent/60 bg-accent/10"><CardContent className="flex flex-wrap items-center justify-between gap-3">
            <div><p className="flex items-center gap-2 font-medium"><Shuffle className="h-4 w-4" />Preview — not saved yet</p>
              <p className="text-xs text-muted-foreground">{preview.placed} lectures placed for all divisions{preview.unplaced.length ? ` · ${preview.unplaced.reduce((a, u) => a + u.missing, 0)} could not be placed` : ' · everything fits'} · locked slots are kept</p></div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setPreview(null)}><X className="h-4 w-4" />Discard</Button>
              <Button variant="outline" onClick={() => gen.mutate({ commit: false })} loading={gen.isPending && !gen.variables?.commit}>Try another layout</Button>
              <Button onClick={() => gen.mutate({ commit: true, seed: preview.seed })} loading={gen.isPending && gen.variables?.commit}><Check className="h-4 w-4" />Apply & publish</Button>
            </div>
            {preview.unplaced.length > 0 && <ul className="w-full space-y-1 text-xs text-destructive">{preview.unplaced.map((u, i) => <li key={i}>• {cls.divisions.find((d) => d.id === u.divisionId)?.name ? `Division ${cls.divisions.find((d) => d.id === u.divisionId).name}` : ''}: {subjects.data?.find((s) => s.id === u.subjectId)?.name} — {u.missing} lecture(s) missing. {u.reason}</li>)}</ul>}
          </CardContent></Card>
        )}

        <div className="grid gap-4 xl:grid-cols-[1fr_340px]">
          <div className="space-y-2">
            {!grid ? <Skeleton className="h-96" /> : (
              <TimetableGrid periods={grid.periods} config={grid.config} slots={slots} onCellClick={onCell} selected={sel}
                empty={(d, p) => (sel && !preview ? <span className="flex h-full items-center justify-center text-[10px] text-muted-foreground">move here</span> : !preview ? <Plus className="m-auto mt-5 h-3.5 w-3.5 text-muted-foreground/30" /> : null)}
                cell={(s) => (<><div className="flex items-start justify-between gap-1"><p className="truncate font-semibold leading-tight">{s.subjectName}</p>{s.locked && <Lock className="h-3 w-3 shrink-0 text-muted-foreground" />}</div><p className="truncate text-[11px] text-muted-foreground">{s.professorName}</p>{s.roomName && <p className="text-[11px] text-muted-foreground">{s.roomName}</p>}</>)} />
            )}
            <p className="text-xs text-muted-foreground">{preview ? 'Dashed cells are a preview.' : sel ? 'Click an empty cell to move the selected lecture there, or another lecture to select it.' : 'Click a lecture to select / move / lock it, or an empty cell to add one.'}</p>
          </div>

          <div className="space-y-4">
            {sel && !preview ? (
              <Card><CardHeader><div><CardTitle>{sel.subjectName}</CardTitle><CardDescription>{sel.professorName} · {WEEKDAYS[sel.weekday]} P{sel.period}</CardDescription></div><button onClick={() => setSel(null)} aria-label="Close" className="rounded p-1 hover:bg-muted"><X className="h-4 w-4" /></button></CardHeader>
                <CardContent className="space-y-3">
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" onClick={() => lock.mutate({ id: sel.id, locked: !sel.locked })}>{sel.locked ? <><LockOpen className="h-3.5 w-3.5" />Unlock</> : <><Lock className="h-3.5 w-3.5" />Lock</>}</Button>
                    <Button size="sm" variant="outline" onClick={() => confirm('Remove this lecture from the timetable?') && del.mutate(sel.id)}><Trash2 className="h-3.5 w-3.5 text-destructive" />Remove</Button>
                  </div>
                  <p className="flex items-center gap-1.5 text-xs font-medium"><Sparkles className="h-3.5 w-3.5 text-accent" />Best alternative slots</p>
                  {alts.isLoading ? <Skeleton className="h-16" /> : !alts.data?.length ? <p className="text-xs text-muted-foreground">No free slot works for the division, professor and a room.</p> : (
                    <ul className="space-y-1.5">{alts.data.map((a) => (
                      <li key={`${a.weekday}-${a.period}`} className="flex items-center justify-between gap-2 rounded-md border p-2 text-xs">
                        <div><p className="font-medium">{WEEKDAYS[a.weekday]} {a.start}–{a.end}</p><p className="text-muted-foreground">{a.reasons.join(' · ') || 'valid slot'}</p></div>
                        <Button size="sm" variant="soft" onClick={() => move.mutate({ id: sel.id, weekday: a.weekday, period: a.period, roomId: a.roomId })}>Move</Button>
                      </li>))}</ul>)}
                </CardContent></Card>
            ) : null}

            <Card>
              <CardHeader><div><CardTitle className="flex items-center gap-2"><Sparkles className="h-4 w-4 text-accent" />Smart assistant</CardTitle><CardDescription>Rule-based review of this class</CardDescription></div></CardHeader>
              <CardContent className="space-y-2">
                {preview ? <p className="text-xs text-muted-foreground">Apply the preview to get suggestions.</p> : sugg.isLoading ? <Skeleton className="h-24" /> : sugg.data?.suggestions.length === 0 ? <p className="flex items-center gap-2 text-sm text-success"><Check className="h-4 w-4" />Looks good — no issues found.</p> : (
                  <ul className="max-h-[420px] space-y-2 overflow-y-auto scroll-thin">
                    {sugg.data?.suggestions.slice(0, 40).map((s) => { const I = ICON[s.severity]; return (
                      <li key={s.id} className="rounded-lg border p-2.5 text-xs">
                        <div className="flex gap-2"><I className={cn('mt-0.5 h-3.5 w-3.5 shrink-0', TONE[s.severity])} /><p>{s.message}</p></div>
                        {s.fix && <Button size="sm" variant="soft" className="mt-2" onClick={() => move.mutate({ id: s.fix.slotId, weekday: s.fix.weekday, period: s.fix.period, roomId: s.fix.roomId })}>{s.fix.label}</Button>}
                      </li>); })}
                  </ul>)}
              </CardContent>
            </Card>
          </div>
        </div>
      </>)}

      <Dialog open={!!adding} onClose={() => setAdding(null)} title="Add a lecture" description={adding && `${WEEKDAYS[adding.weekday]} · period ${adding.period}`}
        footer={<><Button variant="outline" onClick={() => setAdding(null)}>Cancel</Button><Button disabled={!addForm.subjectId} loading={place.isPending} onClick={() => place.mutate({ divisionId: divId, weekday: adding.weekday, period: adding.period, subjectId: +addForm.subjectId, roomId: addForm.roomId ? +addForm.roomId : null })}>Add</Button></>}>
        <div className="space-y-4">
          <Field label="Subject"><Select value={addForm.subjectId} onChange={(e) => setAddForm({ ...addForm, subjectId: e.target.value })}><option value="">Select…</option>{(subjects.data || []).map((s) => { const have = slots.filter((x) => x.subjectId === s.id).length; const t = s.teachers?.find((x) => x.divisionId === divId); return <option key={s.id} value={s.id} disabled={!t}>{s.code} · {s.name} — {t?.professorName || 'no professor for this division'} ({have}/{s.weekly})</option>; })}</Select></Field>
          <Field label="Room (optional)"><Select value={addForm.roomId} onChange={(e) => setAddForm({ ...addForm, roomId: e.target.value })}><option value="">No room</option>{(rooms.data || []).map((r) => <option key={r.id} value={r.id}>{r.name} · {r.capacity} seats</option>)}</Select></Field>
          <p className="text-xs text-muted-foreground">The server rejects clashes (professor, division, room) and warns if the professor is outside their availability.</p>
        </div>
      </Dialog>
    </>
  );
}
