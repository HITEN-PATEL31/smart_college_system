import { useMemo, useState } from 'react';
import { Check, X } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/form';
import { ErrorBox } from '@/components/ui/misc';
import { RULES } from '@/portals/auth/ForcePasswordReset';
import { cn } from '@/lib/utils';

/** Change your own password — available to every role from the top bar. Other signed-in devices are signed out by the server. */
export function ChangePasswordDialog({ onClose }) {
  const { changePassword } = useAuth(); const toast = useToast();
  const [cur, setCur] = useState(''); const [pw, setPw] = useState(''); const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(null);
  const checks = useMemo(() => RULES.map(([label, fn]) => [label, fn(pw)]), [pw]);
  const valid = checks.every(([, ok]) => ok) && pw === pw2 && cur && pw !== cur;
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { await changePassword(cur, pw); toast.success('Password changed. Your other devices have been signed out.'); onClose(); }
    catch (e2) { setErr(e2); } finally { setBusy(false); }
  };
  return (
    <Dialog open onClose={onClose} title="Change password" description="You stay signed in here; every other device is signed out."
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button type="submit" form="change-pw" loading={busy} disabled={!valid}>Change password</Button></>}>
      <form id="change-pw" onSubmit={submit} className="space-y-4">
        <Field label="Current password">{(id) => <Input id={id} type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} autoFocus />}</Field>
        <Field label="New password">{(id) => <Input id={id} type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />}</Field>
        <ul className="grid grid-cols-2 gap-x-3 gap-y-1">
          {checks.map(([label, ok]) => <li key={label} className={cn('flex items-center gap-1.5 text-xs', ok ? 'text-success' : 'text-muted-foreground')}>{ok ? <Check className="h-3.5 w-3.5" /> : <X className="h-3.5 w-3.5" />}{label}</li>)}
        </ul>
        <Field label="Confirm new password" error={pw2 && pw !== pw2 ? 'Passwords do not match' : undefined}>{(id) => <Input id={id} type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} />}</Field>
        <ErrorBox error={err} />
      </form>
    </Dialog>
  );
}
