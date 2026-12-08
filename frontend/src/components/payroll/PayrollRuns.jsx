import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Banknote, CheckCircle2, Eye, FilePlus2, Pencil, Wallet } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea, Switch } from '@/components/ui/form';
import { DataTable } from '@/components/ui/data-table';
import { Badge } from '@/components/ui/badge';
import { EmptyState, Progress, Skeleton, Stat } from '@/components/ui/misc';
import { PayslipDialog } from './PayslipDialog';
import { money, newIdempotencyKey } from '@/lib/utils';
import { MODES, monthLabel } from '@/lib/payroll';

const thisMonth = () => new Date().toISOString().slice(0, 7);

/** Monthly payroll. role 'accountant' may pay; role 'admin' may adjust payslips — the server enforces both. */
export function PayrollRuns({ role }) {
  const toast = useToast(); const qc = useQueryClient();
  const runs = useQuery({ queryKey: ['pay', 'runs'], queryFn: () => api.get('/payroll/runs') });
  const [runId, setRunId] = useState(null);
  const [month, setMonth] = useState(thisMonth());
  const [view, setView] = useState(null); const [pay, setPay] = useState(null); const [adj, setAdj] = useState(null); const [bulk, setBulk] = useState(false);
  const [f, setF] = useState({ mode: 'bank_transfer', reference: '' });
  const keyRef = useState(() => ({ k: newIdempotencyKey() }))[0];
  const current = runId ?? runs.data?.[0]?.id;
  const detail = useQuery({ queryKey: ['pay', 'run', current], queryFn: () => api.get(`/payroll/runs/${current}`), enabled: !!current });
  const inv = () => qc.invalidateQueries({ queryKey: ['pay'] });
  const fail = (e) => toast.error(e.message, e.details?.map((d) => d.message).join(' · '));

  const create = useMutation({ mutationFn: () => api.post('/payroll/runs', { month }), onSuccess: (r) => { toast.success(`Payroll for ${monthLabel(r.month)} created — ${r.payslips} payslips`, r.missingStructure.length ? `${r.missingStructure.length} professor(s) have no salary set and were skipped: ${r.missingStructure.map((m) => m.fullName).join(', ')}` : undefined); setRunId(r.id); inv(); }, onError: fail });
  const payOne = useMutation({ mutationFn: () => api.post(`/payroll/payslips/${pay.id}/pay`, { mode: f.mode, ...(f.reference && { reference: f.reference }) }, { headers: { 'Idempotency-Key': keyRef.k } }), onSuccess: () => { toast.success('Salary marked as paid'); setPay(null); keyRef.k = newIdempotencyKey(); inv(); }, onError: (e) => { fail(e); if (e.status !== 409) keyRef.k = newIdempotencyKey(); } });
  const payAll = useMutation({ mutationFn: () => api.post(`/payroll/runs/${current}/pay-all`, { mode: f.mode, ...(f.reference && { reference: f.reference }) }), onSuccess: (r) => { toast.success(`${r.paid} salaries paid — ${money(r.total)}`); setBulk(false); inv(); }, onError: fail });
  const adjust = useMutation({ mutationFn: () => api.patch(`/payroll/payslips/${adj.id}`, { lopDays: +adj.lopDays || 0, bonus: +adj.bonus || 0, adhocDeduction: +adj.adhocDeduction || 0, note: adj.note || null, recalculate: adj.recalculate, reason: adj.reason }), onSuccess: () => { toast.success('Payslip updated'); setAdj(null); inv(); }, onError: fail });

  const run = detail.data?.run; const slips = detail.data?.payslips || [];
  const pending = slips.filter((s) => s.status === 'pending');
  const cols = useMemo(() => [
    { header: 'Professor', accessorKey: 'full_name', cell: ({ row: { original: s } }) => <div><p className="font-medium">{s.full_name}</p><p className="text-[11px] text-muted-foreground">{s.dept_code} · {s.rank_name || '—'}</p></div> },
    { header: 'Gross', accessorKey: 'gross', cell: ({ getValue }) => <span className="tabular">{money(getValue())}</span> },
    { header: 'Deductions', accessorKey: 'deductions', cell: ({ getValue }) => <span className="tabular text-muted-foreground">{money(getValue())}</span> },
    { header: 'Net pay', accessorKey: 'net', cell: ({ getValue }) => <span className="tabular font-semibold">{money(getValue())}</span> },
    { header: 'Status', accessorKey: 'status', cell: ({ row: { original: s } }) => s.status === 'paid' ? <Badge tone="success"><CheckCircle2 className="h-3 w-3" />paid</Badge> : <Badge tone="warning">pending</Badge> },
    { id: 'a', header: '', meta: { className: 'text-right' }, enableSorting: false, cell: ({ row: { original: s } }) => (
      <div className="flex justify-end gap-1">
        <Button size="sm" variant="ghost" aria-label="View payslip" onClick={() => setView(s)}><Eye className="h-3.5 w-3.5" /></Button>
        {role === 'admin' && s.status === 'pending' && <Button size="sm" variant="soft" onClick={() => setAdj({ id: s.id, name: s.full_name, lopDays: s.lop_days, bonus: s.bonus, adhocDeduction: s.adhoc_deduction, note: s.note || '', recalculate: false, reason: '' })}><Pencil className="h-3.5 w-3.5" />Adjust</Button>}
        {role === 'accountant' && s.status === 'pending' && <Button size="sm" onClick={() => { setPay(s); setF({ mode: 'bank_transfer', reference: '' }); }}><Banknote className="h-3.5 w-3.5" />Pay</Button>}
      </div>) },
  ], [role]);

  return (
    <div className="space-y-4">
      <Card><CardContent className="flex flex-wrap items-end gap-3">
        <Field label="Month"><Input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="w-44" /></Field>
        <Button onClick={() => create.mutate()} loading={create.isPending} disabled={!month}><FilePlus2 className="h-4 w-4" />Generate payroll</Button>
        <p className="text-xs text-muted-foreground">Creates a payslip for every active professor from their current salary. One run per month.</p>
        {runs.data?.length > 0 && <Select className="ml-auto w-52" value={current ?? ''} onChange={(e) => setRunId(Number(e.target.value))} aria-label="Payroll month">{runs.data.map((r) => <option key={r.id} value={r.id}>{monthLabel(r.month)} · {r.status}</option>)}</Select>}
      </CardContent></Card>

      {runs.isLoading ? <Skeleton className="h-64" /> : !runs.data.length ? <EmptyState icon={Wallet} title="No payroll yet" hint="Pick a month and generate payroll." /> : !run ? <Skeleton className="h-64" /> : (<>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Stat label={`Payroll — ${monthLabel(run.month)}`} value={run.status === 'closed' ? 'Closed' : 'Open'} icon={Wallet} tone={run.status === 'closed' ? 'success' : 'warning'} hint={`${run.paid}/${run.slips} salaries paid`} />
          <Stat label="Total gross" value={money(run.total_gross)} icon={Banknote} /><Stat label="Total net payable" value={money(run.total_net)} icon={Banknote} tone="accent" /><Stat label="Paid so far" value={money(run.paid_net)} icon={CheckCircle2} tone="success" hint={`Remaining ${money(run.total_net - run.paid_net)}`} />
        </div>
        <Progress value={run.slips ? (run.paid / run.slips) * 100 : 0} tone="success" />
        <DataTable columns={cols} data={slips} loading={detail.isLoading} pageSize={12} searchPlaceholder="Find professor…"
          toolbar={role === 'accountant' && pending.length > 0 ? <Button variant="accent" onClick={() => { setBulk(true); setF({ mode: 'bank_transfer', reference: '' }); }}><Banknote className="h-4 w-4" />Pay all {pending.length} pending</Button> : null} />
      </>)}

      <PayslipDialog slip={view} onClose={() => setView(null)} />

      <Dialog open={!!pay} onClose={() => setPay(null)} title={`Pay ${pay?.full_name}`} description={`${monthLabel(pay?.month)} · net ${money(pay?.net)}`}
        footer={<><Button variant="outline" onClick={() => setPay(null)}>Cancel</Button><Button loading={payOne.isPending} onClick={() => payOne.mutate()}>Confirm payment of {money(pay?.net)}</Button></>}>
        <PayFields f={f} setF={setF} />
      </Dialog>
      <Dialog open={bulk} onClose={() => setBulk(false)} title="Pay all pending salaries" description={`${pending.length} salaries · ${money(pending.reduce((a, s) => a + s.net, 0))}`}
        footer={<><Button variant="outline" onClick={() => setBulk(false)}>Cancel</Button><Button loading={payAll.isPending} onClick={() => payAll.mutate()}>Pay {pending.length} salaries</Button></>}>
        <PayFields f={f} setF={setF} />
      </Dialog>

      <Dialog open={!!adj} onClose={() => setAdj(null)} title={`Adjust payslip — ${adj?.name}`} description="Only pending payslips can be changed. Every change is logged with your reason."
        footer={<><Button variant="outline" onClick={() => setAdj(null)}>Cancel</Button><Button loading={adjust.isPending} disabled={(adj?.reason || '').trim().length < 5} onClick={() => adjust.mutate()}>Save adjustment</Button></>}>
        {adj && <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Unpaid leave (days)"><Input type="number" min={0} max={31} step={0.5} value={adj.lopDays} onChange={(e) => setAdj({ ...adj, lopDays: e.target.value })} /></Field>
          <Field label="Bonus (₹)"><Input type="number" min={0} value={adj.bonus} onChange={(e) => setAdj({ ...adj, bonus: e.target.value })} /></Field>
          <Field label="Extra deduction (₹)"><Input type="number" min={0} value={adj.adhocDeduction} onChange={(e) => setAdj({ ...adj, adhocDeduction: e.target.value })} /></Field>
          <Field label="Note on payslip"><Input value={adj.note} maxLength={200} onChange={(e) => setAdj({ ...adj, note: e.target.value })} /></Field>
          <div className="flex items-center justify-between rounded-lg border p-3 sm:col-span-2"><div><p className="text-sm font-medium">Pull the current salary structure</p><p className="text-xs text-muted-foreground">Use after a salary change made since this payroll was generated</p></div><Switch checked={adj.recalculate} onChange={(v) => setAdj({ ...adj, recalculate: v })} label="Recalculate" /></div>
          <Field label="Reason (required)" className="sm:col-span-2"><Textarea value={adj.reason} onChange={(e) => setAdj({ ...adj, reason: e.target.value })} placeholder="e.g. 2 days leave without pay approved by HOD" /></Field>
        </div>}
      </Dialog>
    </div>
  );
}

function PayFields({ f, setF }) {
  return (<div className="grid gap-4 sm:grid-cols-2">
    <Field label="Payment mode"><Select value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}>{Object.entries(MODES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
    <Field label="Reference (UTR / cheque no.)"><Input value={f.reference} maxLength={80} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
    <p className="text-xs text-muted-foreground sm:col-span-2">Marking as paid records that you transferred the money. It cannot be undone.</p>
  </div>);
}
