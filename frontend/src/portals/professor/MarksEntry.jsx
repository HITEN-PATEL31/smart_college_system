import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileSpreadsheet, PenLine, Save } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input, Select, Field } from '@/components/ui/form';
import { PageHeader, EmptyState, Skeleton } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { ImportPanel } from '@/portals/admin/BulkExcelImport';
import { fmtDate } from '@/lib/utils';
import { StudentInfoDialog } from '@/components/StudentInfoDialog';

export default function MarksEntry() {
  const toast = useToast(); const qc = useQueryClient();
  const [tab, setTab] = useState('manual');
  const [examId, setExamId] = useState('');
  const [vals, setVals] = useState({});
  const [info, setInfo] = useState(null);
  const exams = useQuery({ queryKey: ['prof', 'exams'], queryFn: () => api.get('/professor/exams') });
  useEffect(() => { if (!examId && exams.data?.[0]) setExamId(String(exams.data[0].id)); }, [exams.data, examId]);
  const sheet = useQuery({ queryKey: ['prof', 'marks', examId], queryFn: () => api.get(`/professor/exams/${examId}/marks`), enabled: !!examId });
  useEffect(() => { if (sheet.data) setVals(Object.fromEntries(sheet.data.rows.map((r) => [r.student_id, r.marks ?? '']))); }, [sheet.data]);

  const max = sheet.data?.exam.max_marks;
  const invalid = (v) => v !== '' && (Number.isNaN(+v) || +v < 0 || +v > max);
  const anyInvalid = useMemo(() => Object.values(vals).some(invalid), [vals, max]); // eslint-disable-line
  const dirty = sheet.data?.rows.some((r) => String(vals[r.student_id] ?? '') !== String(r.marks ?? ''));

  const save = useMutation({
    mutationFn: () => api.put(`/professor/exams/${examId}/marks`, { entries: sheet.data.rows.map((r) => ({ studentId: r.student_id, marks: vals[r.student_id] === '' ? null : +vals[r.student_id] })) }),
    onSuccess: (r) => { toast.success(`${r.saved} marks saved`); qc.invalidateQueries({ queryKey: ['prof', 'marks', examId] }); qc.invalidateQueries({ queryKey: ['prof', 'exams'] }); },
    onError: (e) => toast.error(e),
  });
  const exam = exams.data?.find((e) => String(e.id) === examId);
  const entered = Object.values(vals).filter((v) => v !== '').length;
  const onEnter = (e) => { if (e.key === 'Enter') { e.preventDefault(); const inputs = [...document.querySelectorAll('[data-mark]')]; inputs[inputs.indexOf(e.target) + 1]?.focus(); } };

  return (
    <>
      <PageHeader title="Marks entry" description="Type scores row by row (Enter moves down) or upload an Excel sheet. You see only the divisions you teach." />
      <Card className="mb-4"><CardContent className="grid gap-3 sm:grid-cols-[2fr_auto] sm:items-end">
        <Field label="Exam"><Select value={examId} onChange={(e) => setExamId(e.target.value)}>{(exams.data || []).map((x) => <option key={x.id} value={x.id}>{x.code} · {x.subject_name} — {x.name} ({fmtDate(x.exam_date)})</option>)}</Select></Field>
        <Tabs value={tab} onChange={setTab} items={[{ value: 'manual', label: 'Manual', icon: PenLine }, { value: 'excel', label: 'Excel upload', icon: FileSpreadsheet }]} />
      </CardContent></Card>
      {!examId ? <EmptyState title="No exams for your subjects yet" hint="Ask the administrator to schedule an exam." /> : tab === 'excel' ? (
        <ImportPanel kind="marks" title="Upload marks sheet" description={`Template columns: enrollment_no, marks (max ${max ?? '…'})`} icon={FileSpreadsheet} query={{ examId }} onDone={() => qc.invalidateQueries({ queryKey: ['prof', 'marks', examId] })} />
      ) : sheet.isLoading ? <Skeleton className="h-96" /> : (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b p-3">
            <div className="flex items-center gap-2 text-xs"><Badge tone="primary">Max {max}</Badge><Badge tone={entered === sheet.data.rows.length ? 'success' : 'warning'}>{entered}/{sheet.data.rows.length} entered</Badge>{sheet.data.exam.published && <Badge tone="accent">results published</Badge>}</div>
            <Button loading={save.isPending} disabled={!dirty || anyInvalid} onClick={() => save.mutate()}><Save className="h-4 w-4" />Save marks</Button>
          </div>
          <div className="max-h-[65vh] overflow-y-auto scroll-thin">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-muted/80 text-xs uppercase text-muted-foreground backdrop-blur"><tr><th className="px-3 py-2 text-left font-medium">#</th><th className="px-3 py-2 text-left font-medium">Student</th><th className="px-3 py-2 text-left font-medium">Enrollment</th><th className="px-3 py-2 text-left font-medium">Div</th><th className="px-3 py-2 text-right font-medium">Marks / {max}</th></tr></thead>
              <tbody className="divide-y">
                {sheet.data.rows.map((r, i) => (
                  <tr key={r.student_id} className="hover:bg-muted/30">
                    <td className="px-3 py-1.5 text-xs text-muted-foreground">{i + 1}</td><td className="px-3 py-1.5 font-medium"><button type="button" onClick={() => setInfo(r.student_id)} className="text-left hover:text-primary hover:underline">{r.full_name}</button></td><td className="px-3 py-1.5 font-mono text-xs">{r.enrollment_no}</td><td className="px-3 py-1.5 text-xs text-muted-foreground">{r.division_name || '—'}</td>
                    <td className="px-3 py-1.5 text-right"><Input data-mark type="number" step="0.5" min={0} max={max} value={vals[r.student_id] ?? ''} onKeyDown={onEnter} aria-label={`Marks for ${r.full_name}`}
                      onChange={(e) => setVals((v) => ({ ...v, [r.student_id]: e.target.value }))} className={`ml-auto h-8 w-24 text-right tabular ${invalid(vals[r.student_id] ?? '') ? 'border-destructive ring-1 ring-destructive' : ''}`} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      {info && <StudentInfoDialog studentId={info} onClose={() => setInfo(null)} />}
    </>
  );
}
