import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock, FileText, Lock, Phone, ShieldCheck, UserRound } from 'lucide-react';
import { StudentRecord } from '@/components/StudentRecord';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/form';
import { Badge } from '@/components/ui/badge';
import { Progress, Skeleton } from '@/components/ui/misc';
import { fmtDate, fmtDateTime, money } from '@/lib/utils';

const LABEL = { contact: 'Phone & email', guardian: 'Guardian name & phone', address: 'Home address', photo: 'Photo', academics: 'Full attendance & marks' };
const tone = (p) => (p >= 75 ? 'success' : p >= 65 ? 'warning' : 'danger');

const Section = ({ title, children }) => (<div className="space-y-1.5"><p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{title}</p>{children}</div>);
const Row = ({ k, v }) => (<div className="flex justify-between gap-4 text-sm"><span className="text-muted-foreground">{k}</span><span className="text-right font-medium">{v || '—'}</span></div>);

function Attendance({ rows }) {
  return (
    <div className="space-y-2">
      {rows.map((a) => (
        <div key={a.id}>
          <div className="mb-1 flex justify-between text-xs"><span>{a.name} <span className="font-mono text-muted-foreground">{a.code}</span></span><span className="tabular font-semibold">{a.total ? `${a.pct}%` : '—'} <span className="font-normal text-muted-foreground">({a.attended}/{a.total})</span></span></div>
          <Progress value={a.pct} tone={tone(a.pct)} />
        </div>
      ))}
      {rows.length === 0 && <p className="text-xs text-muted-foreground">No classes recorded yet.</p>}
    </div>
  );
}

/** Request form for the fields a subject teacher does not yet have. */
function RequestForm({ student, have, onDone }) {
  const toast = useToast();
  const options = Object.keys(LABEL).filter((f) => !have.includes(f));
  const [fields, setFields] = useState([]); const [reason, setReason] = useState('');
  const send = useMutation({
    mutationFn: () => api.post('/mentor/requests', { studentId: student.id, fields, reason }),
    onSuccess: () => { toast.success('Request sent', `Sent to ${student.classTeacher || 'the class teacher'}.`); onDone(); },
    onError: (e) => toast.error(e.message),
  });
  if (!options.length) return null;
  return (
    <div className="space-y-3 rounded-lg border border-dashed p-3">
      <p className="flex items-center gap-2 text-sm font-medium"><Lock className="h-4 w-4 text-muted-foreground" />Need more about this student?</p>
      <p className="text-xs text-muted-foreground">Only the class teacher{student.classTeacher ? ` (${student.classTeacher})` : ''} can share more. Ask — they can approve for a few days.</p>
      <div className="flex flex-wrap gap-2">
        {options.map((f) => (
          <label key={f} className={`cursor-pointer rounded-lg border px-2.5 py-1 text-xs ${fields.includes(f) ? 'border-primary bg-primary/10 text-primary' : ''}`}>
            <input type="checkbox" className="mr-1.5" checked={fields.includes(f)} onChange={() => setFields((x) => (x.includes(f) ? x.filter((y) => y !== f) : [...x, f]))} />{LABEL[f]}
          </label>
        ))}
      </div>
      <Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why do you need it? e.g. calling the guardian about repeated absences" maxLength={300} />
      <Button size="sm" loading={send.isPending} disabled={!fields.length || reason.trim().length < 5} onClick={() => send.mutate()}>Send request</Button>
    </div>
  );
}

/** Shows exactly what the signed-in professor/admin is entitled to see about one student. */
export function StudentInfoDialog({ studentId, onClose }) {
  const qc = useQueryClient(); const [full, setFull] = useState(false);
  const q = useQuery({ queryKey: ['mentor', 'student', studentId], queryFn: () => api.get(`/mentor/students/${studentId}`) });
  const d = q.data; const s = d?.student;
  const refresh = () => qc.invalidateQueries({ queryKey: ['mentor'] });
  return (
    <Dialog open onClose={onClose} title={s ? s.fullName : 'Student'} className="max-w-xl"
      description={s && `${s.enrollmentNo} · ${s.deptCode} S${s.semester}${s.division ? ` · Division ${s.division.name}` : ''}`}>
      {!d ? <Skeleton className="h-64" /> : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={d.access === 'teacher' ? 'neutral' : 'success'}><ShieldCheck className="h-3 w-3" />{d.access === 'teacher' ? 'Subject teacher view' : d.access === 'mentor' ? 'You are the class teacher' : 'Administrator view'}</Badge>
            {s.classTeacher && <Badge tone="primary"><UserRound className="h-3 w-3" />Class teacher: {s.classTeacher}</Badge>}
            {d.access !== 'teacher' && <Button size="sm" variant="soft" className="ml-auto" onClick={() => setFull(true)}><FileText className="h-3.5 w-3.5" />Full record</Button>}
            {d.grantExpiresAt && d.granted?.length > 0 && <Badge tone="accent"><Clock className="h-3 w-3" />Shared until {fmtDateTime(d.grantExpiresAt)}</Badge>}
          </div>

          <Section title={d.access === 'teacher' && !d.granted.includes('academics') ? 'Attendance in your subjects' : 'Attendance'}><Attendance rows={d.attendance} /></Section>

          {d.contact && <Section title="Contact"><Row k="Phone" v={d.contact.phone} /><Row k="Email" v={d.contact.email} /></Section>}
          {d.guardian && (
            <Section title="Guardian">
              <Row k="Name" v={d.guardian.name} />
              <Row k="Phone" v={d.guardian.phone && <a className="inline-flex items-center gap-1 text-primary hover:underline" href={`tel:${d.guardian.phone}`}><Phone className="h-3 w-3" />{d.guardian.phone}</a>} />
            </Section>
          )}
          {'address' in d && <Section title="Address"><p className="text-sm">{d.address || '—'}</p></Section>}
          {d.personal && <Section title="Personal"><Row k="Date of birth" v={d.personal.dob && fmtDate(d.personal.dob)} /><Row k="Blood group" v={d.personal.bloodGroup} /></Section>}
          {d.fees && <Section title="Fees"><Row k="Outstanding" v={money(d.fees.outstanding)} /></Section>}
          {d.marks && (
            <Section title={`Results — GPA ${d.marks.gpa.toFixed(2)}`}>
              <div className="overflow-hidden rounded-lg border"><table className="w-full text-xs">
                <thead className="bg-muted/60 text-[10px] uppercase text-muted-foreground"><tr><th className="px-3 py-1.5 text-left font-medium">Subject</th><th className="px-2 py-1.5 text-right font-medium">Mid</th><th className="px-2 py-1.5 text-right font-medium">Univ.</th>{d.access !== 'teacher' && <th className="px-2 py-1.5 text-right font-medium">Pract.</th>}{d.access !== 'teacher' && <th className="px-2 py-1.5 text-right font-medium">Total</th>}<th className="px-2 py-1.5 text-right font-medium">Grade</th></tr></thead>
                <tbody className="divide-y">
                  {d.marks.subjects.map((m) => { const f = (x) => (x ? `${x.obtained}/${x.max}` : '—'); return (
                    <tr key={m.code}><td className="px-3 py-1.5">{m.name}</td><td className="tabular px-2 py-1.5 text-right">{f(m.mid)}</td><td className="tabular px-2 py-1.5 text-right">{f(m.university)}</td>{d.access !== 'teacher' && <td className="tabular px-2 py-1.5 text-right">{f(m.practical)}</td>}{d.access !== 'teacher' && <td className="tabular px-2 py-1.5 text-right">{f(m.total)}</td>}<td className="px-2 py-1.5 text-right">{m.grade ? <Badge tone="primary">{m.grade}</Badge> : <span className="text-muted-foreground">{m.status === 'pending' ? 'pending' : '—'}</span>}</td></tr>); })}
                </tbody></table></div>
            </Section>
          )}

          {d.access === 'teacher' && (
            d.pendingRequest
              ? <div className="rounded-lg bg-warning/10 px-3 py-2 text-xs text-warning">Request pending with {s.classTeacher}: {d.pendingRequest.fields.map((f) => LABEL[f]).join(', ')}.</div>
              : <RequestForm student={s} have={d.granted} onDone={refresh} />
          )}
        </div>
      )}
      {full && <StudentRecord studentId={studentId} onClose={() => setFull(false)} />}
    </Dialog>
  );
}
