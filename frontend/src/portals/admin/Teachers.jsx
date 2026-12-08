import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { BookOpen, CalendarClock, DoorOpen, Landmark, Plus, UserCog } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { DataTable } from '@/components/ui/data-table';
import { Badge, StatusBadge } from '@/components/ui/badge';
import { Select } from '@/components/ui/form';
import { PageHeader } from '@/components/ui/misc';
import { fmtDate } from '@/lib/utils';

const Chip = ({ children, tone = 'neutral' }) => <Badge tone={tone}>{children}</Badge>;

/** Teaching staff in one place: who they are, what they teach in each division, whose class teacher they are. */
export default function Teachers() {
  const nav = useNavigate();
  const [dept, setDept] = useState(''); const [status, setStatus] = useState(''); const [open, setOpen] = useState(null);
  const depts = useQuery({ queryKey: ['admin', 'departments'], queryFn: () => api.get('/admin/departments') });
  const q = useQuery({ queryKey: ['admin', 'teachers', dept, status], queryFn: () => api.get('/admin/teachers', { deptId: dept, status }) });
  const t = q.data?.find((x) => x.id === open);

  const cols = useMemo(() => [
    { header: 'Teacher', accessorKey: 'full_name', cell: ({ row: { original: x } }) => <div><p className="font-medium">{x.full_name}</p><p className="font-mono text-[11px] text-muted-foreground">{x.login_id}</p></div> },
    { header: 'Dept', accessorKey: 'dept_code', cell: ({ getValue }) => <Badge tone="primary">{getValue()}</Badge> },
    { header: 'Designation', accessorKey: 'designation', cell: ({ row: { original: x } }) => <div><p className="text-sm">{x.designation || '—'}</p><p className="text-[11px] text-muted-foreground">Joined {fmtDate(x.joining_date)}</p></div> },
    { header: 'Teaches', id: 'teaching', accessorFn: (x) => x.teaching.length, cell: ({ row: { original: x } }) => x.teaching.length === 0 ? <span className="text-xs text-muted-foreground">Nothing assigned</span>
      : <div className="flex max-w-[280px] flex-wrap gap-1">{[...new Map(x.teaching.map((y) => [y.code, y])).values()].slice(0, 4).map((y) => <Chip key={y.code}>{y.code}<span className="text-muted-foreground">·{x.teaching.filter((z) => z.code === y.code).map((z) => z.division).join('')}</span></Chip>)}{new Set(x.teaching.map((y) => y.code)).size > 4 && <Chip>+{new Set(x.teaching.map((y) => y.code)).size - 4}</Chip>}</div> },
    { header: 'Class teacher of', id: 'ct', accessorFn: (x) => x.class_teacher_of.length, cell: ({ row: { original: x } }) => x.class_teacher_of.length ? <div className="flex flex-wrap gap-1">{x.class_teacher_of.map((d) => <Chip key={d.id} tone="accent">{d.label}</Chip>)}</div> : <span className="text-xs text-muted-foreground">—</span> },
    { header: 'Periods/wk', accessorKey: 'weekly_periods', cell: ({ getValue }) => <span className="tabular">{getValue()}</span> },
    { header: 'Status', accessorKey: 'status', cell: ({ getValue }) => <StatusBadge value={getValue()} /> },
  ], []);

  return (
    <>
      <PageHeader title="Teachers" description="All teaching staff, separate from subjects. Which teacher teaches which subject in each division is set in Timetable manager → Who teaches what."
        actions={<><Button variant="outline" onClick={() => nav('/admin/timetable')}><CalendarClock className="h-4 w-4" />Who teaches what</Button><Button onClick={() => nav('/admin/users?role=professor')}><Plus className="h-4 w-4" />Add teacher</Button></>} />
      <DataTable columns={cols} data={q.data} loading={q.isLoading} pageSize={12} searchPlaceholder="Find teacher…" onRowClick={(x) => setOpen(x.id)}
        toolbar={<div className="flex flex-wrap gap-2"><Select className="w-44" value={dept} onChange={(e) => setDept(e.target.value)} aria-label="Department"><option value="">All departments</option>{(depts.data || []).map((d) => <option key={d.id} value={d.id}>{d.code}</option>)}</Select>
          <Select className="w-40" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status"><option value="">All statuses</option><option value="active">Active</option><option value="pending">Pending</option><option value="suspended">Suspended</option></Select></div>} />

      {t && (
        <Dialog open onClose={() => setOpen(null)} title={t.full_name} className="max-w-xl" description={`${t.login_id} · ${t.dept_code}${t.designation ? ` · ${t.designation}` : ''}`}
          footer={<><Button variant="outline" onClick={() => nav(`/admin/users?role=professor&q=${encodeURIComponent(t.login_id)}`)}><UserCog className="h-4 w-4" />Account</Button><Button variant="outline" onClick={() => nav('/admin/payroll')}><Landmark className="h-4 w-4" />Salary</Button><Button onClick={() => nav('/admin/timetable')}><CalendarClock className="h-4 w-4" />Change assignments</Button></>}>
          <div className="space-y-5">
            <dl className="grid grid-cols-2 gap-3 text-sm"><div><dt className="text-[11px] uppercase text-muted-foreground">Email</dt><dd className="font-medium">{t.email || '—'}</dd></div><div><dt className="text-[11px] uppercase text-muted-foreground">Phone</dt><dd className="font-medium">{t.phone || '—'}</dd></div>
              <div><dt className="text-[11px] uppercase text-muted-foreground">Cabin</dt><dd className="flex items-center gap-1.5 font-medium"><DoorOpen className="h-3.5 w-3.5" />{t.cabin || '—'}</dd></div><div><dt className="text-[11px] uppercase text-muted-foreground">Timetable load</dt><dd className="font-medium">{t.weekly_periods} periods / week</dd></div></dl>
            <div><p className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"><BookOpen className="h-3.5 w-3.5" />Teaches ({t.teaching.length})</p>
              {t.teaching.length === 0 ? <p className="text-sm text-muted-foreground">No subject assigned yet.</p> : (
                <div className="overflow-hidden rounded-lg border"><table className="w-full text-xs"><tbody className="divide-y">{t.teaching.map((x) => <tr key={`${x.subjectId}-${x.divisionId}`}><td className="px-3 py-1.5"><span className="font-medium">{x.name}</span> <span className="font-mono text-muted-foreground">{x.code}</span></td><td className="px-3 py-1.5">{x.class}</td><td className="px-3 py-1.5"><Badge tone="primary">Division {x.division}</Badge></td></tr>)}</tbody></table></div>)}</div>
            <div><p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Class teacher of</p>
              {t.class_teacher_of.length === 0 ? <p className="text-sm text-muted-foreground">Not a class teacher.</p> : <div className="flex flex-wrap gap-2">{t.class_teacher_of.map((d) => <Chip key={d.id} tone="accent">{d.label} · {d.students} students</Chip>)}</div>}</div>
          </div>
        </Dialog>
      )}
    </>
  );
}
