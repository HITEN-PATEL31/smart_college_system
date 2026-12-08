import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CalendarClock, CheckCircle2, Eye, Play, Plus, Trash2, TrendingUp } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Switch } from '@/components/ui/form';
import { Badge } from '@/components/ui/badge';
import { EmptyState, Skeleton, Stat } from '@/components/ui/misc';
import { fmtDate, money } from '@/lib/utils';

/** Yearly increments: everyone with a full year of service by the effective date gets their rank's % on basic, HRA and DA. */
export function Increments() {
  const toast = useToast(); const qc = useQueryClient();
  const q = useQuery({ queryKey: ['pay', 'incr'], queryFn: () => api.get('/payroll/increments') });
  const nextYear = new Date().getFullYear() + 1;
  const blank = { name: `Annual Increment ${nextYear}`, effectiveDate: `${nextYear}-04-01`, autoApply: true };
  const [open, setOpen] = useState(false); const [f, setF] = useState(blank); const [prev, setPrev] = useState(null);
  const inv = () => qc.invalidateQueries({ queryKey: ['pay'] });
  const create = useMutation({ mutationFn: () => api.post('/payroll/increments', f), onSuccess: () => { setOpen(false); inv(); toast.success('Increment cycle scheduled'); }, onError: (e) => toast.error(e.message, e.code === 'DUPLICATE' ? 'A cycle with that name exists' : undefined) });
  const rm = useMutation({ mutationFn: (id) => api.del(`/payroll/increments/${id}`), onSuccess: inv, onError: toast.error });
  const look = useMutation({ mutationFn: (id) => api.get(`/payroll/increments/${id}/preview`), onSuccess: setPrev, onError: toast.error });
  const apply = useMutation({ mutationFn: (id) => api.post(`/payroll/increments/${id}/apply`, { confirm: true }), onSuccess: (r) => { setPrev(null); inv(); toast.success(r.alreadyApplied ? 'Already applied' : `Increment applied to ${r.summary.staff} staff`, r.summary?.monthlyIncrease ? `Monthly payroll rises by ${money(r.summary.monthlyIncrease)}` : undefined); }, onError: toast.error });
  const today = new Date().toISOString().slice(0, 10);

  return (
    <Card>
      <CardHeader><div><CardTitle>Yearly increments</CardTitle><CardDescription>Schedule the annual increment (e.g. every 1 April). On that date — automatically, or when you apply it — every active staff member with a full year of service gets their rank's increment %. Apply it before generating that month's payroll.</CardDescription></div><Button onClick={() => { setF(blank); setOpen(true); }}><Plus className="h-4 w-4" />Schedule cycle</Button></CardHeader>
      {q.isLoading ? <CardContent><Skeleton className="h-32" /></CardContent> : !q.data.length ? <CardContent><EmptyState icon={TrendingUp} title="No increment cycle yet" hint="Schedule one so salaries grow year by year." /></CardContent> : (
        <ul className="divide-y">{q.data.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div><p className="flex items-center gap-2 font-medium">{c.name} {c.status === 'applied' ? <Badge tone="success"><CheckCircle2 className="h-3 w-3" />applied</Badge> : <Badge tone={c.effective_date <= today && c.auto_apply ? 'warning' : 'primary'}>{c.effective_date <= today && c.auto_apply ? 'due — applies soon' : 'scheduled'}</Badge>}</p>
              <p className="text-xs text-muted-foreground">Effective {fmtDate(c.effective_date)} · {c.auto_apply ? 'automatic' : 'manual'}{c.summary ? ` · ${c.summary.staff} staff, +${money(c.summary.monthlyIncrease)}/month` : ''}</p></div>
            {c.status === 'scheduled' && <div className="flex gap-2"><Button size="sm" variant="outline" loading={look.isPending && look.variables === c.id} onClick={() => look.mutate(c.id)}><Eye className="h-3.5 w-3.5" />Preview & apply</Button><Button size="icon" variant="ghost" aria-label="Delete" onClick={() => confirm(`Delete ${c.name}?`) && rm.mutate(c.id)}><Trash2 className="h-4 w-4 text-destructive" /></Button></div>}
          </li>))}</ul>)}

      <Dialog open={open} onClose={() => setOpen(false)} title="Schedule increment cycle" footer={<Button loading={create.isPending} disabled={!f.name || !f.effectiveDate} onClick={() => create.mutate()}>Schedule</Button>}>
        <div className="space-y-4">
          <Field label="Name"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Effective date" hint="Staff need a full year of service by this date"><Input type="date" value={f.effectiveDate} onChange={(e) => setF({ ...f, effectiveDate: e.target.value })} /></Field>
          <div className="flex items-center justify-between rounded-lg border p-3"><div><p className="text-sm font-medium">Apply automatically on the date</p><p className="text-xs text-muted-foreground">Checked hourly; otherwise you apply it by hand</p></div><Switch checked={f.autoApply} onChange={(v) => setF({ ...f, autoApply: v })} label="Auto apply" /></div>
        </div>
      </Dialog>

      <Dialog open={!!prev} onClose={() => !apply.isPending && setPrev(null)} className="max-w-3xl" title={`Apply “${prev?.cycle.name}”`} description="Nothing has changed yet. Review the new salaries, then confirm."
        footer={<><Button variant="outline" onClick={() => setPrev(null)}>Cancel</Button><Button variant="accent" loading={apply.isPending} disabled={!prev?.count} onClick={() => apply.mutate(prev.cycle.id)}><Play className="h-4 w-4" />Confirm & apply</Button></>}>
        {prev && (<div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2"><Stat label="Staff receiving an increment" value={prev.count} icon={TrendingUp} /><Stat label="Monthly payroll increase" value={money(prev.monthlyIncrease)} icon={CalendarClock} tone="accent" /></div>
          <p className="flex items-start gap-2 rounded-md bg-warning/10 px-3 py-2 text-xs text-warning"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />Salaries change permanently (each change is logged in the staff member's history). Payslips already generated are not altered. Staff with less than one full year of service are skipped.</p>
          <div className="max-h-72 overflow-y-auto rounded-lg border scroll-thin"><table className="w-full text-xs"><thead className="sticky top-0 bg-muted/80 text-left text-muted-foreground"><tr><th className="px-3 py-1.5">Staff</th><th className="px-3 py-1.5">Years</th><th className="px-3 py-1.5 text-right">Basic now</th><th className="px-3 py-1.5 text-right">New basic</th><th className="px-3 py-1.5 text-right">Net / month</th></tr></thead>
            <tbody className="divide-y">{prev.staff.map((x) => <tr key={x.id}><td className="px-3 py-1.5"><p className="font-medium">{x.fullName}</p><p className="text-muted-foreground">{x.rankName} · +{x.percent}%</p></td><td className="tabular px-3 py-1.5">{x.years}</td><td className="tabular px-3 py-1.5 text-right">{money(x.before.basic)}</td><td className="tabular px-3 py-1.5 text-right font-medium text-success">{money(x.after.basic)}</td><td className="tabular px-3 py-1.5 text-right">{money(x.oldNet)} → {money(x.newNet)}</td></tr>)}</tbody></table></div>
        </div>)}
      </Dialog>
    </Card>
  );
}
