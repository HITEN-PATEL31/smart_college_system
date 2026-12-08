import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, Droplet, GraduationCap, Pencil, Phone, MapPin, Cake, Users } from 'lucide-react';
import { api } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';
import { useSite } from '@/context/ThemeContext';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/form';
import { KeyValue, PageHeader, Skeleton } from '@/components/ui/misc';
import { fmtDate, initials } from '@/lib/utils';

export default function DigitalId() {
  const { site } = useSite();
  const toast = useToast(); const qc = useQueryClient();
  const fileRef = useRef(null);
  const q = useQuery({ queryKey: ['stu', 'profile'], queryFn: () => api.get('/student/profile') });
  const [edit, setEdit] = useState(false); const [f, setF] = useState({});
  const upd = useMutation({ mutationFn: () => api.patch('/student/profile', Object.fromEntries(Object.entries(f).filter(([, v]) => v))), onSuccess: () => { toast.success('Profile updated'); setEdit(false); qc.invalidateQueries({ queryKey: ['stu', 'profile'] }); }, onError: (e) => toast.error(e.message, e.details?.map((d) => d.path).join(', ')) });
  const photo = useMutation({ mutationFn: (file) => api.upload('/student/profile/photo', file), onSuccess: () => { toast.success('Photo updated'); qc.invalidateQueries({ queryKey: ['stu', 'profile'] }); }, onError: toast.error });
  if (q.isLoading) return <Skeleton className="h-96" />;
  const p = q.data; const b = site.branding;

  return (
    <>
      <PageHeader title="My digital ID" description="Your verified student profile." actions={<Button variant="outline" onClick={() => { setF({ phone: p.phone || '', address: p.address || '', guardianName: p.guardian_name || '', guardianPhone: p.guardian_phone || '' }); setEdit(true); }}><Pencil className="h-4 w-4" />Edit contact details</Button>} />
      <div className="grid gap-5 lg:grid-cols-[380px_1fr]">
        <div className="overflow-hidden rounded-2xl border bg-card shadow-card">
          <div className="relative bg-primary px-5 pb-12 pt-5 text-primary-foreground">
            <div aria-hidden className="absolute inset-0 opacity-30" style={{ background: 'radial-gradient(300px 160px at 100% 0%, rgb(var(--accent) / .7), transparent 60%)' }} />
            <div className="relative flex items-center gap-2.5">
              {b.logoUrl ? <img src={b.logoUrl} alt="" className="h-9 w-9 rounded bg-white/90 object-contain p-0.5" /> : <div className="grid h-9 w-9 place-items-center rounded-lg bg-accent text-accent-foreground"><GraduationCap className="h-5 w-5" /></div>}
              <div className="leading-tight"><p className="text-sm font-semibold">{b.collegeName}</p><p className="text-[10px] uppercase tracking-widest opacity-80">Student identity card</p></div>
            </div>
          </div>
          <div className="relative -mt-9 flex flex-col items-center px-5 pb-6">
            <div className="group relative">
              {p.photo_url ? <img src={p.photo_url} alt={p.full_name} className="h-24 w-24 rounded-2xl border-4 border-card object-cover shadow" />
                : <div className="grid h-24 w-24 place-items-center rounded-2xl border-4 border-card bg-accent text-2xl font-bold text-accent-foreground shadow">{initials(p.full_name)}</div>}
              <button onClick={() => fileRef.current?.click()} className="absolute -bottom-1 -right-1 grid h-8 w-8 place-items-center rounded-full border bg-card shadow hover:bg-muted" aria-label="Change photo"><Camera className="h-4 w-4" /></button>
              <input ref={fileRef} type="file" hidden accept="image/png,image/jpeg,image/webp" onChange={(e) => e.target.files[0] && photo.mutate(e.target.files[0])} />
            </div>
            <h2 className="mt-3 text-lg font-semibold">{p.full_name}</h2>
            <p className="font-mono text-sm text-primary">{p.enrollment_no}</p>
            <p className="mt-1 text-xs text-muted-foreground">{p.dept_name}</p>
            <div className="mt-4 grid w-full grid-cols-4 divide-x rounded-lg border text-center">
              {[['Dept', p.dept_code], ['Semester', p.semester], ['Division', p.division_name || '—'], ['Batch', p.batch_year]].map(([k, v]) => <div key={k} className="py-2"><p className="text-[10px] uppercase text-muted-foreground">{k}</p><p className="text-sm font-semibold">{v}</p></div>)}
            </div>
            <div className="mt-4 flex h-10 w-full items-end gap-[2px] opacity-70" aria-hidden>{Array.from({ length: 56 }, (_, i) => <i key={i} className="flex-1 bg-foreground" style={{ height: `${35 + ((i * 37) % 65)}%`, width: i % 5 === 0 ? 3 : 1.5 }} />)}</div>
          </div>
        </div>

        <div className="space-y-4">
          <Card><CardHeader><CardTitle>Personal details</CardTitle></CardHeader><CardContent><dl className="grid gap-4 sm:grid-cols-2">
            <KeyValue k="Class teacher" v={p.class_teacher ? `${p.class_teacher}${p.class_teacher_cabin ? ` · cabin ${p.class_teacher_cabin}` : ''}` : null} /><KeyValue k="Date of birth" v={fmtDate(p.dob)} /><KeyValue k="Blood group" v={p.blood_group} /><KeyValue k="Email" v={p.email} /><KeyValue k="Phone" v={p.phone} />
            <div className="sm:col-span-2"><KeyValue k="Address" v={p.address} /></div>
          </dl></CardContent></Card>
          <Card><CardHeader><CardTitle>Guardian</CardTitle></CardHeader><CardContent><dl className="grid gap-4 sm:grid-cols-2"><KeyValue k="Name" v={p.guardian_name} /><KeyValue k="Phone" v={p.guardian_phone} /></dl></CardContent></Card>
          <p className="text-xs text-muted-foreground">Name, enrollment number, department and semester can only be changed by the administrator.</p>
        </div>
      </div>

      <Dialog open={edit} onClose={() => setEdit(false)} title="Edit contact details" footer={<><Button variant="outline" onClick={() => setEdit(false)}>Cancel</Button><Button loading={upd.isPending} onClick={() => upd.mutate()}>Save</Button></>}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Phone"><Input value={f.phone || ''} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="9876543210" /></Field>
          <Field label="Guardian phone"><Input value={f.guardianPhone || ''} onChange={(e) => setF({ ...f, guardianPhone: e.target.value })} /></Field>
          <Field label="Guardian name" className="sm:col-span-2"><Input value={f.guardianName || ''} onChange={(e) => setF({ ...f, guardianName: e.target.value })} /></Field>
          <Field label="Address" className="sm:col-span-2"><Input value={f.address || ''} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
        </div>
      </Dialog>
    </>
  );
}
