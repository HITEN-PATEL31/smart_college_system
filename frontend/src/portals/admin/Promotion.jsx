import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownCircle, GraduationCap, Save } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Badge } from '@/components/ui/badge';
import { EmptyState, PageHeader, Skeleton } from '@/components/ui/misc';
import { fmtDateTime } from '@/lib/utils';

const PAGE = 25;

function DemoteDialog({ student, onClose }) {
  const toast = useToast(); const qc = useQueryClient(); const [reason, setReason] = useState('');
  const go = useMutation({ mutationFn: () => api.post('/admin/promotion/demote', { studentId: student.id, reason }), onSuccess: (r) => { toast.success(`${student.name} is now in semester ${r.semester}`); qc.invalidateQueries({ queryKey: ['promo'] }); onClose(); }, onError: (e) => toast.error(e.message) });
  return (
    <Dialog open onClose={onClose} title={`Demote ${student.name}?`} description="Moves the student one semester back (a graduate returns to the final semester). Their division name stays and their marks are kept."
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={go.isPending} disabled={reason.trim().length < 3} onClick={() => go.mutate()}>Demote</Button></>}>
      <Field label="Reason"><Input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} autoFocus placeholder="e.g. Result was corrected after rechecking" /></Field>
    </Dialog>
  );
}

function ClassList({ deptId, semester, onDemote }) {
  const toast = useToast(); const qc = useQueryClient();
  const q = useQuery({ queryKey: ['promo', 'preview', deptId, semester], queryFn: () => api.get('/admin/promotion/preview', { deptId, semester }) });
  const [changed, setChanged] = useState({}); const [reason, setReason] = useState(''); const [filter, setFilter] = useState(''); const [page, setPage] = useState(0); const [confirm, setConfirm] = useState(false);
  const students = q.data?.students ?? [];
  const decisionOf = (s) => changed[s.id] ?? s.suggested;
  const picked = students.filter((s) => decisionOf(s) !== 'wait' && !(s.detained && changed[s.id] === undefined)); // already-detained students are left alone unless the admin picks an action
  const overrides = picked.filter((s) => decisionOf(s) !== s.suggested);
  const count = (a) => picked.filter((s) => decisionOf(s) === a).length;
  const apply = useMutation({
    mutationFn: () => api.post('/admin/promotion/apply', { deptId, semester, decisions: picked.map((s) => ({ studentId: s.id, action: decisionOf(s), ...(decisionOf(s) !== s.suggested && { reason: reason.trim() }) })) }),
    onSuccess: (r) => { toast.success(`${r.promoted} promoted, ${r.graduated} graduated, ${r.detained} detained`); setChanged({}); setReason(''); setConfirm(false); qc.invalidateQueries({ queryKey: ['promo'] }); qc.invalidateQueries({ queryKey: ['tt'] }); },
    onError: (e) => { setConfirm(false); toast.error(e.message); },
  });
  if (q.isLoading) return <Skeleton className="h-64" />;
  if (!students.length) return <EmptyState icon={GraduationCap} title="No students in this class" />;
  const shown = students.filter((s) => !filter || `${s.name} ${s.enrollmentNo}`.toLowerCase().includes(filter.toLowerCase()));
  const pages = Math.max(1, Math.ceil(shown.length / PAGE)); const at = Math.min(page, pages - 1);
  const waiting = students.filter((s) => s.missing.length).length;
  return (
    <Card>
      <CardContent className="space-y-3">
        {waiting > 0 && <p className="rounded-md bg-warning/10 px-3 py-2 text-sm text-warning">{waiting} of {students.length} students do not have all final results published yet. They are left as they are.</p>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Input className="max-w-xs" placeholder="Find student…" value={filter} onChange={(e) => { setFilter(e.target.value); setPage(0); }} />
          <Button disabled={!picked.length} onClick={() => setConfirm(true)}><GraduationCap className="h-4 w-4" />Promote class ({count('promote')} up · {count('detain')} detain)</Button>
        </div>
        <div className="scroll-thin overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-xs uppercase text-muted-foreground"><tr><th className="px-3 py-2">Student</th><th className="px-3 py-2">Div</th><th className="px-3 py-2">SPI</th><th className="px-3 py-2">Failed subjects</th><th className="px-3 py-2">Warnings</th><th className="px-3 py-2">Decision</th><th /></tr></thead>
            <tbody className="divide-y">
              {shown.slice(at * PAGE, at * PAGE + PAGE).map((s) => (
                <tr key={s.id}>
                  <td className="px-3 py-2"><p className="font-medium">{s.name}</p><p className="font-mono text-[11px] text-muted-foreground">{s.enrollmentNo}</p></td>
                  <td className="px-3 py-2">{s.division || '—'}</td>
                  <td className="tabular px-3 py-2">{s.spi == null ? '—' : s.spi.toFixed(2)}</td>
                  <td className="px-3 py-2">{s.failed.length ? <span className="text-destructive" title={s.failed.join(', ')}>{s.failed.length} · {s.failed.slice(0, 3).join(', ')}{s.failed.length > 3 ? '…' : ''}</span> : s.missing.length ? <span className="text-xs text-muted-foreground">results awaited ({s.missing.length})</span> : 'none'}</td>
                  <td className="px-3 py-2"><div className="flex flex-wrap gap-1">{s.detained && <Badge tone="warning">detained</Badge>}{s.attendancePct != null && s.attendancePct < 75 && <Badge tone="warning">attendance {s.attendancePct}%</Badge>}{s.feeDue > 0 && <Badge tone="warning">fees due</Badge>}</div></td>
                  <td className="px-3 py-2"><Select className="h-8 w-36 text-xs" aria-label={`Decision for ${s.name}`} value={s.detained && changed[s.id] === undefined ? 'wait' : decisionOf(s)} onChange={(e) => setChanged((c) => ({ ...c, [s.id]: e.target.value }))}>
                    <option value="promote">{s.final ? 'Graduate' : 'Promote'}</option><option value="detain">Detain</option><option value="wait">Leave as is</option></Select></td>
                  <td className="px-3 py-2 text-right">{semester > 1 && <Button size="sm" variant="ghost" onClick={() => onDemote({ id: s.id, name: s.name })}><ArrowDownCircle className="h-3.5 w-3.5" />Demote</Button>}</td>
                </tr>))}
            </tbody>
          </table>
        </div>
        {pages > 1 && <div className="flex items-center justify-end gap-2 text-xs"><Button size="sm" variant="outline" disabled={!at} onClick={() => setPage(at - 1)}>Previous</Button>Page {at + 1} of {pages}<Button size="sm" variant="outline" disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>Next</Button></div>}
      </CardContent>
      <Dialog open={confirm} onClose={() => setConfirm(false)} title={`Confirm semester ${semester}`} description={`${count('promote')} student(s) ${students[0]?.final ? 'graduate' : `move to semester ${semester + 1}`}, ${count('detain')} detained, ${students.length - picked.length} left as they are.`}
        footer={<><Button variant="outline" onClick={() => setConfirm(false)}>Cancel</Button><Button loading={apply.isPending} disabled={overrides.length > 0 && reason.trim().length < 3} onClick={() => apply.mutate()}>Confirm</Button></>}>
        {overrides.length > 0 ? <Field label={`Reason for the ${overrides.length} decision(s) you changed`}><Input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} autoFocus /></Field> : <p className="text-sm text-muted-foreground">Students are told on their portal. You can demote anyone afterwards.</p>}
      </Dialog>
    </Card>
  );
}

/** Promote one class when its final exams are over — classes finish at different times. */
export default function Promotion() {
  const toast = useToast(); const qc = useQueryClient();
  const q = useQuery({ queryKey: ['promo', 'classes'], queryFn: () => api.get('/admin/promotion/classes') });
  const [deptId, setDeptId] = useState(''); const [sem, setSem] = useState(''); const [limit, setLimit] = useState(''); const [demote, setDemote] = useState(null);
  const history = useQuery({ queryKey: ['promo', 'history', deptId], queryFn: () => api.get('/admin/promotion/history', deptId ? { deptId } : undefined) });
  useEffect(() => { if (q.data) setLimit(String(q.data.maxFailed)); }, [q.data?.maxFailed]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({ mutationFn: () => api.put('/admin/promotion/settings', { maxFailed: Number(limit) }), onSuccess: () => { toast.success('Rule saved'); qc.invalidateQueries({ queryKey: ['promo'] }); }, onError: (e) => toast.error(e.message) });
  if (q.isLoading) return <Skeleton className="h-96" />;
  const depts = [...new Map(q.data.classes.map((c) => [c.deptId, c.deptCode])).entries()];
  const sems = q.data.classes.filter((c) => c.deptId === Number(deptId));
  return (
    <>
      <PageHeader title="Promotion" description="When a class has finished its final exams and the results are published, choose it here and promote it." />
      <Card className="mb-4"><CardContent className="flex flex-wrap items-end gap-4">
        <Field label="Department"><Select className="w-40" value={deptId} onChange={(e) => { setDeptId(e.target.value); setSem(''); }}><option value="">Choose…</option>{depts.map(([id, code]) => <option key={id} value={id}>{code}</option>)}</Select></Field>
        <Field label="Semester"><Select className="w-56" value={sem} disabled={!deptId} onChange={(e) => setSem(e.target.value)}><option value="">Choose…</option>{sems.map((c) => <option key={c.semester} value={c.semester}>Semester {c.semester} ({c.students} students)</option>)}</Select></Field>
        <div className="ml-auto flex items-end gap-2"><Field label="Detain when failed subjects are more than"><Input type="number" min={0} max={20} className="w-28" value={limit} onChange={(e) => setLimit(e.target.value)} /></Field>
          <Button variant="outline" loading={save.isPending} disabled={limit === '' || Number(limit) === q.data.maxFailed} onClick={() => save.mutate()}><Save className="h-4 w-4" />Save rule</Button></div>
      </CardContent></Card>
      {deptId && sem ? <ClassList key={`${deptId}-${sem}`} deptId={Number(deptId)} semester={Number(sem)} onDemote={setDemote} /> : <EmptyState icon={GraduationCap} title="Choose a department and semester" />}
      <Card className="mt-4">
        <CardHeader><div><CardTitle>Recent decisions</CardTitle><CardDescription>Use Demote to reverse a promotion.</CardDescription></div></CardHeader>
        <CardContent>
          {!history.data?.length ? <p className="text-sm text-muted-foreground">Nothing yet.</p> : (
            <ul className="scroll-thin max-h-80 divide-y overflow-y-auto">
              {history.data.map((h) => (
                <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                  <div><p><b>{h.full_name}</b> <span className="font-mono text-[11px] text-muted-foreground">{h.enrollment_no}</span> — {h.action} {h.from_semester !== h.to_semester ? `(semester ${h.from_semester} → ${h.to_semester})` : `(semester ${h.from_semester})`}</p>
                    <p className="text-xs text-muted-foreground">{fmtDateTime(h.created_at)}{h.reason ? ` · ${h.reason}` : ''}</p></div>
                  {(h.action === 'promoted' || h.action === 'graduated') && h.current_semester === h.to_semester && <Button size="sm" variant="outline" onClick={() => setDemote({ id: h.student_id, name: h.full_name })}>Demote</Button>}
                </li>))}
            </ul>)}
        </CardContent>
      </Card>
      {demote && <DemoteDialog student={demote} onClose={() => setDemote(null)} />}
    </>
  );
}
