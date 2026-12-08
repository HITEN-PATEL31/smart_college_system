import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertCircle, Download, Users } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import { DataTable } from '@/components/ui/data-table';
import { Badge } from '@/components/ui/badge';
import { PageHeader, Stat } from '@/components/ui/misc';
import { downloadCsv, fmtDate, money, num } from '@/lib/utils';

export default function Defaulters() {
  const [page, setPage] = useState(1); const [overdue, setOverdue] = useState('1'); const [semester, setSemester] = useState('');
  const q = useQuery({ queryKey: ['acc', 'defaulters', page, overdue, semester], queryFn: () => api.get('/accountant/defaulters', { page, pageSize: 25, overdueOnly: overdue, semester }), placeholderData: (p) => p });
  const d = q.data;
  const cols = useMemo(() => [
    { header: 'Student', accessorKey: 'full_name', cell: ({ row: { original: r } }) => <div><p className="font-medium">{r.full_name}</p><p className="font-mono text-[11px] text-muted-foreground">{r.enrollment_no}</p></div> },
    { header: 'Class', id: 'c', accessorFn: (r) => `${r.dept_code} S${r.semester}`, cell: ({ getValue }) => <Badge tone="primary">{getValue()}</Badge> },
    { header: 'Phone', accessorKey: 'phone', cell: ({ getValue }) => getValue() || '—' },
    { header: 'Oldest due', accessorKey: 'oldest_due', cell: ({ getValue }) => fmtDate(getValue()) },
    { header: 'Amount due', accessorKey: 'due', meta: { className: 'text-right' }, cell: ({ getValue }) => <span className="tabular font-semibold text-destructive">{money(getValue())}</span> },
  ], []);
  return (
    <>
      <PageHeader title="Defaulter report" description="Students with unpaid invoices, largest dues first." actions={<Button variant="outline" disabled={!d?.items.length} onClick={() => downloadCsv('defaulters.csv', [['Name', 'Enrollment', 'Dept', 'Semester', 'Phone', 'Oldest due', 'Amount due'], ...d.items.map((r) => [r.full_name, r.enrollment_no, r.dept_code, r.semester, r.phone, r.oldest_due, r.due])])}><Download className="h-4 w-4" />Export page</Button>} />
      <div className="mb-4 grid gap-4 sm:grid-cols-2"><Stat label="Students with dues" value={num(d?.totals.students)} icon={Users} tone="warning" /><Stat label="Total outstanding" value={money(d?.totals.due)} icon={AlertCircle} tone="danger" /></div>
      <DataTable columns={cols} data={d?.items} loading={q.isLoading} searchable={false} manual page={page} pageCount={d?.items.length === 25 ? page + 1 : page} onPageChange={setPage} empty="No defaulters 🎉"
        toolbar={<div className="flex gap-2"><Select className="w-52" value={overdue} onChange={(e) => { setOverdue(e.target.value); setPage(1); }}><option value="1">Past due date only</option><option value="0">Any unpaid balance</option></Select><Select className="w-40" value={semester} onChange={(e) => { setSemester(e.target.value); setPage(1); }}><option value="">All semesters</option>{Array.from({ length: 8 }, (_, i) => <option key={i} value={i + 1}>Semester {i + 1}</option>)}</Select></div>} />
    </>
  );
}
