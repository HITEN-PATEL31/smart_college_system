import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Eye, Landmark, Wallet } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { EmptyState, PageHeader, Skeleton, Stat } from '@/components/ui/misc';
import { PayslipDialog } from '@/components/payroll/PayslipDialog';
import { RankBadge } from '@/components/payroll/StaffSalaries';
import { fmtDate, fmtDateTime, money } from '@/lib/utils';
import { monthLabel } from '@/lib/payroll';

/** A professor sees only their own pay — the API has no way to ask for anyone else's. */
export default function MySalary() {
  const q = useQuery({ queryKey: ['pay', 'me'], queryFn: () => api.get('/payroll/me') });
  const [view, setView] = useState(null);
  if (q.isLoading) return <Skeleton className="h-96" />;
  const d = q.data; const s = d.structure;
  return (<>
    <PageHeader title="My salary" description={`Joined ${d.joiningDate ? fmtDate(d.joiningDate) : '—'} · ${d.yearsOfService} year${d.yearsOfService === 1 ? '' : 's'} of service · ${d.seniority}`} actions={<RankBadge rank={d.rank} />} />
    {!s ? <EmptyState icon={Landmark} title="Your salary has not been set yet" hint="The administrator will set it; payslips appear here after the monthly payroll." /> : (<>
      <div className="mb-4 grid gap-4 sm:grid-cols-3"><Stat label="Gross / month" value={money(s.gross)} icon={Wallet} /><Stat label="Deductions" value={money(s.deductions)} tone="warning" icon={Landmark} /><Stat label="Net / month" value={money(s.net)} tone="success" icon={Wallet} /></div>
      <Card className="mb-4"><CardHeader><CardTitle>Current structure</CardTitle></CardHeader><CardContent><dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
        {[['Basic', s.basic], ['HRA', s.hra], ['DA', s.da], ['Other allowance', s.otherAllowance], [`PF (${s.pfPercent}%)`, s.pf], [`Tax (${s.taxPercent}%)`, s.tax], ['Other deduction', s.otherDeduction]].map(([k, v]) => <div key={k}><dt className="text-[11px] uppercase tracking-wide text-muted-foreground">{k}</dt><dd className="tabular font-medium">{money(v)}</dd></div>)}
      </dl></CardContent></Card></>)}
    <Card><CardHeader><CardTitle>Payslips</CardTitle></CardHeader>
      {!d.payslips.length ? <CardContent><EmptyState title="No payslips yet" /></CardContent> : (
        <ul className="divide-y">{d.payslips.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"><div><p className="font-medium">{monthLabel(p.month)}</p><p className="text-xs text-muted-foreground">{p.status === 'paid' ? `Paid ${fmtDateTime(p.paid_at)}` : 'Awaiting payment'}</p></div>
            <div className="flex items-center gap-3"><span className="tabular font-semibold">{money(p.net)}</span><Badge tone={p.status === 'paid' ? 'success' : 'warning'}>{p.status}</Badge><Button size="sm" variant="outline" onClick={() => setView(p)}><Eye className="h-3.5 w-3.5" />View</Button></div></li>))}</ul>)}
    </Card>
    <PayslipDialog slip={view} onClose={() => setView(null)} />
  </>);
}
