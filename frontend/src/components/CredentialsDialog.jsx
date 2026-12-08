import { useState } from 'react';
import { Check, Copy, Download, KeyRound, Printer } from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { downloadCsv } from '@/lib/utils';

/** Shows one-time passwords. They are never retrievable again — the server stores only a hash. */
export function CredentialsDialog({ open, onClose, rows, title = 'One-time credentials' }) {
  const [copied, setCopied] = useState(null);
  const copy = async (text, i) => {
    try { await navigator.clipboard.writeText(text); setCopied(i); setTimeout(() => setCopied(null), 1500); } catch { /* clipboard blocked */ }
  };
  return (
    <Dialog open={open} onClose={onClose} title={title} className="max-w-2xl"
      description="Copy or download these now — passwords are stored hashed and cannot be shown again. Each user must change theirs on first login."
      footer={<>
        <Button variant="outline" onClick={() => window.print()}><Printer className="h-4 w-4" />Print</Button>
        <Button variant="outline" onClick={() => downloadCsv('credentials.csv', [['Name', 'Login ID', 'One-time password'], ...rows.map((r) => [r.fullName, r.loginId, r.tempPassword])])}><Download className="h-4 w-4" />CSV</Button>
        <Button onClick={onClose}>Done</Button>
      </>}>
      <div className="mb-3 flex items-center gap-2 rounded-md bg-warning/10 px-3 py-2 text-xs text-warning"><KeyRound className="h-4 w-4" />Accounts stay <b>pending</b> until an administrator verifies them.</div>
      <div className="overflow-hidden rounded-lg border">
        <table className="w-full text-sm">
          <thead className="bg-muted/60 text-xs text-muted-foreground"><tr><th className="px-3 py-2 text-left font-medium">Name</th><th className="px-3 py-2 text-left font-medium">Login ID</th><th className="px-3 py-2 text-left font-medium">Password</th><th /></tr></thead>
          <tbody className="divide-y">
            {rows.map((r, i) => (
              <tr key={r.loginId}>
                <td className="px-3 py-2">{r.fullName}</td>
                <td className="px-3 py-2 font-mono text-xs">{r.loginId}</td>
                <td className="px-3 py-2 font-mono text-xs">{r.tempPassword}</td>
                <td className="px-2 text-right"><button className="rounded p-1.5 hover:bg-muted" onClick={() => copy(`${r.loginId}  ${r.tempPassword}`, i)} aria-label="Copy credentials">{copied === i ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Dialog>
  );
}
