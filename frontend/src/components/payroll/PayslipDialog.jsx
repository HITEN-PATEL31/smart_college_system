import { Printer } from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useSite } from '@/context/ThemeContext';
import { fmtDateTime, money } from '@/lib/utils';
import { MODES, monthLabel } from '@/lib/payroll';

const Row = ({ k, v, strong, minus }) => (<tr className={strong ? 'border-t font-semibold' : ''}><td className="py-1 pr-4">{k}</td><td className="tabular py-1 text-right">{minus && v ? '− ' : ''}{money(v)}</td></tr>);

/** Printable payslip (browser print → PDF). `slip` is a row from the payslips API. */
export function PayslipDialog({ slip, onClose }) {
  const { site } = useSite();
  if (!slip) return null;
  const lop = slip.lop_days ? Math.round(((slip.basic + slip.hra + slip.da + slip.other_allowance) * slip.lop_days) / 30) : 0;
  return (
    <Dialog open onClose={onClose} title={`Payslip — ${monthLabel(slip.month)}`} className="max-w-xl"
      footer={<><Button variant="outline" onClick={() => window.print()}><Printer className="h-4 w-4" />Print</Button><Button onClick={onClose}>Close</Button></>}>
      <div className="space-y-4 text-sm">
        <div className="flex items-start justify-between"><div><p className="font-semibold">{site.branding.collegeName}</p><p className="text-xs text-muted-foreground">Salary statement</p></div><Badge tone={slip.status === 'paid' ? 'success' : 'warning'}>{slip.status}</Badge></div>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-1 rounded-lg bg-muted/50 p-3 text-xs"><dt className="text-muted-foreground">Name</dt><dd>{slip.full_name}</dd><dt className="text-muted-foreground">Employee ID</dt><dd className="font-mono">{slip.login_id}</dd><dt className="text-muted-foreground">Department</dt><dd>{slip.dept_code}</dd><dt className="text-muted-foreground">Designation</dt><dd>{slip.rank_name || '—'}</dd></dl>
        <div className="grid gap-6 sm:grid-cols-2">
          <table className="w-full"><thead><tr><th colSpan={2} className="pb-1 text-left text-xs uppercase tracking-wide text-muted-foreground">Earnings</th></tr></thead><tbody>
            <Row k="Basic" v={slip.basic} /><Row k="HRA" v={slip.hra} /><Row k="DA" v={slip.da} /><Row k="Other allowance" v={slip.other_allowance} />
            {slip.bonus > 0 && <Row k="Bonus" v={slip.bonus} />}{lop > 0 && <Row k={`Unpaid leave (${slip.lop_days} d)`} v={lop} minus />}<Row k="Gross" v={slip.gross} strong /></tbody></table>
          <table className="w-full"><thead><tr><th colSpan={2} className="pb-1 text-left text-xs uppercase tracking-wide text-muted-foreground">Deductions</th></tr></thead><tbody>
            <Row k={`Provident fund (${slip.pf_percent}%)`} v={slip.pf} /><Row k={`Tax (${slip.tax_percent}%)`} v={slip.tax} />{slip.other_deduction > 0 && <Row k="Other" v={slip.other_deduction} />}{slip.adhoc_deduction > 0 && <Row k="Adjustment" v={slip.adhoc_deduction} />}<Row k="Total deductions" v={slip.deductions} strong /></tbody></table>
        </div>
        <div className="flex items-center justify-between rounded-lg bg-primary/10 px-4 py-3"><span className="font-medium">Net pay</span><span className="tabular text-2xl font-semibold text-primary">{money(slip.net)}</span></div>
        {slip.note && <p className="text-xs text-muted-foreground">Note: {slip.note}</p>}
        {slip.status === 'paid' && <p className="text-xs text-muted-foreground">Paid {fmtDateTime(slip.paid_at)} via {MODES[slip.payment_mode]}{slip.reference ? ` · ref ${slip.reference}` : ''}{slip.paid_by_name ? ` · by ${slip.paid_by_name}` : ''}</p>}
      </div>
    </Dialog>
  );
}
