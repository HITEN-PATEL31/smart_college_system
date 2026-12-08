// PDF documents: fee receipts (with verification QR), payslips and marksheets.
import QRCode from 'qrcode';
import { Pdf } from '../lib/pdf.js';

const inr = (n) => `Rs. ${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fdate = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '-');
const month = (m) => (m ? new Date(`${m}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }) : '');

function header(pdf, college, title) {
  pdf.rect(0, 0, pdf.W, 78, '#1d4ed8');
  pdf.text(college.collegeName || 'College', 48, 22, { size: 17, bold: true, color: '#ffffff' });
  pdf.text(college.tagline || '', 48, 46, { size: 9, color: '#dbeafe' });
  pdf.text(title, 48, 100, { size: 15, bold: true });
  pdf.line(48, 124, pdf.W - 48, 124);
  pdf.y = 140;
}
function kv(pdf, rows, x = 48) {
  for (const [k, v] of rows) { pdf.text(k, x, pdf.y, { size: 9, color: '#6b7280' }); pdf.text(String(v ?? '-'), x + 112, pdf.y, { size: 10, bold: true }); pdf.y += 19; }
}
const footer = (pdf, t) => pdf.text(t, 48, pdf.H - 52, { size: 8, color: '#9ca3af', width: pdf.W - 96, align: 'center' });

export async function receiptPdf({ college, receipt, verifyUrl }) {
  const pdf = new Pdf();
  header(pdf, college, 'Fee Payment Receipt');
  kv(pdf, [['Receipt no.', receipt.receiptNo], ['Date', fdate(receipt.paidAt)], ['Student', receipt.studentName], ['Enrollment no.', receipt.enrollmentNo], ['Fee', receipt.feeName], ['Payment mode', String(receipt.mode).toUpperCase()], ['Reference', receipt.reference || '-'], ['Status', receipt.verified ? 'Verified' : 'Awaiting verification']]);
  pdf.rect(48, pdf.y + 10, 270, 56, '#eff6ff');
  pdf.text('Amount received', 62, pdf.y + 20, { size: 9, color: '#1d4ed8' });
  pdf.text(inr(receipt.amount), 62, pdf.y + 36, { size: 20, bold: true, color: '#1d4ed8' });
  pdf.qr(QRCode.create(verifyUrl, { errorCorrectionLevel: 'M' }).modules, pdf.W - 48 - 120, 140, 120);
  pdf.text('Scan to verify this receipt', pdf.W - 48 - 130, 264, { size: 7, color: '#6b7280', width: 140, align: 'center' });
  footer(pdf, `Computer-generated receipt. Verify at ${verifyUrl}`);
  return pdf.build();
}

export async function payslipPdf({ college, slip }) {
  const pdf = new Pdf();
  header(pdf, college, `Payslip - ${month(slip.month)}`);
  kv(pdf, [['Employee', slip.full_name], ['Employee ID', slip.login_id], ['Department', slip.dept_code], ['Designation', slip.rank_name || '-'], ['Joined', fdate(slip.joining_date)], ['Status', slip.status === 'paid' ? `Paid on ${fdate(slip.paid_at)}` : 'Pending']]);
  const lop = slip.lop_days ? Math.round(((slip.basic + slip.hra + slip.da + slip.other_allowance) * slip.lop_days) / 30) : 0;
  const earn = [['Basic', slip.basic], ['HRA', slip.hra], ['DA', slip.da], ['Other allowance', slip.other_allowance], ...(slip.bonus > 0 ? [['Bonus', slip.bonus]] : []), ...(lop > 0 ? [[`Unpaid leave (${slip.lop_days} d)`, -lop]] : [])];
  const ded = [[`Provident fund (${slip.pf_percent}%)`, slip.pf], [`Tax (${slip.tax_percent}%)`, slip.tax], ...(slip.other_deduction > 0 ? [['Other deduction', slip.other_deduction]] : []), ...(slip.adhoc_deduction > 0 ? [['Adjustment', slip.adhoc_deduction]] : [])];
  const top = pdf.y + 10;
  const table = (x, title, rows, total, label) => {
    pdf.text(title, x, top, { size: 10, bold: true }); let y = top + 22;
    for (const [k, v] of rows) { pdf.text(k, x, y, { size: 9, color: '#374151' }); pdf.text(inr(v), x + 140, y, { size: 9, width: 100, align: 'right' }); y += 17; }
    pdf.line(x, y + 2, x + 240, y + 2);
    pdf.text(label, x, y + 9, { size: 9, bold: true }); pdf.text(inr(total), x + 140, y + 9, { size: 9, bold: true, width: 100, align: 'right' });
    return y + 9;
  };
  const y = Math.max(table(48, 'Earnings', earn, slip.gross, 'Gross'), table(310, 'Deductions', ded, slip.deductions, 'Total deductions'));
  pdf.rect(48, y + 30, pdf.W - 96, 44, '#eff6ff');
  pdf.text('Net pay', 62, y + 46, { size: 12, bold: true, color: '#1d4ed8' });
  pdf.text(inr(slip.net), 62, y + 44, { size: 16, bold: true, color: '#1d4ed8', width: pdf.W - 124, align: 'right' });
  if (slip.status === 'paid') pdf.text(`Paid via ${String(slip.payment_mode || '').replace('_', ' ')}${slip.reference ? `, ref ${slip.reference}` : ''}`, 48, y + 90, { size: 9, color: '#6b7280' });
  if (slip.note) pdf.text(`Note: ${slip.note}`, 48, y + 106, { size: 9, color: '#6b7280' });
  footer(pdf, 'Computer-generated payslip; no signature required.');
  return pdf.build();
}

export async function marksheetPdf({ college, student, subjects, gpa }) {
  const pdf = new Pdf();
  header(pdf, college, 'Statement of Marks');
  kv(pdf, [['Name', student.full_name], ['Enrollment no.', student.enrollment_no], ['Department', student.dept_name], ['Semester', student.semester], ['GPA (10-point)', Number(gpa).toFixed(2)]]);
  let y = pdf.y + 10;
  const head = () => { pdf.rect(48, y - 4, pdf.W - 96, 20, '#f3f4f6'); for (const [x, t] of [[52, 'Subject'], [262, 'Credits'], [312, 'Marks'], [402, '%'], [452, 'Grade']]) pdf.text(t, x, y, { size: 9, bold: true, color: '#374151' }); y += 24; };
  head();
  for (const s of subjects) {
    pdf.text(`${s.code}  ${s.name}`.slice(0, 40), 52, y, { size: 9 }); pdf.text(String(s.credits), 262, y, { size: 9 }); pdf.text(s.max ? `${s.obtained}/${s.max}` : '-', 312, y, { size: 9 });
    pdf.text(String(s.pct ?? '-'), 402, y, { size: 9 }); pdf.text(s.grade ? `${s.grade.letter} (${s.grade.points})` : '-', 452, y, { size: 9, bold: true });
    y += 19; if (y > pdf.H - 90) { pdf.addPage(); y = 60; head(); }
  }
  footer(pdf, 'Only published results are included. Computer-generated statement.');
  return pdf.build();
}
