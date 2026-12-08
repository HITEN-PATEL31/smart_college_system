import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Eye, Inbox, ShieldOff, Users, X } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { DataTable } from '@/components/ui/data-table';
import { Badge } from '@/components/ui/badge';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { EmptyState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { StudentInfoDialog } from '@/components/StudentInfoDialog';
import { fmtDateTime } from '@/lib/utils';

/** Whole-division requests from teachers of other divisions: approve (optionally narrowing what is shared), decline, or withdraw later. */
function DivisionRequests() {
  const toast = useToast(); const qc = useQueryClient();
  const inbox = useQuery({ queryKey: ['mentor', 'div-inbox'], queryFn: () => api.get('/mentor/division-requests/inbox') });
  const shared = useQuery({ queryKey: ['mentor', 'div-shared'], queryFn: () => api.get('/mentor/division-requests/shared') });
  const [dlg, setDlg] = useState(null); const [days, setDays] = useState(7); const [note, setNote] = useState(''); const [fields, setFields] = useState([]);
  const inv = () => qc.invalidateQueries({ queryKey: ['mentor'] });
  const decide = useMutation({
    mutationFn: ({ id, approve }) => api.post(`/mentor/division-requests/${id}/decide`, { approve, ...(approve && { days: +days, fields }), ...(note && { note }) }),
    onSuccess: (_r, v) => { toast.success(v.approve ? 'Approved' : 'Declined'); setDlg(null); setNote(''); inv(); }, onError: (e) => toast.error(e.message),
  });
  const revoke = useMutation({ mutationFn: (id) => api.post(`/mentor/division-requests/${id}/revoke`), onSuccess: () => { toast.success('Access withdrawn'); inv(); }, onError: (e) => toast.error(e.message) });
  const what = (f) => (f.length ? f.map((x) => LABEL[x]).join(', ') : 'names & attendance only');
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader><div><CardTitle className="flex items-center gap-2"><Inbox className="h-4 w-4" />Teachers asking to see a whole division</CardTitle><CardDescription>They always get names, enrolment numbers and attendance; you choose whether to add anything more.</CardDescription></div></CardHeader>
        {inbox.isLoading ? <CardContent><Skeleton className="h-24" /></CardContent> : !inbox.data.length ? <CardContent><EmptyState title="No pending requests" /></CardContent> : (
          <ul className="divide-y">{inbox.data.map((r) => (
            <li key={r.id} className="space-y-2 px-4 py-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div><p className="text-sm"><b>{r.requester_name}</b> asks for <b>{r.dept_code} S{r.semester}-{r.division_name}</b> ({r.students} students)</p><p className="text-xs text-muted-foreground">{fmtDateTime(r.created_at)} · {what(r.fields)}</p></div>
                <Button size="sm" onClick={() => { setDays(7); setNote(''); setFields(r.fields); setDlg(r); }}><Check className="h-3.5 w-3.5" />Review</Button>
              </div>
              <p className="rounded-md bg-muted/60 px-2.5 py-1.5 text-xs">“{r.reason}”</p>
            </li>
          ))}</ul>
        )}
      </Card>
      <Card>
        <CardHeader><div><CardTitle className="flex items-center gap-2"><ShieldOff className="h-4 w-4" />Divisions currently shared</CardTitle><CardDescription>Access ends automatically; you can withdraw it any time.</CardDescription></div></CardHeader>
        {!shared.data?.length ? <CardContent><EmptyState title="Nothing is shared right now" /></CardContent> : (
          <ul className="divide-y">{shared.data.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <div><p className="text-sm"><b>{r.requester_name}</b> → {r.dept_code} S{r.semester}-{r.division_name}</p><p className="text-xs text-muted-foreground">{what(r.fields)} · until {fmtDateTime(r.expires_at)}</p></div>
              <Button size="sm" variant="outline" onClick={() => confirm('Withdraw this access now?') && revoke.mutate(r.id)}><X className="h-3.5 w-3.5" />Withdraw</Button>
            </li>
          ))}</ul>
        )}
      </Card>
      <Dialog open={!!dlg} onClose={() => setDlg(null)} title="Share this division?" description={dlg && `${dlg.requester_name} → ${dlg.dept_code} S${dlg.semester}-${dlg.division_name}`}
        footer={<><Button variant="outline" loading={decide.isPending} onClick={() => decide.mutate({ id: dlg.id, approve: false })}>Decline</Button><Button loading={decide.isPending} onClick={() => decide.mutate({ id: dlg.id, approve: true })}>Approve</Button></>}>
        {dlg && (
          <div className="space-y-4">
            <p className="rounded-md bg-muted/60 px-3 py-2 text-sm">“{dlg.reason}”</p>
            {dlg.fields.length > 0 && <Field label="Also share (untick to hold back)"><div className="flex flex-wrap gap-2">{dlg.fields.map((f) => <label key={f} className="flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-sm"><input type="checkbox" checked={fields.includes(f)} onChange={() => setFields((p) => (p.includes(f) ? p.filter((x) => x !== f) : [...p, f]))} />{LABEL[f]}</label>)}</div></Field>}
            <Field label="Share for"><Select value={days} onChange={(e) => setDays(e.target.value)}>{[1, 3, 7, 14, 30].map((n) => <option key={n} value={n}>{n} day{n > 1 ? 's' : ''}</option>)}</Select></Field>
            <Field label="Note (optional)"><Input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} /></Field>
          </div>
        )}
      </Dialog>
    </div>
  );
}

const LABEL = { contact: 'Phone & email', guardian: 'Guardian', address: 'Address', photo: 'Photo', academics: 'Attendance & marks' };

function Students({ divisions }) {
  const [divId, setDivId] = useState(String(divisions[0]?.id ?? '')); const [open, setOpen] = useState(null);
  const q = useQuery({ queryKey: ['mentor', 'students', divId], queryFn: () => api.get(`/mentor/divisions/${divId}/students`), enabled: !!divId });
  const cols = useMemo(() => [
    { header: 'Student', accessorKey: 'full_name', cell: ({ row: { original: s } }) => <div><p className="font-medium">{s.full_name}</p><p className="font-mono text-[11px] text-muted-foreground">{s.enrollment_no}</p></div> },
    { header: 'Phone', accessorKey: 'phone', cell: ({ getValue }) => getValue() || '—' },
    { header: 'Guardian phone', accessorKey: 'guardian_phone', cell: ({ getValue }) => getValue() || '—' },
    { header: 'Attendance', accessorKey: 'attendancePct', cell: ({ row: { original: s } }) => <Badge tone={s.total === 0 ? 'neutral' : s.attendancePct >= 75 ? 'success' : s.attendancePct >= 65 ? 'warning' : 'danger'}>{s.total ? `${s.attendancePct}%` : '—'}</Badge> },
    { id: 'a', header: '', enableSorting: false, meta: { className: 'text-right' }, cell: ({ row: { original: s } }) => <Button size="sm" variant="soft" onClick={() => setOpen(s.id)}><Eye className="h-3.5 w-3.5" />Details</Button> },
  ], []);
  return (
    <>
      <DataTable columns={cols} data={q.data?.students} loading={q.isLoading} pageSize={15} searchPlaceholder="Find student…"
        toolbar={<Select className="w-60" value={divId} onChange={(e) => setDivId(e.target.value)} aria-label="Division">{divisions.map((d) => <option key={d.id} value={d.id}>{d.dept_code} S{d.semester} · Division {d.name}</option>)}</Select>} />
      {open && <StudentInfoDialog studentId={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function Requests() {
  const toast = useToast(); const qc = useQueryClient();
  const inbox = useQuery({ queryKey: ['mentor', 'inbox'], queryFn: () => api.get('/mentor/requests/inbox') });
  const shared = useQuery({ queryKey: ['mentor', 'shared'], queryFn: () => api.get('/mentor/requests/shared') });
  const [dlg, setDlg] = useState(null); const [days, setDays] = useState(7); const [note, setNote] = useState('');
  const inv = () => qc.invalidateQueries({ queryKey: ['mentor'] });
  const decide = useMutation({
    mutationFn: ({ id, approve }) => api.post(`/mentor/requests/${id}/decide`, { approve, ...(approve && { days: +days }), ...(note && { note }) }),
    onSuccess: (_r, v) => { toast.success(v.approve ? 'Approved' : 'Declined'); setDlg(null); setNote(''); inv(); }, onError: (e) => toast.error(e.message),
  });
  const revoke = useMutation({ mutationFn: (id) => api.post(`/mentor/requests/${id}/revoke`), onSuccess: () => { toast.success('Access withdrawn'); inv(); }, onError: (e) => toast.error(e.message) });
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader><div><CardTitle className="flex items-center gap-2"><Inbox className="h-4 w-4" />Requests from other teachers</CardTitle><CardDescription>Subject teachers only see names and attendance. Approve to share more for a limited time.</CardDescription></div></CardHeader>
        {inbox.isLoading ? <CardContent><Skeleton className="h-24" /></CardContent> : !inbox.data.length ? <CardContent><EmptyState title="No pending requests" /></CardContent> : (
          <ul className="divide-y">
            {inbox.data.map((r) => (
              <li key={r.id} className="space-y-2 px-4 py-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div><p className="text-sm"><b>{r.requester_name}</b> wants details of <b>{r.student_name}</b></p><p className="text-xs text-muted-foreground">{r.dept_code} S{r.semester}-{r.division_name} · {fmtDateTime(r.created_at)}</p></div>
                  <Button size="sm" onClick={() => { setDays(7); setNote(''); setDlg(r); }}><Check className="h-3.5 w-3.5" />Review</Button>
                </div>
                <div className="flex flex-wrap gap-1.5">{r.fields.map((f) => <Badge key={f} tone="primary">{LABEL[f]}</Badge>)}</div>
                <p className="rounded-md bg-muted/60 px-2.5 py-1.5 text-xs">“{r.reason}”</p>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card>
        <CardHeader><div><CardTitle className="flex items-center gap-2"><ShieldOff className="h-4 w-4" />Currently shared</CardTitle><CardDescription>Access ends automatically; you can withdraw it any time.</CardDescription></div></CardHeader>
        {!shared.data?.length ? <CardContent><EmptyState title="Nothing is shared right now" /></CardContent> : (
          <ul className="divide-y">
            {shared.data.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <div><p className="text-sm"><b>{r.requester_name}</b> → {r.student_name}</p><p className="text-xs text-muted-foreground">{r.fields.map((f) => LABEL[f]).join(', ')} · until {fmtDateTime(r.expires_at)}</p></div>
                <Button size="sm" variant="outline" onClick={() => confirm('Withdraw this access now?') && revoke.mutate(r.id)}><X className="h-3.5 w-3.5" />Withdraw</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Dialog open={!!dlg} onClose={() => setDlg(null)} title="Share student information?" description={dlg && `${dlg.requester_name} → ${dlg.student_name}: ${dlg.fields.map((f) => LABEL[f]).join(', ')}`}
        footer={<><Button variant="outline" loading={decide.isPending} onClick={() => decide.mutate({ id: dlg.id, approve: false })}>Decline</Button><Button loading={decide.isPending} onClick={() => decide.mutate({ id: dlg.id, approve: true })}>Approve</Button></>}>
        {dlg && (
          <div className="space-y-4">
            <p className="rounded-md bg-muted/60 px-3 py-2 text-sm">“{dlg.reason}”</p>
            <Field label="Share for"><Select value={days} onChange={(e) => setDays(e.target.value)}>{[1, 3, 7, 14, 30].map((n) => <option key={n} value={n}>{n} day{n > 1 ? 's' : ''}</option>)}</Select></Field>
            <Field label="Note (optional)"><Input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} /></Field>
          </div>
        )}
      </Dialog>
    </div>
  );
}

/** Class-teacher (mentor) workspace: full details of their own division only, plus the approval inbox. */
export default function MyClass() {
  const [tab, setTab] = useState('students');
  const divs = useQuery({ queryKey: ['mentor', 'divisions'], queryFn: () => api.get('/mentor/divisions') });
  if (divs.isLoading) return <Skeleton className="h-96" />;
  const pending = divs.data.reduce((a, d) => a + d.pending_requests, 0);
  return (
    <>
      <PageHeader title="My class" description="You are the class teacher of these divisions — only you (and the administrator) see their students' full details." />
      {!divs.data.length ? <EmptyState icon={Users} title="You are not a class teacher yet" hint="The administrator assigns class teachers in Timetable manager → Who teaches what." /> : (
        <>
          <Tabs className="mb-4" value={tab} onChange={setTab} items={[{ value: 'students', label: 'Students', icon: Users, count: divs.data.reduce((a, d) => a + d.students, 0) }, { value: 'requests', label: 'Information requests', icon: Inbox, count: pending || undefined }]} />
          {tab === 'students' ? <Students divisions={divs.data} /> : <div className="space-y-6"><Requests /><div><h3 className="mb-2 text-sm font-semibold">Whole-division requests</h3><DivisionRequests /></div></div>}
        </>
      )}
    </>
  );
}
