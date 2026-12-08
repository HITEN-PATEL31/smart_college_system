import { useState } from 'react';
import { Layers, TrendingUp, Users, Wallet } from 'lucide-react';
import { PageHeader } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { StaffSalaries } from '@/components/payroll/StaffSalaries';
import { Ranks } from '@/components/payroll/Ranks';
import { PayrollRuns } from '@/components/payroll/PayrollRuns';
import { Increments } from '@/components/payroll/Increments';

/** Admin: sees every salary and payroll run and ADJUSTS them. Disbursement is done by the accounts office. */
export default function Payroll() {
  const [tab, setTab] = useState('staff');
  return (<>
    <PageHeader title="Staff payroll" description="Faculty and lab assistants: ranks, seniority-based salaries, yearly increments and monthly payroll. You adjust; the accounts office disburses." />
    <Tabs className="mb-4" value={tab} onChange={setTab} items={[{ value: 'staff', label: 'Salaries', icon: Users }, { value: 'ranks', label: 'Ranks & scales', icon: Layers }, { value: 'incr', label: 'Yearly increments', icon: TrendingUp }, { value: 'runs', label: 'Monthly payroll', icon: Wallet }]} />
    {tab === 'staff' && <StaffSalaries editable />}
    {tab === 'ranks' && <Ranks />}
    {tab === 'incr' && <Increments />}
    {tab === 'runs' && <PayrollRuns role="admin" />}
  </>);
}
