import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, Hourglass, Send, Users } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { DataTable } from '@/components/ui/data-table';
import { Badge, StatusBadge } from '@/components/ui/badge';
import { Dialog } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/form';
import { PageHeader } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { StudentInfoDialog } from '@/components/StudentInfoDialog';
import { fmtDateTime } from '@/lib/utils';

export const LABEL = { contact: 'Phone & email', guardian: 'Guardian', address: 'Address', photo: 'Photo', academics: 'Attendance & marks' };

/** The approved students of one division (names, enrolment, attendance, plus whatever the class teacher agreed to share). */
function DivisionStudents({ division, onClose }) {
  const [open, setOpen] = useState(null);
  const q = useQuery({ queryKey: ['mentor', 'students', String(division.id)], queryFn: () => api.get(`/mentor/divisions/${division.id}/students`) });
  const cols = useMemo(() => [
    { header: 'Student', accessorKey: 'full_name', cell: ({ row: { original: s } }) => <div><p className="font-medium">{s.full_name}</p><p className="font-mono text-[11px] text-muted-foreground">{s.enrollment_no}</p></div> },
    ...(q.data?.granted?.includes('contact') ? [{ header: 'Phone', accessorKey: 'phone', cell: ({ getValue }) => getValue() || '—' }] : []),
    ...(q.data?.granted?.includes('guardian') ? [{ header: 'Guardian phone', accessorKey: 'guardian_phone', cell: ({ getValue }) => getValue() || '—' }] : []),
    { header: 'Attendance', accessorKey: 'attendancePct', cell: ({ row: { original: s } }) => <Badge tone={s.total === 0 ? 'neutral' : s.attendancePct >= 75 ? 'success' : s.attendancePct >= 65 ? 'warning' : 'danger'}>{s.total ? `${s.attendancePct}%` : '—'}</Badge> },
    { id: 'a', header: '', enableSorting: false, meta: { className: 'text-right' }, cell: ({ row: { original: s } }) => <Button size="sm" variant="soft" onClick={() => setOpen(s.id)}><Eye className="h-3.5 w-3.5" />Details</Button> },
  ], [q.data?.granted]);
  return (
    <Dialog open onClose={onClose} title={`${division.dept_code} S${division.semester} · Division ${division.name}`} description={q.data?.grantExpiresAt ? `Shared with you until ${fmtDateTime(q.data.grantExpiresAt)}` : undefined}>
      <DataTable columns={cols} data={q.data?.students} loading={q.isLoading} pageSize={10} searchPlaceholder="Find student…" />
      {open && <StudentInfoDialog studentId={open} onClose={() => setOpen(null)} />}
    </Dialog>
  );
}

function RequestDialog({ division, onClose }) {
  const toast = useToast(); const qc = useQueryClient();
  const [fields, setFields] = useState([]); const [reason, setReason] = useState('');
  const send = useMutation({
    mutationFn: () => api.post('/mentor/division-requests', { divisionId: division.id, fields, reason }),
    onSuccess: () => { toast.success(`Request sent to ${division.mentor_name}`); qc.invalidateQueries({ queryKey: ['mentor'] }); onClose(); }, onError: (e) => toast.error(e.message),
  });
  const toggle = (f) => setFields((p) => (p.includes(f) ? p.filter((x) => x !== f) : [...p, f]));
  return (
    <Dialog open onClose={onClose} title="Ask for this division’s student details" description={`${division.dept_code} S${division.semester} · Division ${division.name} — class teacher ${division.mentor_name}`}
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={send.isPending} disabled={reason.trim().length < 5} onClick={() => send.mutate()}><Send className="h-3.5 w-3.5" />Send request</Button></>}>
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">If approved you will see every student’s name, enrolment number and attendance. Tick anything more you need.</p>
        <div className="grid gap-2 sm:grid-cols-2">
          {Object.entries(LABEL).map(([f, l]) => <label key={f} className="flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm"><input type="checkbox" checked={fields.includes(f)} onChange={() => toggle(f)} />{l}</label>)}
        </div>
        <Field label="Why do you need it?"><Textarea rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Taking the joint lab session for this division on Friday" /></Field>
      </div>
    </Dialog>
  );
}

/** Any professor can ask another division's class teacher for access to that division's students. */
export default function OtherClasses() {
  const [tab, setTab] = useState('divisions'); const [ask, setAsk] = useState(null); const [view, setView] = useState(null);
  const dir = useQuery({ queryKey: ['mentor', 'directory'], queryFn: () => api.get('/mentor/directory') });
  const mine = useQuery({ queryKey: ['mentor', 'division-mine'], queryFn: () => api.get('/mentor/division-requests/mine') });
  const cols = useMemo(() => [
    { header: 'Division', id: 'div', accessorFn: (d) => `${d.dept_code} S${d.semester} ${d.name}`, cell: ({ row: { original: d } }) => <div><p className="font-medium">{d.dept_code} · Semester {d.semester} · Division {d.name}</p><p className="text-xs text-muted-foreground">{d.students} students</p></div> },
    { header: 'Class teacher', accessorKey: 'mentor_name', cell: ({ getValue }) => getValue() || '—' },
    { header: 'Your access', id: 'st', enableSorting: false, cell: ({ row: { original: d } }) => !d.request ? <span className="text-muted-foreground">—</span> : d.request.status === 'pending' ? <Badge tone="warning"><Hourglass className="h-3 w-3" />waiting for approval</Badge> : <Badge tone="success">until {fmtDateTime(d.request.expiresAt)}</Badge> },
    { id: 'a', header: '', enableSorting: false, meta: { className: 'text-right' }, cell: ({ row: { original: d } }) => d.request?.status === 'approved'
      ? <Button size="sm" variant="soft" onClick={() => setView(d)}><Users className="h-3.5 w-3.5" />View students</Button>
      : <Button size="sm" variant="outline" disabled={d.request?.status === 'pending' || !d.mentor_id} onClick={() => setAsk(d)}><Send className="h-3.5 w-3.5" />Request access</Button> },
  ], []);
  return (
    <>
      <PageHeader title="Other classes" description="Need to see students of a division you don’t teach? Ask its class teacher. They decide what to share and for how long." />
      <Tabs className="mb-4" value={tab} onChange={setTab} items={[{ value: 'divisions', label: 'Divisions', icon: Users }, { value: 'mine', label: 'My requests', icon: Send }]} />
      {tab === 'divisions' ? (
        <DataTable columns={cols} data={dir.data} loading={dir.isLoading} pageSize={15} searchPlaceholder="Find division or class teacher…" />
      ) : (
        <Card>
          <CardHeader><div><CardTitle>My requests</CardTitle><CardDescription>Newest first.</CardDescription></div></CardHeader>
          <CardContent>
            {!mine.data?.length ? <p className="text-sm text-muted-foreground">You have not asked for anything yet.</p> : (
              <ul className="divide-y">
                {mine.data.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-start justify-between gap-2 py-3">
                    <div><p className="text-sm font-medium">{r.dept_code} S{r.semester}-{r.division_name} <span className="font-normal text-muted-foreground">· {r.mentor_name}</span></p>
                      <p className="text-xs text-muted-foreground">{r.fields.length ? r.fields.map((f) => LABEL[f]).join(', ') : 'Names & attendance only'} · {fmtDateTime(r.created_at)}</p>
                      {r.decision_note && <p className="mt-1 text-xs">“{r.decision_note}”</p>}</div>
                    <div className="text-right"><StatusBadge value={r.status} />{r.status === 'approved' && <p className="mt-1 text-[11px] text-muted-foreground">until {fmtDateTime(r.expires_at)}</p>}</div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      )}
      {ask && <RequestDialog division={ask} onClose={() => setAsk(null)} />}
      {view && <DivisionStudents division={view} onClose={() => setView(null)} />}
    </>
  );
}
