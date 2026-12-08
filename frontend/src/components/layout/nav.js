import {
  LayoutDashboard, Palette, UserPlus, FileSpreadsheet, Database, DoorOpen, Armchair,
  ClipboardCheck, PenLine, Clock, ShieldCheck, IdCard, CalendarCheck, GraduationCap, MapPin, Wallet,
  Receipt, Coins, AlertCircle, ScanSearch, CalendarClock, CalendarCog, Settings2, CalendarPlus, Landmark, BookOpen, Users, Presentation, Award, Layers, ListChecks, ClipboardList,
} from 'lucide-react';

// `mod` = [group, key] matches the admin's module toggles (hidden + blocked server-side when off).
export const NAV = {
  admin: [
    { to: '/admin', label: 'Analytics', icon: LayoutDashboard, end: true, mod: ['admin', 'analytics'] },
    { to: '/admin/users', label: 'User Onboarding', icon: UserPlus },
    { to: '/admin/import', label: 'Bulk Excel Import', icon: FileSpreadsheet, mod: ['admin', 'excel'] },
    { to: '/admin/subjects', label: 'Subjects', icon: BookOpen },
    { to: '/admin/semesters', label: 'Semesters', icon: Layers },
    { to: '/admin/teachers', label: 'Teachers', icon: Presentation },
    { to: '/admin/students', label: 'Students', icon: GraduationCap },
    { to: '/admin/promotion', label: 'Promotion', icon: Award },
    { to: '/admin/master', label: 'Master Data', icon: Database },
    { to: '/admin/grading', label: 'Grading', icon: Award },
    { to: '/admin/cabins', label: 'Cabin Manager', icon: DoorOpen, mod: ['admin', 'cabins'] },
    { to: '/admin/timetable', label: 'Timetable', icon: CalendarClock, mod: ['admin', 'timetable'] },
    { to: '/admin/timetable-setup', label: 'Timetable Setup', icon: Settings2, mod: ['admin', 'timetable'] },
    { to: '/admin/terms', label: 'Semester & Fees', icon: CalendarPlus },
    { to: '/admin/payroll', label: 'Staff Payroll', icon: Landmark, mod: ['admin', 'payroll'] },
    { to: '/admin/seating', label: 'Seating Builder', icon: Armchair, mod: ['admin', 'seating'] },
    { to: '/admin/customize', label: 'Portal Customizer', icon: Palette },
  ],
  professor: [
    { to: '/professor', label: 'Attendance', icon: ClipboardCheck, end: true, mod: ['professor', 'attendance'] },
    { to: '/professor/marks', label: 'Marks Entry', icon: PenLine, mod: ['professor', 'marks'] },
    { to: '/professor/class', label: 'My Class', icon: Users, needs: 'mentor' },
    { to: '/professor/other-classes', label: 'Other Classes', icon: Layers },
    { to: '/professor/timetable', label: 'My Timetable', icon: CalendarClock, mod: ['professor', 'timetable'] },
    { to: '/professor/manage-timetable', label: 'Manage Timetable', icon: CalendarCog, mod: ['professor', 'timetable'], needs: 'ttManager' },
    { to: '/professor/salary', label: 'My Salary', icon: Landmark, mod: ['professor', 'salary'] },
    { to: '/professor/cabin', label: 'Cabin Hours', icon: Clock, mod: ['professor', 'cabin'] },
    { to: '/professor/duties', label: 'Exam Duty', icon: ShieldCheck, mod: ['professor', 'duties'] },
  ],
  student: [
    { to: '/student', label: 'Digital ID', icon: IdCard, end: true, mod: ['student', 'profile'] },
    { to: '/student/timetable', label: 'Timetable', icon: CalendarClock, mod: ['student', 'timetable'] },
    { to: '/student/attendance', label: 'Attendance', icon: CalendarCheck, mod: ['student', 'attendance'] },
    { to: '/student/electives', label: 'Choose Subjects', icon: ListChecks },
    { to: '/student/details', label: 'My Details', icon: ClipboardList },
    { to: '/student/marks', label: 'Marksheet', icon: GraduationCap, mod: ['student', 'marks'] },
    { to: '/student/seat-cabin', label: 'Seat & Cabin Finder', icon: MapPin, mod: ['student', 'seatCabin'] },
    { to: '/student/fees', label: 'Fee Portal', icon: Wallet, mod: ['student', 'fees'] },
  ],
  lab_assistant: [
    { to: '/lab', label: 'My Salary', icon: Landmark, end: true, mod: ['labAssistant', 'salary'] },
  ],
  accountant: [
    { to: '/accountant', label: 'Counter Collection', icon: Coins, end: true, mod: ['accountant', 'collection'] },
    { to: '/accountant/structures', label: 'Fee Structures', icon: Receipt, mod: ['accountant', 'structures'] },
    { to: '/accountant/terms', label: 'Semester & Fees', icon: CalendarPlus, mod: ['accountant', 'structures'] },
    { to: '/accountant/payroll', label: 'Staff Salaries', icon: Landmark, mod: ['accountant', 'payroll'] },
    { to: '/accountant/defaulters', label: 'Defaulters', icon: AlertCircle, mod: ['accountant', 'defaulters'] },
    { to: '/accountant/receipts', label: 'Receipt Verification', icon: ScanSearch, mod: ['accountant', 'receipts'] },
  ],
};

export const ROLE_LABEL = { admin: 'Administrator', professor: 'Professor', student: 'Student', accountant: 'Accountant', lab_assistant: 'Lab Assistant' };
/** URL segment of a role's portal (lab assistants live under /lab). */
export const rolePath = (role) => (role === 'lab_assistant' ? 'lab' : role);
export const roleHome = (role) => `/${rolePath(role)}`;
