import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bed, BookMarked, Briefcase, Bus, Eye, GraduationCap, IndianRupee, UserRound, Users } from 'lucide-react';
import { api } from '@/lib/api';
import { Dialog } from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { Tabs } from '@/components/ui/tabs';
import { Skeleton } from '@/components/ui/misc';
import { fmtDate, money } from '@/lib/utils';

const f2 = (n) => Number(n).toFixed(2);
const mk = (x) => (x ? `${x.obtained}/${x.max}` : '—');
const th = 'px-3 py-1.5 text-left text-[10px] font-medium uppercase tracking-wide text-muted-foreground';
const Row = ({ k, v }) => (<div className="flex justify-between gap-4 text-sm"><span className="text-muted-foreground">{k}</span><span className="text-right font-medium">{v || '—'}</span></div>);
const Block = ({ icon: Icon, title, children }) => (<section className="space-y-2"><h4 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{Icon && <Icon className="h-3.5 w-3.5" />}{title}</h4>{children}</section>);
const Empty = ({ children }) => <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">{children}</p>;
const tone = (p) => (p >= 75 ? 'success' : p >= 65 ? 'warning' : 'danger');

const TRANSPORT_LABEL = { college_bus: 'College bus', public_transport: 'Public transport', two_wheeler: 'Own two-wheeler', car: 'Own car', walk_cycle: 'Walking / cycle' };

/** One parent / guardian: name, occupation, contacts, mails (+ photo). */
function PersonCard({ title, p }) {
  if (!p?.name) return null;
  return (
    <div className="flex gap-3 rounded-lg border p-3">
      {p.photoUrl ? <img src={p.photoUrl} alt="" className="h-20 w-16 shrink-0 rounded-md object-cover" /> : <div className="grid h-20 w-16 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground"><UserRound className="h-5 w-5" /></div>}
      <div className="min-w-0 flex-1 space-y-0.5 text-sm">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{title}</p>
        <p className="font-medium">{p.name}</p>
        <p className="text-xs text-muted-foreground">{p.occupation || '—'}</p>
        <p className="text-xs">{[p.phone, p.phone2].filter(Boolean).join(' · ') || '—'}</p>
        <p className="truncate text-xs text-muted-foreground">{[p.email, p.email2].filter(Boolean).join(' · ')}</p>
      </div>
    </div>
  );
}

/** Details the student filled in on first login (personal book). The Aadhaar number is masked until the viewer asks to see it (audited). */
function StudentDetails({ studentId, x }) {
  const [full, setFull] = useState(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const reveal = async () => { setBusy(true); setErr(''); try { setFull((await api.get(`/mentor/students/${studentId}/aadhaar`)).aadhaar); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  if (!x.completed) return <Empty>The student has not filled in the personal and parent details yet — they are asked on the first login.</Empty>;
  return (
    <div className="space-y-5">
      <div className="grid gap-6 md:grid-cols-2">
        <Block icon={UserRound} title="Personal (mentoring book)">
          <Row k="Name per 12th marksheet" v={x.nameAs12th} /><Row k="Name per Aadhaar card" v={x.nameAsAadhaar} />
          <div className="flex items-center justify-between gap-4 text-sm"><span className="text-muted-foreground">Aadhaar no.</span>
            <span className="flex items-center gap-2 font-mono font-medium">{full ?? x.aadhaarMasked ?? '—'}{x.aadhaarMasked && full == null && <button type="button" onClick={reveal} disabled={busy} className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-sans text-[11px] font-normal text-primary hover:bg-muted"><Eye className="h-3 w-3" />Show</button>}</span></div>
          {err && <p className="text-xs text-destructive">{err}</p>}
          <Row k="Height / weight" v={`${x.heightCm || '—'} cm / ${x.weightKg || '—'} kg`} /><Row k="Serious medical history" v={x.medicalHistory || 'None'} />
          <Row k="Mode of transport" v={TRANSPORT_LABEL[x.transport]} /><Row k="Emergency contact" v={x.emergencyContact} />
        </Block>
        <Block icon={Users} title="Contact & address">
          <Row k="Contact (1) / (2)" v={[x.phone, x.phone2].filter(Boolean).join(' · ')} /><Row k="Mail (1) / (2)" v={[x.email, x.email2].filter(Boolean).join(' · ')} />
          <Row k="Permanent address" v={x.permanentAddress} /><Row k="Local / hostel address" v={x.localAddress} />
          <Row k="Details filled on" v={x.completedAt && fmtDate(x.completedAt)} />
        </Block>
      </div>
      <div className="grid gap-3 md:grid-cols-3"><PersonCard title="Father" p={x.father} /><PersonCard title="Mother" p={x.mother} /><PersonCard title="Local guardian" p={x.guardian} /></div>
    </div>
  );
}

function Semester({ s }) {
  const sm = s.summary;
  return (
    <div className="space-y-2 rounded-xl border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-semibold">Semester {s.semester}</p>
          <Badge tone="neutral">{s.academicYear}</Badge>
          {s.current && <Badge tone="primary">current</Badge>}
          <Badge tone={sm.result === 'PASS' ? 'success' : sm.result === 'FAIL' ? 'danger' : 'warning'}>{sm.result === 'AWAITED' ? 'result awaited' : sm.result}</Badge>
        </div>
        <p className="text-xs text-muted-foreground">Division <b className="text-foreground">{s.division || '—'}</b> · Class teacher <b className="text-foreground">{s.classTeacher || '—'}</b></p>
      </div>
      <div className="scroll-thin overflow-x-auto rounded-lg border">
        <table className="w-full min-w-[720px] text-xs">
          <thead className="bg-muted/60"><tr><th className={th}>Subject</th><th className={th}>Teacher</th><th className={`${th} text-center`}>Credits</th><th className={`${th} text-right`}>Mid</th><th className={`${th} text-right`}>University</th><th className={`${th} text-right`}>Practical</th><th className={`${th} text-right`}>Total</th><th className={`${th} text-center`}>Grade</th><th className={`${th} text-right`}>Attendance</th></tr></thead>
          <tbody className="divide-y">
            {s.subjects.map((x) => (
              <tr key={x.code}>
                <td className="px-3 py-1.5"><p className="font-medium">{x.name}</p><p className="font-mono text-[10px] text-muted-foreground">{x.code}</p></td>
                <td className="px-3 py-1.5">{x.teacher || '—'}</td>
                <td className="tabular px-3 py-1.5 text-center">{x.credits}</td>
                <td className="tabular px-3 py-1.5 text-right">{mk(x.mid)}</td><td className="tabular px-3 py-1.5 text-right">{mk(x.university)}</td><td className="tabular px-3 py-1.5 text-right">{mk(x.practical)}</td><td className="tabular px-3 py-1.5 text-right">{mk(x.total)}</td>
                <td className="px-3 py-1.5 text-center">{x.grade ? <Badge tone="primary">{x.grade}</Badge> : <span className="text-muted-foreground">{x.status === 'pending' ? 'pending' : 'awaited'}</span>}</td>
                <td className="px-3 py-1.5 text-right">{x.attendance ? <Badge tone={tone(x.attendance.pct)}>{x.attendance.pct}%</Badge> : <span className="text-muted-foreground">—</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted-foreground">
        <span>Credits <b className="tabular text-foreground">{sm.credits}</b></span><span>Earned grade points <b className="tabular text-foreground">{sm.earnedPoints}</b></span>
        <span>SPI <b className="tabular text-foreground">{sm.result === 'AWAITED' ? '—' : f2(sm.spi)}</b></span><span>CPI so far <b className="tabular text-foreground">{f2(s.cumulative.cpi)}</b></span>
        {s.mid.max > 0 && <span>Mid-sem total <b className="tabular text-foreground">{s.mid.obtained}/{s.mid.max}</b></span>}
      </div>
    </div>
  );
}

/** Everything the college holds about one student — for an administrator or the student's class teacher. */
export function StudentRecord({ studentId, onClose }) {
  const [tab, setTab] = useState('academics');
  const q = useQuery({ queryKey: ['record', studentId], queryFn: () => api.get(`/mentor/students/${studentId}/record`) });
  const d = q.data; const s = d?.student;
  return (
    <Dialog open onClose={onClose} title={s ? s.name : 'Student record'} className="max-w-4xl"
      description={s && `${s.enrollmentNo} · ${s.programme} · batch ${s.batchYear} · semester ${s.semester}${s.division ? ` · division ${s.division}` : ''}`}>
      {!d ? <Skeleton className="h-72" /> : (
        <div className="space-y-4">
          {s.remark && <p className="rounded-lg bg-warning/10 px-3 py-2 text-sm text-warning"><b>Office remark:</b> {s.remark}</p>}
          <div className="grid gap-3 sm:grid-cols-4">
            {[['CPI', d.overview.cpi != null ? f2(d.overview.cpi) : '—'], ['Credits earned', d.overview.earnedCredits], ['Semesters on record', d.overview.semestersOnRecord], ['Fees outstanding', money(d.overview.outstandingFees)]].map(([k, v]) => (
              <div key={k} className="rounded-xl border p-3"><p className="text-[11px] uppercase tracking-wide text-muted-foreground">{k}</p><p className="tabular text-lg font-semibold">{v}</p></div>
            ))}
          </div>
          <Tabs value={tab} onChange={setTab} items={[{ value: 'academics', label: 'Semester-wise results', icon: GraduationCap }, { value: 'personal', label: 'Personal & family', icon: UserRound }, { value: 'fees', label: 'Fees', icon: IndianRupee }, { value: 'campus', label: 'Hostel · Library · Transport · Placement', icon: Briefcase }]} />

          {tab === 'academics' && (
            <div className="space-y-3">{d.semesters.length === 0 ? <Empty>No results released yet.</Empty> : [...d.semesters].reverse().map((x) => <Semester key={x.semester} s={x} />)}</div>
          )}

          {tab === 'personal' && (
            <div className="space-y-6">
            <div className="grid gap-6 md:grid-cols-2">
              <Block icon={UserRound} title="Student">
                <Row k="Enrollment no." v={s.enrollmentNo} /><Row k="Department" v={s.departmentName} /><Row k="Programme" v={s.programme} /><Row k="Batch" v={s.batchYear} />
                <Row k="Division" v={s.division} /><Row k="Account status" v={s.status} /><Row k="Class teacher" v={s.classTeacher} /><Row k="Gender" v={s.gender} /><Row k="Date of birth" v={s.dob && fmtDate(s.dob)} /><Row k="Blood group" v={s.bloodGroup} />
              </Block>
              <Block icon={Users} title="Contact & family">
                <Row k="Phone" v={s.phone} /><Row k="Email" v={s.email} /><Row k="Address" v={s.address} />
                <Row k="Guardian" v={s.guardian.name} /><Row k="Guardian phone" v={s.guardian.phone} />
                {d.parents.map((p) => <Row key={p.email || p.full_name} k={`Parent portal (${p.relation})`} v={`${p.full_name}${p.phone ? ` · ${p.phone}` : ''}`} />)}
              </Block>
            </div>
            <StudentDetails studentId={studentId} x={d.details} />
            </div>
          )}

          {tab === 'fees' && (
            <div className="space-y-4">
              <Block icon={IndianRupee} title="Invoices">
                {d.fees.invoices.length === 0 ? <Empty>No fee invoices.</Empty> : (
                  <div className="overflow-hidden rounded-lg border"><table className="w-full text-xs"><thead className="bg-muted/60"><tr><th className={th}>Fee</th><th className={th}>Sem</th><th className={`${th} text-right`}>Amount</th><th className={`${th} text-right`}>Paid</th><th className={`${th} text-right`}>Due</th><th className={th}>Due date</th></tr></thead>
                    <tbody className="divide-y">{d.fees.invoices.map((i) => <tr key={i.id}><td className="px-3 py-1.5">{i.name}</td><td className="px-3 py-1.5">{i.semester}</td><td className="tabular px-3 py-1.5 text-right">{money(i.amount)}</td><td className="tabular px-3 py-1.5 text-right">{money(i.paid_amount)}</td>
                      <td className="px-3 py-1.5 text-right"><Badge tone={i.amount - i.paid_amount > 0 ? 'warning' : 'success'}>{money(i.amount - i.paid_amount)}</Badge></td><td className="px-3 py-1.5">{fmtDate(i.due_date)}</td></tr>)}</tbody></table></div>
                )}
              </Block>
              <Block title="Payments">
                {d.fees.payments.length === 0 ? <Empty>No payments yet.</Empty> : (
                  <div className="overflow-hidden rounded-lg border"><table className="w-full text-xs"><tbody className="divide-y">{d.fees.payments.map((p) => <tr key={p.receipt_no}><td className="px-3 py-1.5 font-mono">{p.receipt_no}</td><td className="px-3 py-1.5">{p.fee}</td><td className="px-3 py-1.5 capitalize">{p.mode}</td><td className="tabular px-3 py-1.5 text-right">{money(p.amount)}</td><td className="px-3 py-1.5">{fmtDate(p.paid_at)}</td></tr>)}</tbody></table></div>
                )}
              </Block>
            </div>
          )}

          {tab === 'campus' && (
            <div className="grid gap-6 md:grid-cols-2">
              <Block icon={Bed} title="Hostel">{d.hostel ? <><Row k="Hostel" v={d.hostel.hostel} /><Row k="Room" v={d.hostel.room_no} /><Row k="Since" v={fmtDate(d.hostel.from_date)} /></> : <Empty>Not in the hostel.</Empty>}</Block>
              <Block icon={Bus} title="Transport">{d.transport ? <><Row k="Route" v={d.transport.route} /><Row k="Vehicle" v={d.transport.vehicle_no} /><Row k="Stop" v={`${d.transport.stop} · ${String(d.transport.pickup_time).slice(0, 5)}`} /></> : <Empty>No transport pass.</Empty>}</Block>
              <Block icon={BookMarked} title="Library loans">
                {d.library.length === 0 ? <Empty>No books issued.</Empty> : <ul className="space-y-1 text-sm">{d.library.map((l, i) => <li key={i} className="flex justify-between gap-3"><span>{l.title}</span><span className="text-xs text-muted-foreground">{l.returned_on ? `returned ${fmtDate(l.returned_on)}` : `due ${fmtDate(l.due_on)}`}{Number(l.fine) > 0 ? ` · fine ${money(l.fine)}` : ''}</span></li>)}</ul>}
              </Block>
              <Block icon={Briefcase} title="Placements">
                {d.placements.length === 0 ? <Empty>No applications.</Empty> : <ul className="space-y-1 text-sm">{d.placements.map((p, i) => <li key={i} className="flex justify-between gap-3"><span>{p.company} — {p.title}</span><Badge tone={p.status === 'selected' ? 'success' : 'neutral'}>{p.status}</Badge></li>)}</ul>}
              </Block>
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}
