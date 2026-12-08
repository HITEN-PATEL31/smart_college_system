import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CalendarPlus, CheckCircle2, Eye, GraduationCap, Play, Plus, Receipt, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Switch } from '@/components/ui/form';
import { Badge } from '@/components/ui/badge';
import { EmptyState, PageHeader, Skeleton, Stat } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { fmtDate, fmtDateTime, money, num } from '@/lib/utils';

function Templates() {
  const toast = useToast(); const qc = useQueryClient();
  const list = useQuery({ queryKey: ['acc', 'templates'], queryFn: () => api.get('/accountant/templates') });
  const depts = useQuery({ queryKey: ['acc', 'depts'], queryFn: () => api.get('/accountant/departments') });
  const blank = { name: '', deptId: '', semester: '', amount: '', dueDays: 30 };
  const [open, setOpen] = useState(false); const [f, setF] = useState(blank);
  const inv = () => qc.invalidateQueries({ queryKey: ['acc', 'templates'] });
  const create = useMutation({ mutationFn: () => api.post('/accountant/templates', { name: f.name, deptId: f.deptId ? +f.deptId : null, semester: f.semester ? +f.semester : null, amount: +f.amount, dueDays: +f.dueDays, active: true }), onSuccess: () => { setOpen(false); setF(blank); inv(); toast.success('Template saved'); }, onError: (e) => toast.error(e.message, e.details?.map((d) => `${d.path}: ${d.message}`).join(' · ')) });
  const toggle = useMutation({ mutationFn: (t) => api.put(`/accountant/templates/${t.id}`, { name: t.name, deptId: t.dept_id, semester: t.semester, amount: t.amount, dueDays: t.due_days, active: !t.active }), onSuccess: inv, onError: toast.error });
  const rm = useMutation({ mutationFn: (id) => api.del(`/accountant/templates/${id}`), onSuccess: inv, onError: toast.error });
  return (
    <Card><CardHeader><div><CardTitle>Fee templates</CardTitle><CardDescription>Created once, billed automatically to every class each time a semester starts. Due date = semester start + “due after” days.</CardDescription></div><Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />Template</Button></CardHeader>
      {list.isLoading ? <CardContent><Skeleton className="h-32" /></CardContent> : !list.data.length ? <CardContent><EmptyState icon={Receipt} title="No templates yet" hint="Add e.g. Tuition Fee, Lab Fee, Exam Fee." /></CardContent> : (
        <ul className="divide-y">{list.data.map((t) => (
          <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div><p className="font-medium">{t.name}</p><p className="text-xs text-muted-foreground">{t.dept_code || 'All departments'} · {t.semester ? `Semester ${t.semester}` : 'All semesters'} · due {t.due_days} days after start</p></div>
            <div className="flex items-center gap-3"><span className="tabular font-semibold">{money(t.amount)}</span><Switch checked={t.active} onChange={() => toggle.mutate(t)} label={`${t.name} active`} /><Button size="icon" variant="ghost" aria-label="Delete" onClick={() => confirm(`Delete template ${t.name}? Past invoices are kept.`) && rm.mutate(t.id)}><Trash2 className="h-4 w-4 text-destructive" /></Button></div>
          </li>))}</ul>)}
      <Dialog open={open} onClose={() => setOpen(false)} title="New fee template" footer={<Button loading={create.isPending} disabled={!f.name || !f.amount} onClick={() => create.mutate()}>Save</Button>}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Fee name" className="sm:col-span-2"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Tuition Fee" /></Field>
          <Field label="Department"><Select value={f.deptId} onChange={(e) => setF({ ...f, deptId: e.target.value })}><option value="">All departments</option>{(depts.data || []).map((d) => <option key={d.id} value={d.id}>{d.code}</option>)}</Select></Field>
          <Field label="Semester"><Select value={f.semester} onChange={(e) => setF({ ...f, semester: e.target.value })}><option value="">All semesters</option>{Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>Semester {i + 1}</option>)}</Select></Field>
          <Field label="Amount (₹)"><Input type="number" min={1} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
          <Field label="Due after (days)" hint="Counted from the semester start date"><Input type="number" min={0} max={365} value={f.dueDays} onChange={(e) => setF({ ...f, dueDays: e.target.value })} /></Field>
        </div>
      </Dialog>
    </Card>
  );
}

function Terms() {
  const toast = useToast(); const qc = useQueryClient();
  const list = useQuery({ queryKey: ['acc', 'terms'], queryFn: () => api.get('/accountant/terms') });
  const blank = { name: '', startDate: '', autoStart: true, promoteStudents: false, maxSemester: 8 };
  const [open, setOpen] = useState(false); const [f, setF] = useState(blank);
  const [prev, setPrev] = useState(null);
  const inv = () => qc.invalidateQueries({ queryKey: ['acc'] });
  const create = useMutation({ mutationFn: () => api.post('/accountant/terms', { name: f.name, startDate: f.startDate, autoStart: f.autoStart, promoteStudents: f.promoteStudents, maxSemester: +f.maxSemester }), onSuccess: () => { setOpen(false); setF(blank); inv(); toast.success('Semester scheduled'); }, onError: (e) => toast.error(e.message, e.code === 'DUPLICATE' ? 'A semester with that name exists' : undefined) });
  const rm = useMutation({ mutationFn: (id) => api.del(`/accountant/terms/${id}`), onSuccess: inv, onError: toast.error });
  const showPreview = useMutation({ mutationFn: (id) => api.get(`/accountant/terms/${id}/preview`), onSuccess: setPrev, onError: toast.error });
  const start = useMutation({ mutationFn: (id) => api.post(`/accountant/terms/${id}/start`, { confirm: true }), onSuccess: (r) => { setPrev(null); inv(); toast.success(r.alreadyStarted ? 'Already started' : `Semester started — ${r.summary.invoices} invoices created`, r.summary?.promoted ? `${r.summary.promoted} students promoted` : undefined); }, onError: toast.error });
  const today = new Date().toISOString().slice(0, 10);

  return (
    <Card><CardHeader><div><CardTitle>Semester starts</CardTitle><CardDescription>On the start date (automatically, checked hourly) or on demand: every class is billed from the templates. Students are promoted class by class under Admin → Promotion.</CardDescription></div><Button onClick={() => setOpen(true)}><CalendarPlus className="h-4 w-4" />Schedule semester</Button></CardHeader>
      {list.isLoading ? <CardContent><Skeleton className="h-32" /></CardContent> : !list.data.length ? <CardContent><EmptyState icon={CalendarPlus} title="No semester scheduled" hint="Schedule the next semester so fees are created automatically." /></CardContent> : (
        <ul className="divide-y">{list.data.map((t) => (
          <li key={t.id} className="space-y-2 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div><p className="flex items-center gap-2 font-medium">{t.name} {t.status === 'started' ? <Badge tone="success"><CheckCircle2 className="h-3 w-3" />started</Badge> : <Badge tone={t.start_date <= today && t.auto_start ? 'warning' : 'primary'}>{t.start_date <= today && t.auto_start ? 'due — starting soon' : 'scheduled'}</Badge>}</p>
                <p className="text-xs text-muted-foreground">Starts {fmtDate(t.start_date)} · {t.auto_start ? 'automatic' : 'manual'} · {t.promote_students ? `promotes students (max semester ${t.max_semester})` : 'no promotion'}</p></div>
              {t.status === 'scheduled' && <div className="flex gap-2"><Button size="sm" variant="outline" loading={showPreview.isPending && showPreview.variables === t.id} onClick={() => showPreview.mutate(t.id)}><Eye className="h-3.5 w-3.5" />Preview & start now</Button><Button size="icon" variant="ghost" aria-label="Delete" onClick={() => confirm(`Delete ${t.name}?`) && rm.mutate(t.id)}><Trash2 className="h-4 w-4 text-destructive" /></Button></div>}
            </div>
            {t.summary && <p className="text-xs text-muted-foreground">Started {fmtDateTime(t.started_at)} · {t.summary.promoted} promoted · {t.summary.graduating} graduating{t.summary.heldBack ? ` · ${t.summary.heldBack} held back` : ''} · {t.summary.invoices} invoices · {money(t.summary.amount)} billed</p>}
          </li>))}</ul>)}

      <Dialog open={open} onClose={() => setOpen(false)} title="Schedule a semester" footer={<Button loading={create.isPending} disabled={!f.name || !f.startDate} onClick={() => create.mutate()}>Schedule</Button>}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" className="sm:col-span-2" hint="Added to each fee name, e.g. “Tuition Fee — Odd Semester 2027”"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Odd Semester 2027" /></Field>
          <Field label="Start date"><Input type="date" value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value })} /></Field>
          <div className="flex items-center justify-between gap-3 rounded-lg border p-3 sm:col-span-2"><div><p className="text-sm font-medium">Start automatically on the start date</p><p className="text-xs text-muted-foreground">Otherwise you start it by hand</p></div><Switch checked={f.autoStart} onChange={(v) => setF({ ...f, autoStart: v })} label="Auto start" /></div>
        </div>
      </Dialog>

      <Dialog open={!!prev} onClose={() => !start.isPending && setPrev(null)} title={`Start “${prev?.term.name}”`} className="max-w-2xl"
        description="Nothing has changed yet. Review what will happen, then confirm."
        footer={<><Button variant="outline" onClick={() => setPrev(null)}>Cancel</Button><Button variant="accent" loading={start.isPending} disabled={!prev?.invoices && !prev?.promoting} onClick={() => start.mutate(prev.term.id)}><Play className="h-4 w-4" />Confirm & start</Button></>}>
        {prev && (<div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3"><Stat label="Students promoted" value={num(prev.promoting)} icon={GraduationCap} /><Stat label="Invoices to create" value={num(prev.invoices)} icon={Receipt} tone="accent" /><Stat label="Total billed" value={money(prev.amount)} tone="success" icon={CheckCircle2} /></div>
          {prev.promoting > 0 && <p className="flex items-start gap-2 rounded-md bg-warning/10 px-3 py-2 text-xs text-warning"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{prev.promoting} students move up one semester{prev.heldBack ? `, ${prev.heldBack} detained student${prev.heldBack > 1 ? 's are' : ' is'} held back` : ''}{prev.graduating ? ` and ${prev.graduating} in the last semester graduate (they are not billed)` : ''}. This cannot be undone.</p>}
          {prev.templates === 0 && <p className="text-xs text-destructive">There are no active fee templates, so no invoices will be created.</p>}
          <div className="max-h-56 overflow-y-auto rounded-lg border scroll-thin"><table className="w-full text-xs"><thead className="sticky top-0 bg-muted/80 text-left text-muted-foreground"><tr><th className="px-3 py-1.5">Class</th><th className="px-3 py-1.5">Fee</th><th className="px-3 py-1.5 text-right">Students</th><th className="px-3 py-1.5 text-right">Amount</th><th className="px-3 py-1.5">Due</th></tr></thead>
            <tbody className="divide-y">{prev.lines.map((l, i) => <tr key={i}><td className="px-3 py-1.5">{l.deptCode} S{l.semester}</td><td className="px-3 py-1.5">{l.fee}</td><td className="tabular px-3 py-1.5 text-right">{l.students}</td><td className="tabular px-3 py-1.5 text-right">{money(l.amount)}</td><td className="px-3 py-1.5">{fmtDate(l.dueDate)}</td></tr>)}</tbody></table></div>
        </div>)}
      </Dialog>
    </Card>
  );
}

export default function SemesterFees() {
  const [tab, setTab] = useState('terms');
  return (<>
    <PageHeader title="Semester & fee automation" description="Define fees once; when a semester starts, every class is billed with the right due date." />
    <Tabs className="mb-4" value={tab} onChange={setTab} items={[{ value: 'terms', label: 'Semester starts', icon: CalendarPlus }, { value: 'templates', label: 'Fee templates', icon: Receipt }]} />
    {tab === 'terms' ? <Terms /> : <Templates />}
  </>);
}
