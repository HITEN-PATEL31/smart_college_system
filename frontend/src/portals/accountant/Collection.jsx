import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Printer, Search, UserRound } from 'lucide-react';
import { api } from '@/lib/api';
import { useSite } from '@/context/ThemeContext';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Badge } from '@/components/ui/badge';
import { PageHeader, EmptyState, Stat, Skeleton } from '@/components/ui/misc';
import { cn, fmtDate, fmtDateTime, money, newIdempotencyKey } from '@/lib/utils';

export default function Collection() {
  const toast = useToast(); const qc = useQueryClient(); const { site } = useSite();
  const [sp] = useSearchParams();
  const [q, setQ] = useState(sp.get('q') || ''); const [dq, setDq] = useState(q);
  const [student, setStudent] = useState(null);
  const [inv, setInv] = useState(null);
  const [f, setF] = useState({ amount: '', mode: 'cash', reference: '' });
  const [receipt, setReceipt] = useState(null);
  const key = useRef(newIdempotencyKey());
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 250); return () => clearTimeout(t); }, [q]);

  const results = useQuery({ queryKey: ['acc', 'students', dq], queryFn: () => api.get('/accountant/students', { q: dq }), enabled: dq.length >= 2 });
  const invoices = useQuery({ queryKey: ['acc', 'invoices', student?.id], queryFn: () => api.get(`/accountant/students/${student.id}/invoices`), enabled: !!student });

  const collect = useMutation({
    mutationFn: () => api.post('/accountant/collect', { invoiceId: inv.id, amount: +f.amount, mode: f.mode, ...(f.reference && { reference: f.reference }) }, { headers: { 'Idempotency-Key': key.current } }),
    onSuccess: (r) => { setReceipt({ ...r, student, invoice: inv, mode: f.mode }); setInv(null); key.current = newIdempotencyKey(); qc.invalidateQueries({ queryKey: ['acc'] }); },
    onError: (e) => { toast.error(e); if (e.status !== 409) key.current = newIdempotencyKey(); },
  });
  const out = inv ? inv.amount - inv.paid_amount : 0;
  const valid = inv && +f.amount > 0 && +f.amount <= out && Math.round(+f.amount * 100) === +f.amount * 100;

  return (
    <>
      <PageHeader title="Counter collection" description="Find a student, pick an invoice, take payment and print the receipt." />
      <div className="grid gap-4 lg:grid-cols-[360px_1fr]">
        <Card className="self-start">
          <CardHeader><CardTitle>Find student</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="relative"><Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" /><Input className="pl-8" autoFocus placeholder="Name or enrollment no." value={q} onChange={(e) => setQ(e.target.value)} /></div>
            <ul className="divide-y rounded-md border">
              {dq.length < 2 && <li className="p-3 text-xs text-muted-foreground">Type at least 2 characters</li>}
              {results.data?.length === 0 && <li className="p-3 text-xs text-muted-foreground">No student found</li>}
              {results.data?.map((s) => (
                <li key={s.id}><button onClick={() => setStudent(s)} className={cn('flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-muted/60', student?.id === s.id && 'bg-primary/10')}>
                  <div className="min-w-0"><p className="truncate text-sm font-medium">{s.full_name}</p><p className="font-mono text-[11px] text-muted-foreground">{s.enrollment_no} · {s.dept_code} S{s.semester}</p></div>
                  <Badge tone={s.outstanding > 0 ? 'warning' : 'success'}>{s.outstanding > 0 ? money(s.outstanding) : 'clear'}</Badge>
                </button></li>
              ))}
            </ul>
          </CardContent>
        </Card>

        <div className="space-y-4">
          {!student ? <EmptyState icon={UserRound} title="No student selected" hint="Search on the left to load their fee ledger." /> : invoices.isLoading ? <Skeleton className="h-64" /> : (
            <>
              <div className="grid gap-3 sm:grid-cols-3"><Stat label="Billed" value={money(invoices.data.summary.billed)} /><Stat label="Paid" value={money(invoices.data.summary.paid)} tone="success" /><Stat label="Outstanding" value={money(invoices.data.summary.outstanding)} tone={invoices.data.summary.outstanding ? 'warning' : 'success'} /></div>
              <Card>
                <CardHeader><CardTitle>{student.full_name} — invoices</CardTitle></CardHeader>
                <ul className="divide-y">
                  {invoices.data.invoices.map((i) => { const o = i.amount - i.paid_amount; return (
                    <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                      <div><p className="text-sm font-medium">{i.name}</p><p className="text-xs text-muted-foreground">Due {fmtDate(i.due_date)} · billed {money(i.amount)}</p></div>
                      <div className="flex items-center gap-3">{o > 0 ? <><span className="tabular text-sm font-semibold">{money(o)}</span><Button size="sm" onClick={() => { setInv(i); setF({ amount: String(o), mode: 'cash', reference: '' }); }}>Collect</Button></> : <Badge tone="success"><CheckCircle2 className="h-3 w-3" />Paid</Badge>}</div>
                    </li>); })}
                </ul>
              </Card>
            </>
          )}
        </div>
      </div>

      <Dialog open={!!inv} onClose={() => !collect.isPending && setInv(null)} title={`Collect — ${inv?.name}`} description={`${student?.full_name} · outstanding ${money(out)}`}
        footer={<><Button variant="outline" onClick={() => setInv(null)}>Cancel</Button><Button loading={collect.isPending} disabled={!valid} onClick={() => collect.mutate()}>Receive {money(+f.amount || 0)}</Button></>}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Amount (₹)" error={f.amount && !valid ? `1 – ${money(out)}, max 2 decimals` : undefined}>{(id) => <Input id={id} type="number" step="0.01" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} autoFocus />}</Field>
          <Field label="Mode"><Select value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}>{['cash', 'card', 'upi', 'cheque'].map((m) => <option key={m} value={m}>{m.toUpperCase()}</option>)}</Select></Field>
          <Field label="Reference / cheque no." className="sm:col-span-2"><Input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} maxLength={80} /></Field>
        </div>
      </Dialog>

      <Dialog open={!!receipt} onClose={() => setReceipt(null)} title="Payment received" footer={<><Button variant="outline" onClick={() => window.print()}><Printer className="h-4 w-4" />Print</Button><Button onClick={() => setReceipt(null)}>Done</Button></>}>
        {receipt && (
          <div className="space-y-3 text-center">
            <CheckCircle2 className="mx-auto h-10 w-10 text-success" />
            <p className="text-sm font-semibold">{site.branding.collegeName}</p>
            <p className="tabular text-3xl font-semibold">{money(receipt.amount)}</p>
            <dl className="mx-auto grid max-w-xs grid-cols-2 gap-y-1.5 text-left text-xs"><dt className="text-muted-foreground">Receipt</dt><dd className="font-mono">{receipt.receiptNo}</dd><dt className="text-muted-foreground">Student</dt><dd>{receipt.student.full_name}</dd><dt className="text-muted-foreground">Enrollment</dt><dd className="font-mono">{receipt.student.enrollment_no}</dd><dt className="text-muted-foreground">Fee</dt><dd>{receipt.invoice.name}</dd><dt className="text-muted-foreground">Mode</dt><dd className="uppercase">{receipt.mode}</dd><dt className="text-muted-foreground">Time</dt><dd>{fmtDateTime(receipt.at)}</dd></dl>
          </div>
        )}
      </Dialog>
    </>
  );
}
