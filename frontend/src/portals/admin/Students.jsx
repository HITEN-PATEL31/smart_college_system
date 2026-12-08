import { useMemo, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, Lock, PauseCircle } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { Badge, StatusBadge } from '@/components/ui/badge';
import { Field, Input, Select } from '@/components/ui/form';
import { Dialog } from '@/components/ui/dialog';
import { useToast } from '@/components/ui/toast';
import { PageHeader } from '@/components/ui/misc';
import { StudentRecord } from '@/components/StudentRecord';

/** Hold a student back, or (once detained) choose the division they will keep for the rest of their degree. */
function DetainDialog({ student, onClose }) {
  const toast = useToast(); const qc = useQueryClient();
  const [note, setNote] = useState(''); const [div, setDiv] = useState('');
  const classes = useQuery({ queryKey: ['tt', 'classes', true], queryFn: () => api.get('/timetable/classes', { all: 1 }), enabled: student.detained });
  const divisions = classes.data?.find((c) => c.deptCode === student.dept_code && c.semester === student.semester)?.divisions ?? [];
  const done = (msg) => { toast.success(msg); qc.invalidateQueries({ queryKey: ['admin', 'students'] }); qc.invalidateQueries({ queryKey: ['tt'] }); onClose(); };
  const detain = useMutation({ mutationFn: () => api.post(`/timetable/students/${student.id}/detain`, note ? { note } : {}), onSuccess: () => done('Marked detained'), onError: (e) => toast.error(e.message) });
  const undo = useMutation({ mutationFn: () => api.post(`/timetable/students/${student.id}/undetain`), onSuccess: () => done('Detention removed'), onError: (e) => toast.error(e.message) });
  const place = useMutation({ mutationFn: () => api.put('/timetable/students/division', { studentIds: [student.id], divisionId: +div }), onSuccess: () => done('Division saved — it is now fixed again'), onError: (e) => toast.error(e.message) });
  return student.detained ? (
    <Dialog open onClose={onClose} title={`Division for ${student.full_name}`} description={`Detained in ${student.dept_code} semester ${student.semester}${student.detained_note ? ` — ${student.detained_note}` : ''}. Choose the division they join with the junior batch; it stays fixed for the rest of their degree unless they are detained again.`}
      footer={<><Button variant="outline" loading={undo.isPending} onClick={() => undo.mutate()}>Not detained after all</Button><Button disabled={!div} loading={place.isPending} onClick={() => place.mutate()}>Save division</Button></>}>
      <Field label="New division" hint={student.division_name ? `Current: Division ${student.division_name}` : 'No division yet'}>
        <Select value={div} onChange={(e) => setDiv(e.target.value)}><option value="">Choose…</option>{divisions.map((d) => <option key={d.id} value={d.id}>Division {d.name} ({d.students} students)</option>)}</Select>
      </Field>
    </Dialog>
  ) : (
    <Dialog open onClose={onClose} title={`Mark ${student.full_name} as detained?`} description="They will be skipped when students are promoted and stay in this semester. Afterwards you choose their new division."
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={detain.isPending} onClick={() => detain.mutate()}>Mark detained</Button></>}>
      <Field label="Note (optional)"><Input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Short attendance, repeats semester 7" /></Field>
    </Dialog>
  );
}

/** Every student, with a button that opens their complete record (all semesters, teachers, class teacher, fees, hostel, library …). */
export default function Students() {
  const [dept, setDept] = useState(''); const [sem, setSem] = useState(''); const [open, setOpen] = useState(null); const [hold, setHold] = useState(null);
  const depts = useQuery({ queryKey: ['admin', 'departments'], queryFn: () => api.get('/admin/departments') });
  const q = useQuery({ queryKey: ['admin', 'students', dept, sem], queryFn: () => api.get('/admin/students', { deptId: dept, semester: sem }), placeholderData: keepPreviousData }); // keep the old rows on screen while a filter reloads
  const cols = useMemo(() => [
    { header: 'Student', id: 'student', accessorFn: (x) => `${x.full_name} ${x.enrollment_no} ${x.academic_remark || ''}`, cell: ({ row: { original: x } }) => <div><p className="font-medium">{x.full_name}</p><p className="font-mono text-[11px] text-muted-foreground">{x.enrollment_no}</p></div> },
    { header: 'Dept', accessorKey: 'dept_code', cell: ({ getValue }) => <Badge tone="primary">{getValue()}</Badge> },
    { header: 'Semester', accessorKey: 'semester' },
    { header: 'Division', accessorKey: 'division_name', cell: ({ row: { original: x } }) => (x.division_name ? <span className="inline-flex items-center gap-1">{x.division_name}{!x.detained && <Lock className="h-3 w-3 text-muted-foreground" title="Fixed for the whole degree" />}</span> : '—') },
    { header: 'Class teacher', accessorKey: 'class_teacher', cell: ({ getValue }) => getValue() || '—' },
    { header: 'Batch', accessorKey: 'batch_year' },
    { header: 'Status', accessorKey: 'status', cell: ({ row: { original: x } }) => <div className="space-y-1"><StatusBadge value={x.status} />{x.detained && <Badge tone="warning"><PauseCircle className="h-3 w-3" />detained</Badge>}{x.academic_remark && <p className="max-w-[180px] text-[11px] text-warning">{x.academic_remark}</p>}</div> },
    { id: 'a', header: '', enableSorting: false, meta: { className: 'text-right' }, cell: ({ row: { original: x } }) => <div className="flex justify-end gap-1.5">{x.status !== 'suspended' && <Button size="sm" variant="outline" onClick={(e) => { e.stopPropagation(); setHold(x); }}>{x.detained ? 'Choose division' : 'Detain'}</Button>}<Button size="sm" variant="soft" onClick={(e) => { e.stopPropagation(); setOpen(x.id); }}><FileText className="h-3.5 w-3.5" />Full record</Button></div> },
  ], []);
  return (
    <>
      <PageHeader title="Students" description="Open any student's complete record. A student's division is fixed for the whole degree; it changes only if you mark them detained and choose a new one." />
      <DataTable columns={cols} data={q.data} loading={q.isLoading} pageSize={15} searchPlaceholder="Find by name or enrollment no…" onRowClick={(x) => setOpen(x.id)}
        toolbar={<div className="flex flex-wrap gap-2">
          <Select className="w-44" value={dept} onChange={(e) => setDept(e.target.value)} aria-label="Department"><option value="">All departments</option>{depts.data?.map((d) => <option key={d.id} value={d.id}>{d.code}</option>)}</Select>
          <Select className="w-40" value={sem} onChange={(e) => setSem(e.target.value)} aria-label="Semester"><option value="">All semesters</option>{[1, 2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>Semester {n}</option>)}</Select></div>} />
      {hold && <DetainDialog student={hold} onClose={() => setHold(null)} />}
      {open && <StudentRecord studentId={open} onClose={() => setOpen(null)} />}
    </>
  );
}
