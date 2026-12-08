import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { DataTable } from '@/components/ui/data-table';
import { Badge } from '@/components/ui/badge';
import { PageHeader, Skeleton } from '@/components/ui/misc';
import { SyllabusLink, ltp } from '@/components/SyllabusLink';

export default function Subjects() {
  const toast = useToast(); const qc = useQueryClient();
  const [deptId, setDeptId] = useState(''); const [semester, setSemester] = useState('');
  const list = useQuery({ queryKey: ['admin', 'subjects', deptId, semester], queryFn: () => api.get('/admin/subjects', { deptId, semester }) });
  const depts = useQuery({ queryKey: ['admin', 'departments'], queryFn: () => api.get('/admin/departments') });
  const blank = { deptId: '', code: '', name: '', semester: 1, credits: 3, weeklyPeriods: 3 };
  const [open, setOpen] = useState(false); const [f, setF] = useState(blank);
  const inv = () => qc.invalidateQueries({ queryKey: ['admin'] });
  const s = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const create = useMutation({ mutationFn: () => api.post('/admin/subjects', { deptId: +f.deptId, code: f.code, name: f.name, semester: +f.semester, credits: +f.credits, weeklyPeriods: +f.weeklyPeriods }), onSuccess: () => { toast.success('Subject created'); setOpen(false); setF(blank); inv(); }, onError: (e) => toast.error(e.message, e.details?.map((d) => `${d.path}: ${d.message}`).join(' · ')) });
  const remove = useMutation({ mutationFn: (id) => api.del(`/admin/subjects/${id}`), onSuccess: () => { toast.success('Deleted'); inv(); }, onError: toast.error });

  const cols = useMemo(() => [
    { header: 'Subject', accessorKey: 'name', cell: ({ row: { original: r } }) => <div><p className="font-medium">{r.name}</p><p className="font-mono text-[11px] text-muted-foreground">{r.code}</p></div> },
    { header: 'Class', id: 'cls', accessorFn: (r) => `${r.dept_code} S${r.semester}`, cell: ({ getValue }) => <Badge tone="primary">{getValue()}</Badge> },
    { header: 'Credits', accessorKey: 'credits' }, { header: 'L-T-P hrs', id: 'ltp', accessorFn: (r) => ltp(r) || '', cell: ({ getValue }) => getValue() || '—' }, { header: 'Lectures/wk', accessorKey: 'weekly_periods' },
    { header: 'Type', accessorKey: 'kind', cell: ({ getValue }) => (getValue() === 'elective' ? <Badge tone="accent">choice</Badge> : <span className="text-xs text-muted-foreground">compulsory</span>) },
    { header: 'Syllabus', id: 'syl', enableSorting: false, cell: ({ row: { original: r } }) => <SyllabusLink url={r.syllabus_url} /> },
    { id: 'a', header: '', meta: { className: 'text-right' }, enableSorting: false, cell: ({ row: { original: r } }) => (
      <div className="flex justify-end gap-1">
        <Button size="sm" variant="ghost" aria-label="Delete" onClick={() => confirm(`Delete ${r.code}? Attendance, exams and timetable slots for it are removed too.`) && remove.mutate(r.id)}><Trash2 className="h-3.5 w-3.5 text-destructive" /></Button></div>) },
  ], [remove]);

  return (
    <>
      <PageHeader title="Subjects" description="Subjects only — which professor teaches which subject in each division is set in Timetable manager → Who teaches what." actions={<Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />New subject</Button>} />
      <DataTable columns={cols} data={list.data} loading={list.isLoading} pageSize={12} searchPlaceholder="Find subject…"
        toolbar={<div className="flex gap-2"><Select className="w-40" value={deptId} onChange={(e) => setDeptId(e.target.value)} aria-label="Department"><option value="">All departments</option>{(depts.data || []).map((d) => <option key={d.id} value={d.id}>{d.code}</option>)}</Select><Select className="w-36" value={semester} onChange={(e) => setSemester(e.target.value)} aria-label="Semester"><option value="">All semesters</option>{Array.from({ length: 8 }, (_, i) => <option key={i} value={i + 1}>Semester {i + 1}</option>)}</Select></div>} />
      <Dialog open={open} onClose={() => setOpen(false)} title="New subject" footer={<Button loading={create.isPending} disabled={!f.deptId || !f.code || !f.name} onClick={() => create.mutate()}>Create</Button>}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Department"><Select value={f.deptId} onChange={s('deptId')}><option value="">Select…</option>{(depts.data || []).map((d) => <option key={d.id} value={d.id}>{d.code}</option>)}</Select></Field>
          <Field label="Code"><Input value={f.code} onChange={s('code')} placeholder="CS301" /></Field>
          <Field label="Name" className="sm:col-span-2"><Input value={f.name} onChange={s('name')} /></Field>
          <Field label="Semester"><Input type="number" min={1} max={12} value={f.semester} onChange={s('semester')} /></Field>
          <Field label="Credits"><Input type="number" min={0.5} max={12} step={0.5} value={f.credits} onChange={s('credits')} /></Field>
          <Field label="Lectures per week" hint="Used by the timetable generator"><Input type="number" min={0} max={12} value={f.weeklyPeriods} onChange={s('weeklyPeriods')} /></Field>
        </div>
      </Dialog>
    </>
  );
}
