import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Banknote, BookOpen, GraduationCap, UserCheck, Users, Clock } from 'lucide-react';
import { api } from '@/lib/api';
import { useSite } from '@/context/ThemeContext';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { PageHeader, Stat, Skeleton, EmptyState } from '@/components/ui/misc';
import { Badge } from '@/components/ui/badge';
import { fmtDateTime, money, num } from '@/lib/utils';

const tip = { contentStyle: { borderRadius: 8, border: '1px solid rgb(var(--border))', background: 'rgb(var(--card))', fontSize: 12 } };

export default function Dashboard() {
  const { site } = useSite();
  const { data, isLoading } = useQuery({ queryKey: ['admin', 'analytics'], queryFn: () => api.get('/admin/analytics'), refetchInterval: 60_000 });
  const P = site.theme.primary; const A = site.theme.accent;
  if (isLoading) return <div className="space-y-4"><Skeleton className="h-8 w-48" /><div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-20" />)}</div><Skeleton className="h-72" /></div>;
  const { counts, byDept, attendanceTrend, fees, recentPayments, pendingUsers } = data;
  const pct = fees.billed ? Math.round((fees.collected / fees.billed) * 100) : 0;
  const feePie = [{ name: 'Collected', value: fees.collected }, { name: 'Outstanding', value: Math.max(fees.billed - fees.collected, 0) }];

  return (
    <>
      <PageHeader title="Campus analytics" description={`Live overview for ${site.branding.collegeName}`} />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Active students" value={num(counts.students)} icon={GraduationCap} />
        <Stat label="Active professors" value={num(counts.professors)} icon={Users} tone="accent" />
        <Stat label="Fee collection" value={`${pct}%`} hint={`${money(fees.collected)} of ${money(fees.billed)}`} icon={Banknote} tone="success" />
        <Stat label="Pending verification" value={num(counts.pending)} hint={`${counts.subjects} subjects offered`} icon={UserCheck} tone={counts.pending ? 'warning' : 'success'} />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader><div><CardTitle>Attendance — last 14 days</CardTitle><CardDescription>Share of students marked present (all subjects)</CardDescription></div></CardHeader>
          <CardContent className="h-64">
            {attendanceTrend.length === 0 ? <EmptyState title="No attendance recorded yet" /> : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={attendanceTrend} margin={{ left: -18, right: 8, top: 8 }}>
                  <defs><linearGradient id="gA" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={P} stopOpacity={0.35} /><stop offset="100%" stopColor={P} stopOpacity={0} /></linearGradient></defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgb(128 128 128 / .2)" />
                  <XAxis dataKey="date" tickFormatter={(d) => d.slice(5)} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                  <YAxis domain={[50, 100]} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} unit="%" />
                  <Tooltip {...tip} formatter={(v) => [`${v}%`, 'Present']} />
                  <Area type="monotone" dataKey="pct" stroke={P} strokeWidth={2} fill="url(#gA)" />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Fee status</CardTitle></CardHeader>
          <CardContent className="flex h-64 flex-col items-center justify-center">
            <ResponsiveContainer width="100%" height="80%">
              <PieChart>
                <Pie data={feePie} dataKey="value" innerRadius="62%" outerRadius="88%" paddingAngle={2} stroke="none">
                  <Cell fill={P} /><Cell fill={A} />
                </Pie>
                <Tooltip {...tip} formatter={(v) => money(v)} />
              </PieChart>
            </ResponsiveContainer>
            <div className="flex gap-4 text-xs"><span className="flex items-center gap-1.5"><i className="h-2 w-2 rounded-full" style={{ background: P }} />Collected</span><span className="flex items-center gap-1.5"><i className="h-2 w-2 rounded-full" style={{ background: A }} />Outstanding</span></div>
          </CardContent>
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader><CardTitle>Students by department</CardTitle></CardHeader>
          <CardContent className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={byDept} margin={{ left: -22 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgb(128 128 128 / .2)" />
                <XAxis dataKey="code" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                <Tooltip {...tip} cursor={{ fill: 'rgb(128 128 128 / .08)' }} />
                <Bar dataKey="students" fill={P} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Recent payments</CardTitle></CardHeader>
          <ul className="divide-y">
            {recentPayments.length === 0 && <li className="p-4 text-xs text-muted-foreground">No payments yet</li>}
            {recentPayments.map((p) => (
              <li key={p.receipt_no} className="flex items-center justify-between gap-2 px-4 py-2.5">
                <div className="min-w-0"><p className="truncate text-sm font-medium">{p.full_name}</p><p className="text-[11px] text-muted-foreground">{p.receipt_no} · {fmtDateTime(p.created_at)}</p></div>
                <div className="text-right"><p className="tabular text-sm font-semibold">{money(p.amount)}</p><Badge className="uppercase">{p.mode}</Badge></div>
              </li>
            ))}
          </ul>
        </Card>

        <Card>
          <CardHeader><div><CardTitle>Awaiting verification</CardTitle><CardDescription>New accounts cannot sign in until verified</CardDescription></div></CardHeader>
          <ul className="divide-y">
            {pendingUsers.length === 0 && <li className="p-4 text-xs text-muted-foreground">Everything is verified 🎉</li>}
            {pendingUsers.map((u) => (
              <li key={u.id} className="flex items-center justify-between gap-2 px-4 py-2.5">
                <div className="min-w-0"><p className="truncate text-sm font-medium">{u.full_name}</p><p className="font-mono text-[11px] text-muted-foreground">{u.login_id}</p></div>
                <Badge tone="warning" className="capitalize"><Clock className="h-3 w-3" />{u.role}</Badge>
              </li>
            ))}
          </ul>
          {pendingUsers.length > 0 && <div className="border-t p-3 text-center"><Link to="/admin/users?status=pending" className="text-xs font-medium text-primary hover:underline">Review all →</Link></div>}
        </Card>
      </div>
    </>
  );
}
