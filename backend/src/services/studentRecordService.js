// The complete record of one student: profile, every semester (division, class teacher, subjects with their teacher,
// marks, grades, SPI / CPI), attendance, fees and payments, hostel, library, transport, placements and parents.
// Only an administrator or the student's own class teacher may open it (subject teachers use the limited mentor view).
import { forbidden } from '../utils.js';
import { percent } from '../lib/academics.js';
import { accessFor } from './mentorService.js';
import { transcript } from './resultsService.js';
import { detailsForStaff } from './studentDetailsService.js';

const ay = (batch, sem) => { const y = batch + Math.floor((sem - 1) / 2); return `${y}-${String(y + 1).slice(2)}`; };

export async function studentRecord(db, user, studentId) {
  const { level, student: s } = await accessFor(db, user, studentId);
  if (level !== 'admin' && level !== 'mentor') throw forbidden('Only the class teacher or an administrator can open the full record', 'NOT_YOUR_STUDENT');
  const q = async (sql, params = [studentId]) => (await db.query(sql, params)).rows;

  const [extra] = await q(`SELECT sp.batch_year, sp.gender, sp.academic_remark, pr.name AS program, d.name AS dept_name, u.created_at
                             FROM student_profiles sp JOIN users u ON u.id = sp.user_id JOIN departments d ON d.id = sp.dept_id LEFT JOIN programs pr ON pr.id = sp.program_id WHERE sp.user_id = $1`);
  const t = await transcript(db, studentId, { viewer: 'staff' });

  // who taught each subject: the division's teacher while the semester is current, the teacher of record afterwards
  const subjectIds = t.semesters.flatMap((x) => x.subjects.map((y) => y.subjectId));
  const teach = new Map((await q(`SELECT s.id, COALESCE(u.full_name, tb.full_name) AS teacher
                                     FROM subjects s LEFT JOIN subject_teachers st ON st.subject_id = s.id AND st.division_id = $2 LEFT JOIN users u ON u.id = st.professor_id
                                     LEFT JOIN users tb ON tb.id = s.taught_by WHERE s.id = ANY($1::int[])`, [subjectIds, s.division_id])).map((x) => [x.id, x.teacher]));
  const att = new Map((await q(`SELECT a.subject_id, count(r.*) FILTER (WHERE r.status IN ('P','L'))::int AS attended, count(r.*)::int AS total
                                  FROM attendance_records r JOIN attendance_sessions a ON a.id = r.session_id WHERE r.student_id = $1 GROUP BY a.subject_id`)).map((x) => [x.subject_id, x]));
  const hist = new Map((await q(`SELECT h.semester, h.academic_year, h.division_name, mu.full_name AS mentor FROM student_semester_history h LEFT JOIN users mu ON mu.id = h.mentor_id WHERE h.student_id = $1`)).map((x) => [x.semester, x]));

  const semesters = t.semesters.map((x) => {
    const h = hist.get(x.semester); const current = x.semester === s.semester;
    return {
      ...x,
      academicYear: h?.academic_year ?? ay(extra.batch_year, x.semester),
      division: current ? s.division_name : h?.division_name ?? null,
      classTeacher: current ? s.mentor_name : h?.mentor ?? null,
      current,
      subjects: x.subjects.map(({ subjectId, ...y }) => {
        const a = att.get(subjectId);
        return { ...y, teacher: teach.get(subjectId) ?? null, ...(a && a.total > 0 && { attendance: { attended: a.attended, total: a.total, pct: percent(a.attended, a.total) } }) };
      }),
    };
  });

  const invoices = await q(`SELECT i.id, f.name, f.semester, i.amount, i.paid_amount, i.due_date FROM fee_invoices i JOIN fee_structures f ON f.id = i.structure_id WHERE i.student_id = $1 ORDER BY f.semester, i.due_date`);
  const payments = await q(`SELECT p.receipt_no, p.amount, p.mode, p.verified, p.created_at AS paid_at, f.name AS fee FROM payments p JOIN fee_invoices i ON i.id = p.invoice_id JOIN fee_structures f ON f.id = i.structure_id WHERE i.student_id = $1 ORDER BY p.created_at DESC LIMIT 50`);
  const [hostel] = await q(`SELECT h.name AS hostel, r.room_no, a.from_date FROM hostel_allocations a JOIN hostel_rooms r ON r.id = a.room_id JOIN hostels h ON h.id = r.hostel_id WHERE a.student_id = $1 AND a.status = 'active'`);
  const loans = await q(`SELECT b.title, b.author, l.issued_on, l.due_on, l.returned_on, l.fine FROM book_loans l JOIN books b ON b.id = l.book_id WHERE l.user_id = $1 ORDER BY l.issued_on DESC LIMIT 20`);
  const [transport] = await q(`SELECT r.name AS route, r.vehicle_no, st.name AS stop, st.pickup_time FROM transport_passes p JOIN transport_routes r ON r.id = p.route_id JOIN route_stops st ON st.id = p.stop_id WHERE p.student_id = $1 AND p.status = 'active'`);
  const placements = await q(`SELECT c.name AS company, d.title, d.ctc_lpa, a.status FROM placement_applications a JOIN placement_drives d ON d.id = a.drive_id JOIN companies c ON c.id = d.company_id WHERE a.student_id = $1 ORDER BY a.created_at DESC`);
  const parents = await q(`SELECT u.full_name, u.phone, u.email, l.relation FROM parent_links l JOIN users u ON u.id = l.parent_id WHERE l.student_id = $1`);

  const outstanding = invoices.reduce((a, i) => a + (Number(i.amount) - Number(i.paid_amount)), 0);
  const last = semesters.at(-1);
  return {
    access: level,
    student: {
      id: s.id, name: s.full_name, enrollmentNo: s.enrollment_no, programme: extra.program || extra.dept_name, department: s.dept_code, departmentName: extra.dept_name,
      batchYear: extra.batch_year, remark: extra.academic_remark, status: s.status, semester: s.semester, division: s.division_name, classTeacher: s.mentor_name, gender: extra.gender, dob: s.dob, bloodGroup: s.blood_group,
      phone: s.phone, email: s.email, address: s.address, photoUrl: s.photo_url, guardian: { name: s.guardian_name, phone: s.guardian_phone },
    },
    overview: { cpi: t.semesters.length ? t.semesters.at(-1).cumulative.cpi : null, earnedCredits: last?.cumulative.credits ?? 0, semestersOnRecord: semesters.length, outstandingFees: outstanding },
    details: await detailsForStaff(db, studentId),
    semesters, bands: t.bands,
    fees: { invoices: invoices.map((i) => ({ ...i, amount: Number(i.amount), paid_amount: Number(i.paid_amount) })), payments, outstanding },
    hostel: hostel ?? null, library: loans, transport: transport ?? null, placements, parents,
  };
}
