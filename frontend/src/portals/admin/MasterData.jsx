import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, BookOpen, CalendarClock, Plus, Trash2, Warehouse } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Switch } from '@/components/ui/form';
import { DataTable } from '@/components/ui/data-table';
import { Badge } from '@/components/ui/badge';
import { PageHeader } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { fmtDate } from '@/lib/utils';

/** Small helper: create-dialog driven by a field spec so each master table stays declarative. */
function useResource(key, path) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['admin', key], queryFn: () => api.get(path) });
  const invalidate = () => qc.invalidateQueries({ queryKey: ['admin', key] });
  const create = useMutation({ mutationFn: (b) => api.post(path, b), onSuccess: () => { toast.success('Saved'); invalidate(); }, onError: (e) => toast.error(e.message, e.details?.map((d) => `${d.path}: ${d.message}`).join(' · ')) });
  const remove = useMutation({ mutationFn: (id) => api.del(`${path}/${id}`), onSuccess: () => { toast.success('Deleted'); invalidate(); }, onError: toast.error });
  return { q, create, remove, invalidate };
}

const Del = ({ onClick }) => <Button size="sm" variant="ghost" onClick={onClick} aria-label="Delete"><Trash2 className="h-3.5 w-3.5 text-destructive" /></Button>;

function Departments() {
  const { q, create, remove } = useResource('departments', '/admin/departments');
  const [open, setOpen] = useState(false); const [f, setF] = useState({ code: '', name: '' });
  const cols = useMemo(() => [
    { header: 'Code', accessorKey: 'code', cell: ({ getValue }) => <Badge tone="primary">{getValue()}</Badge> }, { header: 'Name', accessorKey: 'name' },
    { id: 'a', header: '', meta: { className: 'text-right' }, cell: ({ row: { original: r } }) => <Del onClick={() => confirm(`Delete ${r.name}? This fails if students or subjects use it.`) && remove.mutate(r.id)} /> },
  ], [remove]);
  return (<>
    <DataTable columns={cols} data={q.data} loading={q.isLoading} toolbar={<Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />Department</Button>} />
    <Dialog open={open} onClose={() => setOpen(false)} title="New department" footer={<Button loading={create.isPending} disabled={!f.code || !f.name} onClick={() => create.mutate(f, { onSuccess: () => { setOpen(false); setF({ code: '', name: '' }); } })}>Create</Button>}>
      <div className="space-y-4"><Field label="Code" hint="2-8 letters/digits, used in enrollment numbers"><Input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} maxLength={8} /></Field><Field label="Name"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field></div>
    </Dialog></>);
}

const KIND = { internal: 'Internal test', midterm: 'Mid-Sem', endsem: 'University (Final)', practical: 'Practical' };

/** One click: Mid-Sem + University (Final) + Practical exams for a whole class, with the 30 / 70 / 50 maximums from Grading. */
function StandardExams({ onClose }) {
  const toast = useToast(); const qc = useQueryClient();
  const subjects = useQuery({ queryKey: ['admin', 'subjects'], queryFn: () => api.get('/admin/subjects') });
  const [cls, setCls] = useState(''); const [dates, setDates] = useState({ mid: '', uni: '', prac: '' }); const [practical, setPractical] = useState(true); const [off, setOff] = useState(new Set());
  const classes = [...new Map((subjects.data || []).map((x) => [`${x.dept_id}-${x.semester}`, { key: `${x.dept_id}-${x.semester}`, label: `${x.dept_code} · Semester ${x.semester}` }])).values()];
  const list = (subjects.data || []).filter((x) => `${x.dept_id}-${x.semester}` === cls);
  const chosen = list.filter((x) => !off.has(x.id));
  const create = useMutation({
    mutationFn: () => api.post('/admin/exams/standard', { subjectIds: chosen.map((x) => x.id), midDate: dates.mid, universityDate: dates.uni, ...(practical && dates.prac && { practicalDate: dates.prac }) }),
    onSuccess: (r) => { toast.success(`${r.created} exam(s) created`, r.created ? undefined : 'Every subject already has these exams.'); qc.invalidateQueries({ queryKey: ['admin', 'exams'] }); onClose(); },
    onError: (e) => toast.error(e.message),
  });
  return (
    <Dialog open onClose={onClose} title="Create standard exams" className="max-w-xl" description="Mid-Sem, University (Final) and Practical for every subject of a class. A subject never gets two exams of the same kind."
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={create.isPending} disabled={!chosen.length || !dates.mid || !dates.uni || (practical && !dates.prac)} onClick={() => create.mutate()}>Create for {chosen.length} subject{chosen.length === 1 ? '' : 's'}</Button></>}>
      <div className="space-y-4">
        <Field label="Class"><Select value={cls} onChange={(e) => { setCls(e.target.value); setOff(new Set()); }}><option value="">Select…</option>{classes.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</Select></Field>
        <div className="grid gap-3 sm:grid-cols-3"><Field label="Mid-Sem date"><Input type="date" value={dates.mid} onChange={(e) => setDates({ ...dates, mid: e.target.value })} /></Field><Field label="University (Final) date"><Input type="date" value={dates.uni} onChange={(e) => setDates({ ...dates, uni: e.target.value })} /></Field><Field label="Practical date"><Input type="date" disabled={!practical} value={dates.prac} onChange={(e) => setDates({ ...dates, prac: e.target.value })} /></Field></div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={practical} onChange={(e) => setPractical(e.target.checked)} />Include a practical exam (subjects without a lab can be unticked below)</label>
        {list.length > 0 && <ul className="max-h-48 divide-y overflow-y-auto rounded-lg border scroll-thin">{list.map((x) => <li key={x.id}><label className="flex cursor-pointer items-center gap-3 px-3 py-1.5 text-sm hover:bg-muted/50"><input type="checkbox" checked={!off.has(x.id)} onChange={() => setOff((o) => { const n = new Set(o); n.has(x.id) ? n.delete(x.id) : n.add(x.id); return n; })} /><span className="flex-1">{x.name}</span><span className="font-mono text-[11px] text-muted-foreground">{x.code}</span></label></li>)}</ul>}
      </div>
    </Dialog>
  );
}

function Exams() {
  const { q, create, invalidate } = useResource('exams', '/admin/exams');
  const toast = useToast();
  const subjects = useQuery({ queryKey: ['admin', 'subjects'], queryFn: () => api.get('/admin/subjects') });
  const publish = useMutation({ mutationFn: ({ id, published }) => api.post(`/admin/exams/${id}/publish`, { published }), onSuccess: () => { toast.success('Result visibility updated'); invalidate(); }, onError: toast.error });
  const blank = { name: '', subjectId: '', kind: 'internal', examDate: '', startTime: '', maxMarks: 30 };
  const [open, setOpen] = useState(false); const [f, setF] = useState(blank); const [std, setStd] = useState(false);
  const s = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const cols = useMemo(() => [
    { header: 'Exam', accessorKey: 'name', cell: ({ row: { original: r } }) => <div><p className="font-medium">{r.name} <Badge tone={r.kind === 'practical' ? 'accent' : 'neutral'}>{KIND[r.kind] || r.kind}</Badge></p><p className="text-[11px] text-muted-foreground">{r.subject_code} · {r.subject_name}</p></div> },
    { header: 'Class', id: 'cls', accessorFn: (r) => `${r.dept_code} S${r.semester}`, cell: ({ getValue }) => <Badge tone="primary">{getValue()}</Badge> },
    { header: 'Date', accessorKey: 'exam_date', cell: ({ getValue }) => fmtDate(getValue()) }, { header: 'Max', accessorKey: 'max_marks' },
    { header: 'Marks in', id: 'm', accessorFn: (r) => r.marks_entered, cell: ({ getValue }) => <span className="tabular">{getValue()}</span> },
    { header: 'Seated', accessorKey: 'seated' },
    { header: 'Results visible', id: 'p', enableSorting: false, cell: ({ row: { original: r } }) => <Switch checked={r.published} label={`Publish ${r.name}`} onChange={(v) => publish.mutate({ id: r.id, published: v })} /> },
  ], [publish]);
  return (<>
    <DataTable columns={cols} data={q.data} loading={q.isLoading} pageSize={12} toolbar={<div className="flex gap-2"><Button variant="outline" onClick={() => setStd(true)}><Plus className="h-4 w-4" />Standard exams</Button><Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />Exam</Button></div>} />
    <p className="mt-2 text-xs text-muted-foreground">Students see Mid-Sem marks once that exam's “Results visible” is on. The final grade appears when Mid-Sem, University (Final) <b>and</b> Practical are all visible and marked — practical marks themselves are never shown to students.</p>
    {std && <StandardExams onClose={() => setStd(false)} />}
    <Dialog open={open} onClose={() => setOpen(false)} title="Schedule exam" footer={<Button loading={create.isPending} disabled={!f.name || !f.subjectId || !f.examDate} onClick={() => create.mutate({ name: f.name, subjectId: +f.subjectId, kind: f.kind, examDate: f.examDate, ...(f.startTime && { startTime: f.startTime }), maxMarks: +f.maxMarks }, { onSuccess: () => { setOpen(false); setF(blank); } })}>Create</Button>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name"><Input value={f.name} onChange={s('name')} placeholder="Mid-Sem" /></Field>
        <Field label="Type"><Select value={f.kind} onChange={s('kind')}>{['midterm', 'endsem', 'practical', 'internal'].map((k) => <option key={k} value={k}>{KIND[k]}</option>)}</Select></Field>
        <Field label="Subject" className="sm:col-span-2"><Select value={f.subjectId} onChange={s('subjectId')}><option value="">Select…</option>{(subjects.data || []).map((x) => <option key={x.id} value={x.id}>{x.dept_code} S{x.semester} · {x.code} {x.name}</option>)}</Select></Field>
        <Field label="Date"><Input type="date" value={f.examDate} onChange={s('examDate')} /></Field>
        <Field label="Start time"><Input type="time" value={f.startTime} onChange={s('startTime')} /></Field>
        <Field label="Max marks"><Input type="number" min={1} value={f.maxMarks} onChange={s('maxMarks')} /></Field>
      </div>
    </Dialog></>);
}

function Halls() {
  const { q, create, remove } = useResource('halls', '/admin/halls');
  const [open, setOpen] = useState(false); const [f, setF] = useState({ name: '', rows: 6, cols: 8 });
  const cols = useMemo(() => [
    { header: 'Hall', accessorKey: 'name' }, { header: 'Rows', accessorKey: 'rows' }, { header: 'Columns', accessorKey: 'cols' },
    { header: 'Capacity', id: 'cap', accessorFn: (r) => r.rows * r.cols, cell: ({ getValue }) => <span className="tabular">{getValue()} seats</span> },
    { header: 'Spread capacity', id: 'sp', accessorFn: (r) => r.rows * Math.ceil(r.cols / 2), cell: ({ getValue }) => <span className="tabular text-muted-foreground">{getValue()}</span> },
    { id: 'a', header: '', meta: { className: 'text-right' }, cell: ({ row: { original: r } }) => <Del onClick={() => confirm(`Delete ${r.name}? Seat allocations in it are removed.`) && remove.mutate(r.id)} /> },
  ], [remove]);
  return (<>
    <DataTable columns={cols} data={q.data} loading={q.isLoading} toolbar={<Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />Hall</Button>} />
    <Dialog open={open} onClose={() => setOpen(false)} title="New exam hall" footer={<Button loading={create.isPending} disabled={!f.name} onClick={() => create.mutate({ name: f.name, rows: +f.rows, cols: +f.cols }, { onSuccess: () => setOpen(false) })}>Create</Button>}>
      <div className="grid gap-4 sm:grid-cols-2"><Field label="Name" className="sm:col-span-2"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field><Field label="Rows"><Input type="number" min={1} max={60} value={f.rows} onChange={(e) => setF({ ...f, rows: e.target.value })} /></Field><Field label="Columns"><Input type="number" min={1} max={60} value={f.cols} onChange={(e) => setF({ ...f, cols: e.target.value })} /></Field></div>
    </Dialog></>);
}

export default function MasterData() {
  const [tab, setTab] = useState('departments');
  const View = { departments: Departments, exams: Exams, halls: Halls }[tab];
  return (
    <>
      <PageHeader title="Master data" description="Departments, exam schedule and exam halls. Subjects and their teachers have their own page." />
      <Tabs className="mb-4" value={tab} onChange={setTab} items={[{ value: 'departments', label: 'Departments', icon: Building2 }, { value: 'exams', label: 'Exams', icon: CalendarClock }, { value: 'halls', label: 'Exam halls', icon: Warehouse }]} />
      <View />
    </>
  );
}
