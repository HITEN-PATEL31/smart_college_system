import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, Search, ShieldCheck, ShieldX } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input, Switch } from '@/components/ui/form';
import { DataTable } from '@/components/ui/data-table';
import { Badge } from '@/components/ui/badge';
import { PageHeader } from '@/components/ui/misc';
import { fmtDateTime, money } from '@/lib/utils';

function Lookup() {
  const [no, setNo] = useState(''); const [res, setRes] = useState(null); const [busy, setBusy] = useState(false);
  const run = async (e) => {
    e.preventDefault(); setBusy(true);
    try { setRes({ ok: true, ...(await api.get(`/accountant/receipts/lookup/${encodeURIComponent(no.trim().toUpperCase())}`)) }); } catch (err) { setRes({ ok: false, message: err.status === 404 ? 'No receipt with that number — it may be forged.' : err.message }); } finally { setBusy(false); }
  };
  return (
    <Card className="mb-4"><CardContent className="space-y-3">
      <form onSubmit={run} className="flex flex-wrap items-center gap-2"><ShieldCheck className="h-4 w-4 text-primary" /><span className="text-sm font-medium">Verify a receipt</span><Input className="max-w-xs font-mono" placeholder="RCP-202611-100001" value={no} onChange={(e) => setNo(e.target.value)} /><Button type="submit" loading={busy} disabled={!no.trim()}>Check authenticity</Button></form>
      {res && (res.ok ? (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-1 rounded-md bg-success/10 px-3 py-2 text-sm"><span className="flex items-center gap-1.5 font-medium text-success"><BadgeCheck className="h-4 w-4" />Genuine receipt</span><span>{res.full_name} <span className="font-mono text-xs text-muted-foreground">({res.enrollment_no})</span></span><span>{res.fee_name}</span><b className="tabular">{money(res.amount)}</b><span className="text-xs text-muted-foreground">{fmtDateTime(res.created_at)}</span><Badge tone={res.verified ? 'success' : 'warning'}>{res.verified ? 'verified' : 'unverified'}</Badge></div>
      ) : <div className="flex items-center gap-2 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"><ShieldX className="h-4 w-4" />{res.message}</div>)}
    </CardContent></Card>
  );
}

function Refunds() {
  const q = useQuery({ queryKey: ['acc', 'refunds'], queryFn: () => api.get('/accountant/orders/problems') });
  if (!q.data?.length) return null;
  return (
    <Card className="mb-4 border-warning/50 bg-warning/5"><CardContent className="space-y-2">
      <p className="flex items-center gap-2 text-sm font-medium text-warning"><ShieldX className="h-4 w-4" />{q.data.length} online payment(s) need a refund — the invoice was settled elsewhere while the student was paying</p>
      <ul className="divide-y rounded-md border bg-card text-xs">{q.data.map((o) => <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"><span>{o.full_name} <span className="font-mono text-muted-foreground">({o.enrollment_no})</span></span><span className="font-mono">{o.provider_payment_id}</span><b className="tabular">{money(o.amount)}</b></li>)}</ul>
      <p className="text-xs text-muted-foreground">Refund these from the gateway dashboard using the payment id.</p>
    </CardContent></Card>
  );
}

export default function Receipts() {
  const toast = useToast(); const qc = useQueryClient();
  const [q, setQ] = useState(''); const [dq, setDq] = useState(''); const [unver, setUnver] = useState(true); const [page, setPage] = useState(1);
  useEffect(() => { const t = setTimeout(() => { setDq(q.trim()); setPage(1); }, 300); return () => clearTimeout(t); }, [q]);
  const list = useQuery({ queryKey: ['acc', 'receipts', dq, unver, page], queryFn: () => api.get('/accountant/receipts', { q: dq, unverified: unver ? '1' : '0', page, pageSize: 25 }), placeholderData: (p) => p });
  const verify = useMutation({ mutationFn: (id) => api.post(`/accountant/receipts/${id}/verify`), onSuccess: () => { toast.success('Receipt verified'); qc.invalidateQueries({ queryKey: ['acc', 'receipts'] }); }, onError: toast.error });
  const cols = useMemo(() => [
    { header: 'Receipt', accessorKey: 'receipt_no', cell: ({ getValue }) => <span className="font-mono text-xs">{getValue()}</span> },
    { header: 'Student', accessorKey: 'full_name', cell: ({ row: { original: r } }) => <div><p className="font-medium">{r.full_name}</p><p className="font-mono text-[11px] text-muted-foreground">{r.enrollment_no}</p></div> },
    { header: 'Fee', accessorKey: 'fee_name' },
    { header: 'Mode', accessorKey: 'mode', cell: ({ getValue }) => <Badge className="uppercase">{getValue()}</Badge> },
    { header: 'Amount', accessorKey: 'amount', cell: ({ getValue }) => <span className="tabular font-semibold">{money(getValue())}</span> },
    { header: 'When', accessorKey: 'created_at', cell: ({ getValue }) => <span className="text-xs text-muted-foreground">{fmtDateTime(getValue())}</span> },
    { id: 'a', header: '', meta: { className: 'text-right' }, cell: ({ row: { original: r } }) => r.verified ? <Badge tone="success">verified</Badge> : <Button size="sm" variant="soft" onClick={() => verify.mutate(r.id)}><BadgeCheck className="h-3.5 w-3.5" />Verify</Button> },
  ], [verify]);
  return (
    <>
      <PageHeader title="Receipt verification" description="Approve online & counter payments after reconciling with the bank, and check receipt authenticity." />
      <Refunds />
      <Lookup />
      <DataTable columns={cols} data={list.data?.items} loading={list.isLoading} searchable={false} manual page={page} pageCount={list.data?.items.length === 25 ? page + 1 : page} onPageChange={setPage} empty={unver ? 'Everything is verified 🎉' : 'No receipts found'}
        toolbar={<div className="flex flex-wrap items-center gap-3"><div className="relative"><Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" /><Input className="w-60 pl-8" placeholder="Receipt, name or enrollment" value={q} onChange={(e) => setQ(e.target.value)} /></div><label className="flex items-center gap-2 text-xs"><Switch checked={unver} onChange={(v) => { setUnver(v); setPage(1); }} label="Only unverified" />Only unverified</label></div>} />
    </>
  );
}
