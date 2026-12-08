import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Download, FileSpreadsheet, GraduationCap, Presentation, ClipboardList, UploadCloud, XCircle } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Select, Field } from '@/components/ui/form';
import { PageHeader } from '@/components/ui/misc';
import { CredentialsDialog } from '@/components/CredentialsDialog';
import { cn } from '@/lib/utils';

/** One reusable panel: download template → choose file → validate (dry-run) → import. */
export function ImportPanel({ kind, title, description, icon: Icon, extra, query, disabled, onDone }) {
  const toast = useToast();
  const input = useRef(null);
  const [file, setFile] = useState(null);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState(null);
  const [valid, setValid] = useState(null);
  const [creds, setCreds] = useState(null);

  const pick = (f) => { setFile(f || null); setErrors(null); setValid(null); };
  const run = async (dry) => {
    setBusy(true); setErrors(null);
    try {
      const r = await api.upload(`/excel/import/${kind}`, file, { ...query, dryRun: dry ? '1' : '0' });
      if (dry) { setValid(r.valid); toast.success(`${r.valid} row(s) are valid`, 'Nothing has been saved yet.'); }
      else {
        toast.success(`${r.imported ?? r.valid} row(s) imported`);
        if (r.credentials) setCreds(r.credentials);
        pick(null); if (input.current) input.current.value = ''; onDone?.();
      }
    } catch (e) {
      if (e.details?.length) setErrors(e.details); else toast.error(e);
    } finally { setBusy(false); }
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-3">
          <div className="grid h-9 w-9 place-items-center rounded-lg bg-primary/10 text-primary"><Icon className="h-[18px] w-[18px]" /></div>
          <div><CardTitle>{title}</CardTitle><CardDescription>{description}</CardDescription></div>
        </div>
        <Button size="sm" variant="outline" onClick={() => api.download(`/excel/template/${kind}`, `${kind}_template.xlsx`).catch(toast.error)}><Download className="h-3.5 w-3.5" />Template</Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {extra}
        <div onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={(e) => { e.preventDefault(); setDrag(false); pick(e.dataTransfer.files[0]); }}
          onClick={() => input.current?.click()} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && input.current?.click()}
          className={cn('flex cursor-pointer flex-col items-center gap-1.5 rounded-lg border-2 border-dashed px-4 py-8 text-center transition-colors', drag ? 'border-primary bg-primary/5' : 'hover:bg-muted/50')}>
          <UploadCloud className="h-6 w-6 text-muted-foreground" />
          <p className="text-sm font-medium">{file ? file.name : 'Drop an .xlsx file or click to browse'}</p>
          <p className="text-xs text-muted-foreground">{file ? `${(file.size / 1024).toFixed(1)} KB` : 'Max 5 MB · up to 1000 rows · first sheet is read'}</p>
          <input ref={input} type="file" hidden accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => pick(e.target.files[0])} />
        </div>
        <div className="flex gap-2">
          <Button variant="outline" disabled={!file || disabled || busy} loading={busy} onClick={() => run(true)}><CheckCircle2 className="h-4 w-4" />Validate only</Button>
          <Button disabled={!file || disabled || busy} onClick={() => run(false)}>Import</Button>
          {valid != null && <span className="ml-auto self-center text-xs text-success">✓ {valid} valid rows — ready to import</span>}
        </div>
        {errors && (
          <div className="overflow-hidden rounded-lg border border-destructive/30">
            <p className="flex items-center gap-2 bg-destructive/10 px-3 py-2 text-xs font-medium text-destructive"><XCircle className="h-4 w-4" />{errors.length} problem(s) — nothing was imported. Fix the rows and upload again.</p>
            <div className="max-h-56 overflow-y-auto scroll-thin">
              <table className="w-full text-xs"><thead className="bg-muted/50 text-left text-muted-foreground"><tr><th className="px-3 py-1.5">Row</th><th className="px-3 py-1.5">Field</th><th className="px-3 py-1.5">Problem</th></tr></thead>
                <tbody className="divide-y">{errors.slice(0, 200).map((e, i) => <tr key={i}><td className="px-3 py-1.5 font-mono">{e.row}</td><td className="px-3 py-1.5 font-mono">{e.field}</td><td className="px-3 py-1.5">{e.message}</td></tr>)}</tbody></table>
            </div>
          </div>
        )}
      </CardContent>
      {creds && <CredentialsDialog open rows={creds} onClose={() => setCreds(null)} title={`${creds.length} accounts created`} />}
    </Card>
  );
}

export default function BulkExcelImport() {
  const [examId, setExamId] = useState('');
  const exams = useQuery({ queryKey: ['admin', 'exams'], queryFn: () => api.get('/admin/exams') });
  return (
    <>
      <PageHeader title="Bulk Excel import" description="Download a template, fill it in, then upload. Files are validated completely before anything is saved." />
      <div className="grid gap-4 xl:grid-cols-2">
        <ImportPanel kind="students" title="Students" description="Enrollment numbers and one-time passwords are generated per row" icon={GraduationCap} />
        <ImportPanel kind="professors" title="Professors" description="Employee IDs and one-time passwords are generated per row" icon={Presentation} />
        <div className="xl:col-span-2">
          <ImportPanel kind="marks" title="Marks" description="Upload scores for one exam (enrollment_no + marks)" icon={ClipboardList} query={{ examId }} disabled={!examId}
            extra={<Field label="Exam"><Select value={examId} onChange={(e) => setExamId(e.target.value)}><option value="">Select an exam…</option>{(exams.data || []).map((x) => <option key={x.id} value={x.id}>{x.dept_code} S{x.semester} · {x.subject_code} · {x.name} (max {x.max_marks})</option>)}</Select></Field>} />
        </div>
      </div>
    </>
  );
}
