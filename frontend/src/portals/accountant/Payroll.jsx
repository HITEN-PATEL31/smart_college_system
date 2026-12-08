import { useState } from 'react';
import { Users, Wallet } from 'lucide-react';
import { PageHeader } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { StaffSalaries } from '@/components/payroll/StaffSalaries';
import { PayrollRuns } from '@/components/payroll/PayrollRuns';

/** Accounts office: generates the month's payroll and pays each salary. Salary amounts are read-only here. */
export default function Payroll() {
  const [tab, setTab] = useState('runs');
  return (<>
    <PageHeader title="Staff salaries" description="Generate each month's payroll and pay faculty and lab assistants. Amounts are set by the administrator." />
    <Tabs className="mb-4" value={tab} onChange={setTab} items={[{ value: 'runs', label: 'Monthly payroll', icon: Wallet }, { value: 'staff', label: 'Salary list', icon: Users }]} />
    {tab === 'runs' ? <PayrollRuns role="accountant" /> : <StaffSalaries editable={false} />}
  </>);
}
