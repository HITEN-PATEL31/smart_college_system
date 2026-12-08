import { FileText } from 'lucide-react';

/** "3-0-2" = lecture – tutorial – practical hours per week, as printed in the syllabus. */
export const ltp = (x) => (x?.l_hours != null || x?.l != null ? `${x.l_hours ?? x.l ?? 0}-${x.t_hours ?? x.t ?? 0}-${x.p_hours ?? x.p ?? 0}` : null);

/** Link to the subject's syllabus PDF (opens in a new tab). Renders nothing when the subject has none. */
export function SyllabusLink({ url, className = '' }) {
  if (!url) return null;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}
      className={`inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline ${className}`}><FileText className="h-3 w-3" />Syllabus</a>
  );
}
