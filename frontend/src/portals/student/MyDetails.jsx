import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, CloudOff, ClipboardList, ShieldCheck } from 'lucide-react';
import { api } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';
import { useSite } from '@/context/ThemeContext';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { ErrorBox, PageHeader, Skeleton } from '@/components/ui/misc';

const TRANSPORT = [['college_bus', 'College bus'], ['public_transport', 'Public transport (bus / auto / train)'], ['two_wheeler', 'Own two-wheeler'], ['car', 'Own car'], ['walk_cycle', 'Walking / cycle']];
const BLOOD = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];

/** Small photo box with an upload button. */
function PhotoBox({ label, url, onPick, busy }) {
  const ref = useRef(null);
  return (
    <div className="flex items-center gap-3">
      <div className="grid h-20 w-16 shrink-0 place-items-center overflow-hidden rounded-lg border bg-muted/40 text-muted-foreground">
        {url ? <img src={url} alt="" className="h-full w-full object-cover" /> : <Camera className="h-5 w-5" />}
      </div>
      <div>
        <p className="text-xs font-medium">{label}</p>
        <Button type="button" size="sm" variant="outline" className="mt-1" loading={busy} onClick={() => ref.current?.click()}>{url ? 'Change photo' : 'Upload photo'}</Button>
        <input ref={ref} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) onPick(f); e.target.value = ''; }} />
      </div>
    </div>
  );
}

/** Father / mother / local guardian block (same fields as the mentoring book). */
function Person({ title, hint, value, onChange, errors, prefix, required, photo }) {
  const set = (k) => (e) => onChange({ ...value, [k]: e.target.value });
  const err = (k) => errors[`${prefix}.${k}`];
  return (
    <Card>
      <CardHeader><div><CardTitle>{title}</CardTitle>{hint && <CardDescription>{hint}</CardDescription>}</div></CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={`Name${required ? ' *' : ''}`} error={err('name')}>{(id) => <Input id={id} value={value.name ?? ''} onChange={set('name')} maxLength={120} />}</Field>
          <Field label={`Occupation${required ? ' *' : ''}`} error={err('occupation')}>{(id) => <Input id={id} value={value.occupation ?? ''} onChange={set('occupation')} maxLength={80} />}</Field>
          <Field label={`Contact no. (1)${required ? ' *' : ''}`} error={err('phone')}>{(id) => <Input id={id} inputMode="tel" value={value.phone ?? ''} onChange={set('phone')} maxLength={16} />}</Field>
          <Field label="Contact no. (2)" error={err('phone2')}>{(id) => <Input id={id} inputMode="tel" value={value.phone2 ?? ''} onChange={set('phone2')} maxLength={16} />}</Field>
          <Field label="Email (1)" error={err('email')}>{(id) => <Input id={id} type="email" value={value.email ?? ''} onChange={set('email')} maxLength={160} />}</Field>
          <Field label="Email (2)" error={err('email2')}>{(id) => <Input id={id} type="email" value={value.email2 ?? ''} onChange={set('email2')} maxLength={160} />}</Field>
        </div>
        {photo}
      </CardContent>
    </Card>
  );
}

/**
 * Personal and parent details (the Student Mentoring Book, without marks). Shown once right after the first login
 * (`forced`), and available later under "My Details" to correct anything.
 */
export default function MyDetails({ forced = false }) {
  const { user, refreshUser, logout } = useAuth(); const { site } = useSite();
  const toast = useToast(); const qc = useQueryClient(); const nav = useNavigate();
  const q = useQuery({ queryKey: ['stu', 'details'], queryFn: () => api.get('/student/details'), staleTime: Infinity });
  const [f, setF] = useState(null); const [aadhaar, setAadhaar] = useState(''); const [changeAadhaar, setChangeAadhaar] = useState(false);
  const [agree, setAgree] = useState(false); const [photos, setPhotos] = useState({}); const [busyPhoto, setBusyPhoto] = useState('');
  const [err, setErr] = useState(null); const [draftState, setDraftState] = useState(''); const base = useRef('');
  const d = q.data;
  if (d && !f) {
    const strip = ({ photoUrl, ...rest }) => rest;
    setF({ ...d.form, father: strip(d.form.father), mother: strip(d.form.mother), guardian: strip(d.form.guardian) });
    setPhotos({ self: d.photoUrl, father: d.form.father?.photoUrl, mother: d.form.mother?.photoUrl, guardian: d.form.guardian?.photoUrl });
    setAgree(d.completed);
    base.current = JSON.stringify({ ...d.form, father: strip(d.form.father), mother: strip(d.form.mother), guardian: strip(d.form.guardian) });
  }

  // the server already has the details (filled earlier, maybe on another device): leave the one-time page
  useEffect(() => { if (forced && d?.completed) refreshUser().then(() => nav('/student', { replace: true })).catch(() => {}); }, [forced, d?.completed]); // eslint-disable-line react-hooks/exhaustive-deps

  // keep what has been typed so far on the server, so closing the app or losing the network loses nothing
  useEffect(() => {
    if (!f || !d || d.completed) return undefined;
    const snapshot = JSON.stringify(f);
    if (snapshot === base.current) return undefined;
    const t = setTimeout(() => {
      api.put('/student/details/draft', JSON.parse(snapshot)).then(() => setDraftState('saved')).catch(() => setDraftState('offline'));
    }, 1500);
    return () => clearTimeout(t);
  }, [f]); // eslint-disable-line react-hooks/exhaustive-deps
  const errors = Object.fromEntries((err?.details ?? []).map((x) => [x.path, x.message]));
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  const upload = async (who, file) => {
    setBusyPhoto(who);
    try {
      const r = await (who === 'self' ? api.upload('/student/profile/photo', file) : api.upload(`/student/details/photo/${who}`, file));
      setPhotos((p) => ({ ...p, [who]: r.photoUrl }));
    } catch (e) { toast.error(e.message); } finally { setBusyPhoto(''); }
  };

  const save = useMutation({
    mutationFn: () => {
      const num = (v) => (v === '' ? undefined : Number(v));
      const body = { ...f, heightCm: num(f.heightCm), weightKg: num(f.weightKg), declaration: agree ? true : false };
      if (!f.guardian?.name) delete body.guardian;
      if (changeAadhaar || !d.aadhaarMasked) body.aadhaar = aadhaar; else delete body.aadhaar;
      return api.put('/student/details', body);
    },
    onSuccess: async () => {
      setErr(null); toast.success('Details saved', 'Thank you — your class teacher can now see them.');
      qc.invalidateQueries({ queryKey: ['stu', 'details'] });
      await refreshUser(); nav('/student', { replace: true });
    },
    onError: (e) => { setErr(e.status ? e : Object.assign(e, { message: 'Could not reach the server. Your answers are still here — check your connection and press Save again.' })); window.scrollTo({ top: 0, behavior: 'smooth' }); },
  });

  if (!f) return <Skeleton className="h-96" />;
  const e = (k) => errors[k];

  const body = (
    <form className="space-y-4" onSubmit={(ev) => { ev.preventDefault(); save.mutate(); }}>
      {err && <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{err.details?.length ? 'Please correct the highlighted fields.' : err.message}{err.details?.length ? <ul className="mt-1 list-disc pl-5 text-xs">{err.details.slice(0, 6).map((x) => <li key={x.path}>{x.message}</li>)}</ul> : null}</div>}

      <Card>
        <CardHeader><div><CardTitle>Personal information</CardTitle><CardDescription>Enrollment no. <b>{d.enrollmentNo}</b> · {d.fullName}</CardDescription></div></CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name as per 12th marksheet *" error={e('nameAs12th')}>{(id) => <Input id={id} value={f.nameAs12th} onChange={set('nameAs12th')} maxLength={120} />}</Field>
            <Field label="Name as per Aadhaar card *" error={e('nameAsAadhaar')}>{(id) => <Input id={id} value={f.nameAsAadhaar} onChange={set('nameAsAadhaar')} maxLength={120} />}</Field>
            <Field label="Aadhaar number *" error={e('aadhaar')} hint={d.aadhaarMasked && !changeAadhaar ? undefined : '12 digits. Stored encrypted; only you, your class teacher and the administrator can see it.'}>
              {(id) => (d.aadhaarMasked && !changeAadhaar
                ? <div className="flex items-center gap-2"><Input id={id} value={d.aadhaarMasked} readOnly className="font-mono" /><Button type="button" variant="outline" size="sm" onClick={() => setChangeAadhaar(true)}>Change</Button></div>
                : <Input id={id} inputMode="numeric" value={aadhaar} onChange={(ev) => setAadhaar(ev.target.value.replace(/[^\d ]/g, '').slice(0, 14))} placeholder="XXXX XXXX XXXX" className="font-mono" />)}
            </Field>
            <Field label="Date of birth *" error={e('dob')}>{(id) => <Input id={id} type="date" value={f.dob} onChange={set('dob')} />}</Field>
            <Field label="Gender *" error={e('gender')}>{(id) => <Select id={id} value={f.gender} onChange={set('gender')}><option value="">Select…</option><option value="male">Male</option><option value="female">Female</option><option value="other">Other</option></Select>}</Field>
            <Field label="Blood group *" error={e('bloodGroup')}>{(id) => <Select id={id} value={f.bloodGroup} onChange={set('bloodGroup')}><option value="">Select…</option>{BLOOD.map((b) => <option key={b}>{b}</option>)}</Select>}</Field>
            <Field label="Height (cm) *" error={e('heightCm')}>{(id) => <Input id={id} type="number" min={100} max={230} step="0.5" value={f.heightCm} onChange={set('heightCm')} />}</Field>
            <Field label="Weight (kg) *" error={e('weightKg')}>{(id) => <Input id={id} type="number" min={25} max={250} step="0.5" value={f.weightKg} onChange={set('weightKg')} />}</Field>
          </div>
          <Field label="Any serious medical history" hint="Leave empty if none." error={e('medicalHistory')}>{(id) => <Textarea id={id} value={f.medicalHistory} onChange={set('medicalHistory')} maxLength={500} />}</Field>
          <PhotoBox label="Your photograph" url={photos.self} busy={busyPhoto === 'self'} onPick={(file) => upload('self', file)} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader><div><CardTitle>Contact &amp; address</CardTitle></div></CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <Field label="Contact no. (1) *" error={e('phone')}>{(id) => <Input id={id} inputMode="tel" value={f.phone} onChange={set('phone')} maxLength={16} />}</Field>
          <Field label="Contact no. (2)" error={e('phone2')}>{(id) => <Input id={id} inputMode="tel" value={f.phone2} onChange={set('phone2')} maxLength={16} />}</Field>
          <Field label="Mail ID (1) *" error={e('email')}>{(id) => <Input id={id} type="email" value={f.email} onChange={set('email')} maxLength={160} />}</Field>
          <Field label="Mail ID (2)" error={e('email2')}>{(id) => <Input id={id} type="email" value={f.email2} onChange={set('email2')} maxLength={160} />}</Field>
          <Field label="Permanent postal address *" error={e('permanentAddress')} className="sm:col-span-2">{(id) => <Textarea id={id} value={f.permanentAddress} onChange={set('permanentAddress')} maxLength={300} />}</Field>
          <Field label="Local / hostel address" error={e('localAddress')} className="sm:col-span-2">{(id) => <Textarea id={id} value={f.localAddress} onChange={set('localAddress')} maxLength={300} />}</Field>
          <Field label="Mode of transport *" error={e('transport')}>{(id) => <Select id={id} value={f.transport} onChange={set('transport')}><option value="">Select…</option>{TRANSPORT.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>}</Field>
          <Field label="Emergency contact no. *" hint="One or two numbers, separated by a comma." error={e('emergencyContact')}>{(id) => <Input id={id} value={f.emergencyContact} onChange={set('emergencyContact')} maxLength={40} />}</Field>
        </CardContent>
      </Card>

      <Person title="Father" required prefix="father" errors={errors} value={f.father} onChange={(v) => setF({ ...f, father: v })}
        photo={<PhotoBox label="Father's photograph" url={photos.father} busy={busyPhoto === 'father'} onPick={(file) => upload('father', file)} />} />
      <Person title="Mother" required prefix="mother" errors={errors} value={f.mother} onChange={(v) => setF({ ...f, mother: v })}
        photo={<PhotoBox label="Mother's photograph" url={photos.mother} busy={busyPhoto === 'mother'} onPick={(file) => upload('mother', file)} />} />
      <Person title="Local guardian" hint="Only if you stay away from your parents. Leave empty otherwise." prefix="guardian" errors={errors} value={f.guardian} onChange={(v) => setF({ ...f, guardian: v })}
        photo={<PhotoBox label="Guardian's photograph" url={photos.guardian} busy={busyPhoto === 'guardian'} onPick={(file) => upload('guardian', file)} />} />

      <Card>
        <CardContent className="space-y-4 pt-5">
          <label className="flex cursor-pointer items-start gap-3 text-sm">
            <input type="checkbox" className="mt-1 h-4 w-4" checked={agree} onChange={(ev) => setAgree(ev.target.checked)} />
            <span>I have read and understood the rules and regulations for B.E. and the students’ code of conduct, and the details above are correct.</span>
          </label>
          {e('declaration') && <p className="text-xs text-destructive">{e('declaration')}</p>}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" loading={save.isPending} disabled={!agree}>{forced ? 'Save & continue' : 'Save changes'}</Button>
            {forced && <Button type="button" variant="ghost" onClick={() => logout()}>Sign out</Button>}
            {!d.completed && draftState === 'saved' && <span className="text-xs text-muted-foreground">Draft saved — you can continue later</span>}
            {!d.completed && draftState === 'offline' && <span className="inline-flex items-center gap-1 text-xs text-warning"><CloudOff className="h-3.5 w-3.5" />Offline — not saved yet</span>}
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><ShieldCheck className="h-3.5 w-3.5" />Only you, your class teacher and the administrator can see these details.</p>
          </div>
        </CardContent>
      </Card>
    </form>
  );

  if (!forced) return (<><PageHeader title="My details" description="Your personal and parent details, as kept in your mentoring book. Update them whenever something changes." />{body}</>);
  return (
    <div className="min-h-screen bg-muted/40 px-4 py-8">
      <div className="mx-auto max-w-3xl space-y-4">
        <div className="flex items-center gap-3">
          <div className="grid h-11 w-11 place-items-center rounded-xl bg-primary/10 text-primary"><ClipboardList className="h-5 w-5" /></div>
          <div><h1 className="text-lg font-semibold">Welcome{user?.fullName ? `, ${user.fullName.split(' ')[0]}` : ''} — one-time details</h1><p className="text-xs text-muted-foreground">{site.branding.collegeName} · fields marked * are required</p></div>
        </div>
        <p className="rounded-lg bg-primary/5 px-3 py-2 text-sm text-muted-foreground">Please fill in your personal and parent details once. Your class teacher (mentor) uses them for the Student Mentoring Book. You won’t be asked again, and you can edit them later from <b>My Details</b>.</p>
        {body}
      </div>
    </div>
  );
}
