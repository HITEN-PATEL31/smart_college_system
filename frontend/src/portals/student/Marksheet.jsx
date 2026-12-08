import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Award, ClipboardList, FileText, Printer } from 'lucide-react';
import { api } from '@/lib/api';
import { useSite } from '@/context/ThemeContext';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import { Tabs } from '@/components/ui/tabs';
import { PageHeader, Skeleton, EmptyState } from '@/components/ui/misc';
import { fmtDate } from '@/lib/utils';

const monthYear = (d) => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }) : '');
const ordinal = (n) => `${n}${['th', 'st', 'nd', 'rd'][(n % 100 >> 3) ^ 1 && n % 10 < 4 ? n % 10 : 0]}`;
const f2 = (n) => Number(n).toFixed(2);

/** Letterhead shared by both sheets. Uses the college's own branding. */
function Letterhead({ title }) {
  const { site } = useSite(); const b = site.branding;
  return (
    <div className="border-b-2 border-foreground/70 pb-3 text-center">
      <div className="flex items-center justify-center gap-3">
        {b.logoUrl && <img src={b.logoUrl} alt="" className="h-12 w-12 object-contain" />}
        <p className="text-xl font-bold tracking-wide">{b.collegeName}</p>
      </div>
      <p className="mt-2 text-sm font-bold uppercase tracking-widest">{title}</p>
    </div>
  );
}

function StudentBlock({ s, sem, extra }) {
  const rows = [['Name', s.name], ['Enrollment No.', s.enrollmentNo], ['Programme', s.programme], ['Semester', `${ordinal(sem.semester)} Semester${s.division && sem.semester === s.semester ? ` · Division ${s.division}` : ''}`]];
  return (
    <div className="flex items-start justify-between gap-4 py-3 text-sm">
      <dl className="space-y-1">
        {rows.map(([k, v]) => <div key={k} className="flex gap-2"><dt className="w-32 shrink-0 text-muted-foreground">{k}</dt><dd className="font-semibold">: {v}</dd></div>)}
        {extra}
      </dl>
      {s.photoUrl && <img src={s.photoUrl} alt="" className="h-24 w-20 rounded border object-cover" />}
    </div>
  );
}

const th = 'border border-foreground/40 px-3 py-1.5 text-left text-xs font-bold uppercase';
const td = 'border border-foreground/30 px-3 py-1.5';

const L = 'border-foreground/60'; // every line of the statement is the same weight, like the printed certificate

/** "Statement of Marks / Grade" — one semester, laid out like the university certificate: subjects and grades on the left in fixed columns,
 *  grading scheme on the right, performance boxes underneath. Practical marks never appear. */
function Statement({ data, sem }) {
  const { site } = useSite(); const b = site.branding;
  const { student: s, bands } = data;
  const sm = sem.summary; const cu = sem.cumulative;
  const filler = Math.max(0, 7 - sem.subjects.length); // keeps the box the same height for every semester
  const cell = `border-x ${L} px-3 py-2`;
  return (
    <div className="scroll-thin mx-auto max-w-5xl overflow-x-auto rounded-lg border bg-card p-5 print:max-w-none print:border-0 print:p-0">
      <div className="min-w-[760px]">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            {b.logoUrl && <img src={b.logoUrl} alt="" className="h-16 w-16 shrink-0 object-contain" />}
            <div><p className="text-2xl font-extrabold tracking-wide">{b.collegeName}</p><p className="text-sm font-bold uppercase tracking-widest">Statement of Marks / Grade</p></div>
          </div>
          <div className="text-right text-sm"><p className="text-muted-foreground">Enrollment No.</p><p className="text-lg font-bold">{s.enrollmentNo}</p></div>
        </div>

        <div className="mt-4 space-y-1 text-sm">
          <p>Certificate showing the grade obtained by Shri / Smt. / Kumari</p>
          <p><b className="uppercase">{s.name}</b> of {b.collegeName}</p>
          <p>In each head of passing at the <b className="uppercase">{s.programme} Semester - {ordinal(sem.semester)}</b> Examination held in <b>{monthYear(sem.heldOn) || '—'}</b>{s.division && sem.semester === s.semester ? <> · Division <b>{s.division}</b></> : null}</p>
        </div>

        <div className={`mt-3 grid grid-cols-[minmax(0,1fr)_270px] border ${L}`}>
          {/* ---------- left: subjects, then the two performance boxes ---------- */}
          <div className={`flex flex-col border-r ${L}`}>
            <table className="w-full table-fixed border-collapse text-sm">
              <colgroup><col style={{ width: '16%' }} /><col /><col style={{ width: '14%' }} /><col style={{ width: '14%' }} /></colgroup>
              <thead><tr className={`border-b ${L} bg-muted/50 text-sm font-bold`}>
                <th className="px-3 py-2 text-left">Course code</th><th className={`border-l ${L} px-3 py-2 text-left`}>Subject name</th>
                <th className={`border-l ${L} px-2 py-2 text-center`}>Course credit</th><th className={`border-l ${L} px-2 py-2 text-center`}>Grade</th></tr></thead>
              <tbody>
                {sem.subjects.map((x) => (
                  <tr key={x.code}>
                    <td className="px-3 py-2 font-mono text-xs">{x.code} :</td>
                    <td className={`${cell} uppercase`}>{x.name}</td>
                    <td className={`${cell} text-center tabular`}>{x.credits}</td>
                    <td className={`${cell} border-r-0 text-center font-bold tabular`}>{x.status === 'graded' ? x.grade : <span className="text-[11px] font-normal text-muted-foreground">{x.status === 'pending' ? 'being finalised' : 'awaited'}</span>}</td>
                  </tr>
                ))}
                {filler > 0 && <tr style={{ height: filler * 37 }}><td /><td className={`border-x ${L}`} /><td className={`border-r ${L}`} /><td /></tr>}
              </tbody>
            </table>
            <div className={`mt-auto grid grid-cols-2 gap-4 border-t ${L} p-3 text-xs`}>
              <table className={`w-full table-fixed border-collapse border ${L} text-center`}>
                <caption className="pb-1 text-left text-[11px] font-bold uppercase">Current semester performance</caption>
                <thead><tr className="bg-muted/50"><th className={`border ${L} px-1 py-1.5`}>Credits</th><th className={`border ${L} px-1 py-1.5`}>Earned grade points</th><th className={`border ${L} px-1 py-1.5`}>SPI</th></tr></thead>
                <tbody><tr className="text-base font-bold"><td className={`border ${L} py-2 tabular`}>{sm.credits}</td><td className={`border ${L} py-2 tabular`}>{sm.earnedPoints}</td><td className={`border ${L} py-2 tabular`}>{sm.result === 'AWAITED' ? '—' : f2(sm.spi)}</td></tr></tbody>
              </table>
              <table className={`w-full table-fixed border-collapse border ${L} text-center`}>
                <caption className="pb-1 text-left text-[11px] font-bold uppercase">Cumulative performance</caption>
                <thead><tr className="bg-muted/50"><th className={`border ${L} px-1 py-1.5`}>Earned credits</th><th className={`border ${L} px-1 py-1.5`}>Earned grade points</th><th className={`border ${L} px-1 py-1.5`}>CPI</th></tr></thead>
                <tbody><tr className="text-base font-bold"><td className={`border ${L} py-2 tabular`}>{cu.credits}</td><td className={`border ${L} py-2 tabular`}>{cu.earnedPoints}</td><td className={`border ${L} py-2 tabular`}>{f2(cu.cpi)}</td></tr></tbody>
              </table>
            </div>
          </div>

          {/* ---------- right: remarks / grading scheme ---------- */}
          <div className="flex flex-col text-xs">
            <p className={`border-b ${L} bg-muted/50 px-3 py-2 text-center text-sm font-bold`}>Remarks</p>
            <table className="w-full table-fixed border-collapse text-center">
              <colgroup><col style={{ width: '30%' }} /><col /><col style={{ width: '27%' }} /></colgroup>
              <thead><tr className={`border-b ${L} text-[11px] font-bold`}><th className="px-1 py-1.5">Grading scheme</th><th className={`border-x ${L} px-1 py-1.5`}>Percentage according to grade</th><th className="px-1 py-1.5">Grade points</th></tr></thead>
              <tbody>{bands.map((g) => (
                <tr key={g.grade} className="h-8"><td className="font-bold">{g.grade}</td><td className={`border-x ${L} tabular`}>{g.fromPct === g.toPct ? `${g.fromPct}` : g.fromPct === 0 ? `< ${g.toPct + 1}` : `${g.fromPct}–${g.toPct}`}</td><td className="tabular">{g.points}</td></tr>
              ))}</tbody>
            </table>
            <p className={`border-t ${L} px-3 py-2 text-[11px] leading-snug text-muted-foreground`}>All examinations of a course ({data.totalMarks} marks) are treated as 100 % and the grade is given on that percentage.</p>
            <p className={`mt-auto border-t ${L} px-3 py-3 text-base font-bold`}>RESULT : <span className={sm.result === 'FAIL' ? 'text-destructive' : ''}>{sm.result}</span></p>
          </div>
        </div>

        <div className="mt-4 flex items-end justify-between gap-4 text-sm">
          <div className="space-y-1"><p>Issued Date : <b>{fmtDate(data.issuedOn)}</b></p><p className="text-xs"><b>Note :</b> No change in any entry is to be made except by the authority issuing the certificate. Any infringement will be severely dealt with.</p></div>
          {s.photoUrl && <img src={s.photoUrl} alt="" className="h-20 w-16 rounded border object-cover" />}
          <div className="text-center"><div className="mb-1 h-10 w-44 border-b border-foreground/60" /><p className="text-xs font-semibold">Registrar</p></div>
        </div>
      </div>
    </div>
  );
}

/** Separate sheet for the Mid-Semester examination (marks as scored, e.g. 15 / 30). */
function MidSheet({ data, sem }) {
  const m = sem.mid; const s = data.student;
  return (
    <div className="mx-auto max-w-3xl rounded-lg border bg-card p-6 print:max-w-none print:border-0 print:p-0">
      <Letterhead title="Mid Semester Examination Result" />
      <StudentBlock s={s} sem={sem} />
      {m.subjects.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">Mid-semester marks for this semester have not been released yet.</p> : (
        <table className="w-full border-collapse text-sm">
          <thead><tr className="bg-muted/60"><th className={th}>Course code</th><th className={th}>Subject name</th><th className={`${th} text-right`}>Marks obtained</th><th className={`${th} text-right`}>Maximum</th></tr></thead>
          <tbody>
            {m.subjects.map((x) => <tr key={x.code}><td className={`${td} font-mono text-xs`}>{x.code}</td><td className={td}>{x.name}</td><td className={`${td} text-right font-bold tabular`}>{x.obtained}</td><td className={`${td} text-right tabular`}>{x.max}</td></tr>)}
            <tr className="bg-muted/40 font-bold"><td className={td} colSpan={2}>Total</td><td className={`${td} text-right tabular`}>{m.obtained}</td><td className={`${td} text-right tabular`}>{m.max}</td></tr>
          </tbody>
        </table>
      )}
      <div className="mt-6 flex items-end justify-between gap-4 text-sm">
        <p className="text-xs text-muted-foreground">Date of issue: {fmtDate(data.issuedOn)}{m.max ? ` · ${((m.obtained / m.max) * 100).toFixed(1)}%` : ''}</p>
        <div className="text-center"><div className="mb-1 h-8 w-40 border-b border-foreground/60" /><p className="text-xs font-semibold">Registrar</p></div>
      </div>
    </div>
  );
}

export default function Marksheet() {
  const q = useQuery({ queryKey: ['stu', 'transcript'], queryFn: () => api.get('/student/transcript') });
  const [tab, setTab] = useState('statement'); const [semSel, setSemSel] = useState(null);
  if (q.isLoading) return <Skeleton className="h-96" />;
  const data = q.data; const sems = data.semesters;
  const sem = sems.find((x) => x.semester === Number(semSel)) || sems[sems.length - 1];
  return (
    <>
      <PageHeader title="Marksheet" description="Only released results appear here."
        actions={sem && <div className="flex gap-2 print:hidden">
          <Select className="w-44" value={sem.semester} onChange={(e) => setSemSel(e.target.value)} aria-label="Semester">{sems.map((x) => <option key={x.semester} value={x.semester}>Semester {x.semester}</option>)}</Select>
          <Button variant="outline" onClick={() => window.print()}><Printer className="h-4 w-4" />Print</Button></div>} />
      {!sem ? <EmptyState icon={Award} title="No results released yet" hint="You'll see your marks here as soon as the college releases them." /> : (
        <>
          <Tabs className="mb-4 print:hidden" value={tab} onChange={setTab} items={[{ value: 'statement', label: 'Statement of marks / grade', icon: FileText }, { value: 'mid', label: 'Mid-semester result', icon: ClipboardList }]} />
          {tab === 'statement' ? <Statement data={data} sem={sem} /> : <MidSheet data={data} sem={sem} />}
        </>
      )}
    </>
  );
}
