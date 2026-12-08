import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Users } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { DataTable } from '@/components/ui/data-table';
import { Badge } from '@/components/ui/badge';
import { PageHeader } from '@/components/ui/misc';
import { fmtDate, money } from '@/lib/utils';

export default function FeeStructures() {
  const toast = useToast(); const qc = useQueryClient();
  const q = useQuery({ queryKey: ['acc', 'structures'], queryFn: () => api.get('/accountant/structures') });
  const depts = useQuery({ queryKey: ['acc', 'depts'], queryFn: () => api.get('/accountant/departments') });
  const blank = { name: '', deptId: '', semester: 1, amount: '', dueDate: '' };
  const [open, setOpen] = useState(false); const [f, setF] = useState(blank);
  const s = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const inv = () => qc.invalidateQueries({ queryKey: ['acc'] });
  const create = useMutation({ mutationFn: () => api.post('/accountant/structures', { name: f.name, deptId: +f.deptId, semester: +f.semester, amount: +f.amount, dueDate: f.dueDate }), onSuccess: () => { toast.success('Fee structure created'); setOpen(false); setF(blank); inv(); }, onError: (e) => toast.error(e.message, e.details?.map((d) => `${d.path}: ${d.message}`).join(' · ')) });
  const gen = useMutation({ mutationFn: (id) => api.post(`/accountant/structures/${id}/generate`), onSuccess: (r) => { toast.success(r.created ? `${r.created} invoice(s) generated` : 'Everyone is already billed'); inv(); }, onError: toast.error });

  const cols = useMemo(() => [
    { header: 'Fee', accessorKey: 'name', cell: ({ getValue }) => <span className="font-medium">{getValue()}</span> },
    { header: 'Class', id: 'c', accessorFn: (r) => `${r.dept_code} S${r.semester}`, cell: ({ getValue }) => <Badge tone="primary">{getValue()}</Badge> },
    { header: 'Amount', accessorKey: 'amount', cell: ({ getValue }) => <span className="tabular">{money(getValue())}</span> },
    { header: 'Due', accessorKey: 'due_date', cell: ({ getValue }) => fmtDate(getValue()) },
    { header: 'Invoices', accessorKey: 'invoices' },
    { header: 'Collected', accessorKey: 'collected', cell: ({ getValue }) => <span className="tabular text-success">{money(getValue())}</span> },
    { id: 'a', header: '', meta: { className: 'text-right' }, cell: ({ row: { original: r } }) => <Button size="sm" variant="soft" loading={gen.isPending && gen.variables === r.id} onClick={() => gen.mutate(r.id)}><Users className="h-3.5 w-3.5" />Bill students</Button> },
  ], [gen]);
  const allDepts = depts.data || [];
  return (
    <>
      <PageHeader title="Fee structures" description="Define fees per department & semester, then bill every enrolled student in one click." actions={<Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />New structure</Button>} />
      <DataTable columns={cols} data={q.data} loading={q.isLoading} />
      <Dialog open={open} onClose={() => setOpen(false)} title="New fee structure" footer={<Button loading={create.isPending} disabled={!f.name || !f.deptId || !f.amount || !f.dueDate} onClick={() => create.mutate()}>Create</Button>}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Fee name" className="sm:col-span-2"><Input value={f.name} onChange={s('name')} placeholder="Tuition Fee" /></Field>
          <Field label="Department"><Select value={f.deptId} onChange={s('deptId')}><option value="">Select…</option>{allDepts.map((d) => <option key={d.id} value={d.id}>{d.code}</option>)}</Select></Field>
          <Field label="Semester"><Input type="number" min={1} max={12} value={f.semester} onChange={s('semester')} /></Field>
          <Field label="Amount (₹)"><Input type="number" min={1} step="0.01" value={f.amount} onChange={s('amount')} /></Field>
          <Field label="Due date"><Input type="date" value={f.dueDate} onChange={s('dueDate')} /></Field>
        </div>
      </Dialog>
    </>
  );
}
