import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, KeyRound, Plus, Search, ShieldBan, ShieldCheck } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { DataTable } from '@/components/ui/data-table';
import { StatusBadge, Badge } from '@/components/ui/badge';
import { PageHeader, ErrorBox } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { CredentialsDialog } from '@/components/CredentialsDialog';
import { fmtDate } from '@/lib/utils';

const ROLES = [['student', 'Students'], ['professor', 'Professors'], ['lab_assistant', 'Lab assistants'], ['accountant', 'Accountants'], ['admin', 'Admins']];
const blank = { role: 'student', fullName: '', email: '', phone: '', loginId: '', deptId: '', semester: 1, batchYear: new Date().getFullYear(), dob: '', guardianName: '', guardianPhone: '', address: '', designation: '', joiningDate: '' };

function CreateDialog({ open, onClose, depts, onCreated }) {
  const toast = useToast();
  const [f, setF] = useState(blank);
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));
  const m = useMutation({
    mutationFn: () => {
      const b = { role: f.role, fullName: f.fullName.trim() };
      if (f.email) b.email = f.email.trim();
      if (f.phone) b.phone = f.phone.replace(/[\s-]/g, '');
      if (f.role === 'student') Object.assign(b, { deptId: +f.deptId, semester: +f.semester, batchYear: +f.batchYear, ...(f.dob && { dob: f.dob }), ...(f.guardianName && { guardianName: f.guardianName }), ...(f.guardianPhone && { guardianPhone: f.guardianPhone.replace(/[\s-]/g, '') }), ...(f.address && { address: f.address }) });
      if (f.role === 'professor') Object.assign(b, { deptId: +f.deptId, ...(f.designation && { designation: f.designation }), ...(f.loginId && { loginId: f.loginId }), ...(f.joiningDate && { joiningDate: f.joiningDate }) });
      if (f.role === 'lab_assistant') Object.assign(b, { deptId: +f.deptId, ...(f.designation && { designation: f.designation }), ...(f.joiningDate && { joiningDate: f.joiningDate }) });
      if (f.role === 'admin' || f.role === 'accountant') b.loginId = f.loginId;
      return api.post('/admin/users', b);
    },
    onSuccess: (r) => { onCreated(r); setF({ ...blank, role: f.role }); onClose(); },
    onError: (e) => toast.error(e),
  });
  const needsDept = ['student', 'professor', 'lab_assistant'].includes(f.role);
  const ok = f.fullName.trim().length >= 2 && (!needsDept || f.deptId) && (!['admin', 'accountant'].includes(f.role) || f.loginId.length >= 3);

  return (
    <Dialog open={open} onClose={onClose} title="Onboard a new user" className="max-w-2xl"
      description="The enrollment number / employee ID and a one-time password are generated automatically."
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button onClick={() => m.mutate()} loading={m.isPending} disabled={!ok}>Create & generate password</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Role"><Select value={f.role} onChange={set('role')}>{ROLES.map(([v, l]) => <option key={v} value={v}>{l.replace(/s$/, '')}</option>)}</Select></Field>
        <Field label="Full name"><Input value={f.fullName} onChange={set('fullName')} placeholder="As on official records" /></Field>
        <Field label="Email (optional)"><Input type="email" value={f.email} onChange={set('email')} /></Field>
        <Field label="Phone (optional)"><Input value={f.phone} onChange={set('phone')} placeholder="9876543210" /></Field>
        {needsDept && <Field label="Department"><Select value={f.deptId} onChange={set('deptId')}><option value="">Select…</option>{depts.map((d) => <option key={d.id} value={d.id}>{d.code} — {d.name}</option>)}</Select></Field>}
        {f.role === 'student' && <>
          <Field label="Semester"><Input type="number" min={1} max={12} value={f.semester} onChange={set('semester')} /></Field>
          <Field label="Batch (admission year)" hint="Used in the enrollment number"><Input type="number" value={f.batchYear} onChange={set('batchYear')} /></Field>
          <Field label="Date of birth"><Input type="date" value={f.dob} onChange={set('dob')} /></Field>
          <Field label="Guardian name"><Input value={f.guardianName} onChange={set('guardianName')} /></Field>
          <Field label="Guardian phone"><Input value={f.guardianPhone} onChange={set('guardianPhone')} /></Field>
          <Field label="Address" className="sm:col-span-2"><Input value={f.address} onChange={set('address')} /></Field>
        </>}
        {(f.role === 'professor' || f.role === 'lab_assistant') && <>
          <Field label="Designation"><Input value={f.designation} onChange={set('designation')} placeholder="Assistant Professor" /></Field>
          <Field label="Joining date" hint="Sets seniority and yearly increments"><Input type="date" value={f.joiningDate} max={new Date().toISOString().slice(0, 10)} onChange={set('joiningDate')} /></Field>
          {f.role === 'professor' && <Field label="Employee ID (optional)" hint="Leave empty to auto-generate"><Input value={f.loginId} onChange={set('loginId')} /></Field>}
        </>}
        {['admin', 'accountant'].includes(f.role) && <Field label="Username" hint="3-32 letters, digits, . _ -"><Input value={f.loginId} onChange={set('loginId')} /></Field>}
      </div>
      {f.role === 'admin' && <p className="mt-3 rounded-md bg-warning/10 px-3 py-2 text-xs text-warning">Four-eyes rule: a different administrator must verify this new admin account.</p>}
    </Dialog>
  );
}

export default function UserOnboarding() {
  const qc = useQueryClient();
  const toast = useToast();
  const [sp, setSp] = useSearchParams();
  const [role, setRole] = useState(sp.get('role') || 'student');
  const [status, setStatus] = useState(sp.get('status') || '');
  const [q, setQ] = useState(sp.get('q') || '');
  const [dq, setDq] = useState(q);
  const [page, setPage] = useState(1);
  const [create, setCreate] = useState(false);
  const [creds, setCreds] = useState(null);
  useEffect(() => { const t = setTimeout(() => { setDq(q.trim()); setPage(1); }, 300); return () => clearTimeout(t); }, [q]);
  useEffect(() => { setSp((p) => { const n = new URLSearchParams(); if (status) n.set('status', status); if (dq) n.set('q', dq); return n; }, { replace: true }); }, [status, dq, setSp]);

  const depts = useQuery({ queryKey: ['admin', 'departments'], queryFn: () => api.get('/admin/departments') });
  const list = useQuery({ queryKey: ['admin', 'users', role, status, dq, page], queryFn: () => api.get('/admin/users', { role, status, q: dq, page, pageSize: 25 }), placeholderData: (p) => p });
  const refresh = () => qc.invalidateQueries({ queryKey: ['admin', 'users'] });

  const verify = useMutation({ mutationFn: (ids) => api.post('/admin/users/verify', { ids }), onSuccess: (r) => { toast.success(`${r.verified} account(s) verified`, r.skipped ? `${r.skipped} skipped (four-eyes rule or already active)` : undefined); refresh(); qc.invalidateQueries({ queryKey: ['admin', 'analytics'] }); }, onError: toast.error });
  const reset = useMutation({ mutationFn: (u) => api.post(`/admin/users/${u.id}/reset-password`).then((r) => ({ ...u, tempPassword: r.tempPassword })), onSuccess: (u) => { setCreds([{ fullName: u.full_name, loginId: u.login_id, tempPassword: u.tempPassword }]); refresh(); }, onError: toast.error });
  const setStat = useMutation({ mutationFn: ({ id, status: s }) => api.patch(`/admin/users/${id}/status`, { status: s }), onSuccess: refresh, onError: toast.error });

  const rows = list.data?.items || [];
  const pendingOnPage = rows.filter((r) => r.status === 'pending').map((r) => r.id);

  const columns = useMemo(() => [
    { header: 'Name', accessorKey: 'full_name', cell: ({ row: { original: u } }) => <div><p className="font-medium">{u.full_name}</p><p className="text-[11px] text-muted-foreground">{u.email || '—'}</p></div> },
    { header: 'Login ID', accessorKey: 'login_id', cell: ({ getValue }) => <span className="font-mono text-xs">{getValue()}</span> },
    { header: 'Dept', accessorKey: 'dept_code', cell: ({ row: { original: u } }) => u.dept_code ? <Badge tone="primary">{u.dept_code}{u.semester ? ` · S${u.semester}` : ''}</Badge> : '—' },
    { header: 'Status', accessorKey: 'status', cell: ({ row: { original: u } }) => <div className="flex items-center gap-1.5"><StatusBadge value={u.status} />{u.must_change_password && u.status !== 'pending' && <Badge tone="accent" title="Has not changed temporary password yet">temp pw</Badge>}</div> },
    { header: 'Created', accessorKey: 'created_at', cell: ({ getValue }) => <span className="text-xs text-muted-foreground">{fmtDate(getValue())}</span> },
    { id: 'actions', header: '', enableSorting: false, meta: { className: 'text-right' }, cell: ({ row: { original: u } }) => (
      <div className="flex justify-end gap-1">
        {u.status === 'pending' && <Button size="sm" variant="soft" onClick={() => verify.mutate([u.id])}><BadgeCheck className="h-3.5 w-3.5" />Verify</Button>}
        {u.status !== 'pending' && <Button size="sm" variant="ghost" title="Issue new one-time password" onClick={() => confirm(`Issue a new one-time password for ${u.full_name}? Their sessions will be signed out.`) && reset.mutate(u)}><KeyRound className="h-3.5 w-3.5" /></Button>}
        {u.status === 'active' && <Button size="sm" variant="ghost" title="Suspend" onClick={() => confirm(`Suspend ${u.full_name}?`) && setStat.mutate({ id: u.id, status: 'suspended' })}><ShieldBan className="h-3.5 w-3.5 text-destructive" /></Button>}
        {u.status === 'suspended' && <Button size="sm" variant="ghost" title="Re-activate" onClick={() => setStat.mutate({ id: u.id, status: 'active' })}><ShieldCheck className="h-3.5 w-3.5 text-success" /></Button>}
      </div>) },
  ], [verify, reset, setStat]);

  return (
    <>
      <PageHeader title="User onboarding" description="Create profiles, issue one-time passwords and verify accounts before they can sign in."
        actions={<Button onClick={() => setCreate(true)}><Plus className="h-4 w-4" />New user</Button>} />
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <Tabs value={role} onChange={(v) => { setRole(v); setPage(1); }} items={ROLES.map(([value, label]) => ({ value, label }))} />
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative"><Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" /><Input className="w-56 pl-8" placeholder="Name, ID or email" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          <Select className="w-36" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All statuses</option><option value="pending">Pending</option><option value="active">Active</option><option value="suspended">Suspended</option></Select>
          {pendingOnPage.length > 0 && <Button variant="accent" onClick={() => verify.mutate(pendingOnPage)} loading={verify.isPending}><BadgeCheck className="h-4 w-4" />Verify {pendingOnPage.length} on page</Button>}
        </div>
      </div>
      <ErrorBox error={list.error} />
      <DataTable columns={columns} data={rows} loading={list.isLoading} searchable={false} manual page={page} pageCount={Math.ceil((list.data?.total || 0) / 25)} onPageChange={setPage} empty="No users match these filters" />
      <p className="mt-2 text-right text-xs text-muted-foreground">{list.data?.total ?? 0} users</p>
      <CreateDialog open={create} onClose={() => setCreate(false)} depts={depts.data || []} onCreated={(r) => { setCreds([r]); setRole(r.role); setStatus('pending'); refresh(); qc.invalidateQueries({ queryKey: ['admin', 'analytics'] }); }} />
      {creds && <CredentialsDialog open rows={creds} onClose={() => setCreds(null)} />}
    </>
  );
}
