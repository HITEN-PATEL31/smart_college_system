import { useRef, useState } from 'react';
import { useSite } from '@/context/ThemeContext';
import { useAuth } from '@/context/AuthContext';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CreditCard, Receipt, Wallet } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/form';
import { Badge } from '@/components/ui/badge';
import { PageHeader, Progress, Skeleton, Stat, EmptyState } from '@/components/ui/misc';
import { fmtDate, fmtDateTime, money, newIdempotencyKey } from '@/lib/utils';

let checkoutLoading = null;
const loadCheckout = () => {
  if (window.Razorpay) return Promise.resolve();
  checkoutLoading ??= new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = 'https://checkout.razorpay.com/v1/checkout.js';
    el.onload = resolve; el.onerror = () => { checkoutLoading = null; reject(new Error('Could not load the payment window. Check your connection.')); };
    document.head.appendChild(el);
  });
  return checkoutLoading;
};

export default function Fees() {
  const toast = useToast(); const qc = useQueryClient();
  const q = useQuery({ queryKey: ['stu', 'fees'], queryFn: () => api.get('/student/fees') });
  const [inv, setInv] = useState(null); const [amt, setAmt] = useState(''); const [done, setDone] = useState(null);
  const key = useRef(newIdempotencyKey()); // one key per payment attempt → a double click can never pay twice

  const { site } = useSite(); const { user } = useAuth();
  const [test, setTest] = useState(null); // order waiting at the built-in TEST gateway
  const finish = (r) => { setDone(r); setInv(null); setTest(null); key.current = newIdempotencyKey(); qc.invalidateQueries({ queryKey: ['stu', 'fees'] }); };

  const verify = useMutation({
    mutationFn: (b) => api.post('/student/payments/verify', b),
    onSuccess: finish, onError: (e) => toast.error(e),
  });
  const complete = useMutation({
    mutationFn: ({ id, outcome }) => api.post(`/student/payments/mock/${id}/complete`, { outcome }),
    onSuccess: finish, onError: (e) => { setTest(null); if (e.code !== 'PAYMENT_CANCELLED') toast.error(e); else toast.info('Payment cancelled', 'You were not charged.'); },
  });

  /** 1) create a gateway order  2) pay at the gateway  3) the server verifies the signature and credits the invoice */
  const pay = useMutation({
    mutationFn: () => api.post(`/student/fees/${inv.id}/orders`, { amount: +amt }, { headers: { 'Idempotency-Key': key.current } }),
    onSuccess: async (o) => {
      if (o.provider === 'mock') { setTest(o); return; }
      try {
        await loadCheckout();
        const rz = new window.Razorpay({
          key: o.keyId, order_id: o.providerOrderId, amount: Math.round(o.amount * 100), currency: o.currency,
          name: site.branding.collegeName, description: inv.name, prefill: { name: user.fullName },
          theme: { color: site.theme.primary },
          handler: (resp) => verify.mutate({ orderId: o.orderId, paymentId: resp.razorpay_payment_id, signature: resp.razorpay_signature }),
          modal: { ondismiss: () => { key.current = newIdempotencyKey(); } },
        });
        rz.on('payment.failed', (r) => toast.error('Payment failed', r.error?.description));
        rz.open();
      } catch (e) { toast.error(e.message || 'Could not open the payment window'); }
    },
    onError: (e) => { toast.error(e); if (e.status !== 409) key.current = newIdempotencyKey(); },
  });
  if (q.isLoading) return <Skeleton className="h-96" />;
  const { summary, invoices } = q.data;
  const valid = inv && +amt > 0 && +amt <= inv.outstanding && Math.round(+amt * 100) === +amt * 100;

  return (
    <>
      <PageHeader title="Fee portal" description="Pay online in full or in part. Receipts are issued instantly." />
      <div className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Total billed" value={money(summary.billed)} icon={Receipt} /><Stat label="Paid" value={money(summary.paid)} icon={CheckCircle2} tone="success" />
        <Stat label="Outstanding" value={money(summary.outstanding)} icon={Wallet} tone={summary.outstanding ? 'warning' : 'success'} /><Stat label="Overdue" value={money(summary.overdue)} icon={CreditCard} tone={summary.overdue ? 'danger' : 'success'} />
      </div>
      {invoices.length === 0 ? <EmptyState icon={Receipt} title="No fees billed yet" /> : (
        <div className="space-y-3">
          {invoices.map((i) => (
            <Card key={i.id}>
              <CardContent className="space-y-3">
                <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                  <div className="min-w-[160px] flex-1"><p className="font-medium">{i.name}</p><p className="text-xs text-muted-foreground">Due {fmtDate(i.due_date)}</p></div>
                  <div className="w-48"><div className="mb-1 flex justify-between text-xs"><span className="tabular">{money(i.paid_amount)}</span><span className="tabular text-muted-foreground">{money(i.amount)}</span></div><Progress value={(i.paid_amount / i.amount) * 100} tone={i.outstanding === 0 ? 'success' : i.overdue ? 'danger' : 'primary'} /></div>
                  {i.outstanding === 0 ? <Badge tone="success">Paid</Badge> : <><Badge tone={i.overdue ? 'danger' : 'warning'}>{i.overdue ? 'Overdue' : 'Due'} {money(i.outstanding)}</Badge><Button onClick={() => { setInv(i); setAmt(String(i.outstanding)); }}><CreditCard className="h-4 w-4" />Pay</Button></>}
                </div>
                {i.payments.length > 0 && (
                  <ul className="divide-y rounded-md border text-xs">
                    {i.payments.map((p) => <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5"><span className="font-mono">{p.receiptNo}</span><span className="text-muted-foreground">{fmtDateTime(p.at)} · {p.mode}</span><span className="flex items-center gap-2"><b className="tabular">{money(p.amount)}</b><Badge tone={p.verified ? 'success' : 'neutral'}>{p.verified ? 'verified' : 'awaiting verification'}</Badge></span></li>)}
                  </ul>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Dialog open={!!inv} onClose={() => !pay.isPending && setInv(null)} title={`Pay — ${inv?.name}`} description={`Outstanding ${money(inv?.outstanding)}`}
        footer={<><Button variant="outline" disabled={pay.isPending} onClick={() => setInv(null)}>Cancel</Button><Button loading={pay.isPending} disabled={!valid} onClick={() => pay.mutate()}>Pay {money(+amt || 0)}</Button></>}>
        <Field label="Amount (₹)" hint="Partial payments are allowed" error={amt && !valid ? `Enter an amount up to ${money(inv?.outstanding)} (max 2 decimals)` : undefined}>{(id) => <Input id={id} type="number" min={1} step="0.01" value={amt} onChange={(e) => setAmt(e.target.value)} autoFocus />}</Field>
        <p className="mt-3 rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">You will be taken to the secure payment window (UPI, cards, net banking). Your invoice is updated only after the payment is confirmed by the gateway.</p>
      </Dialog>
      <Dialog open={!!test} onClose={() => !complete.isPending && setTest(null)} title="Test payment gateway" description="Development mode — no real money moves."
        footer={<><Button variant="outline" disabled={complete.isPending} onClick={() => complete.mutate({ id: test.orderId, outcome: 'failure' })}>Cancel payment</Button><Button loading={complete.isPending} onClick={() => complete.mutate({ id: test.orderId, outcome: 'success' })}>Simulate successful payment</Button></>}>
        <div className="space-y-1 text-center"><p className="text-xs text-muted-foreground">Amount</p><p className="tabular text-3xl font-semibold">{money(test?.amount)}</p><p className="font-mono text-[11px] text-muted-foreground">{test?.providerOrderId}</p></div>
      </Dialog>
      <Dialog open={!!done} onClose={() => setDone(null)} title="Payment successful" footer={<Button onClick={() => setDone(null)}>Done</Button>}>
        <div className="flex flex-col items-center gap-2 py-4 text-center"><CheckCircle2 className="h-12 w-12 text-success" /><p className="text-2xl font-semibold tabular">{money(done?.amount)}</p><p className="text-xs text-muted-foreground">Receipt number</p><p className="rounded-md bg-muted px-3 py-1 font-mono text-sm">{done?.receiptNo}</p></div>
      </Dialog>
    </>
  );
}
