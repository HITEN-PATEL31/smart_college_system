import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Ban } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useSite } from '@/context/ThemeContext';
import AppShell from '@/components/layout/AppShell';
import { NAV, roleHome } from '@/components/layout/nav';
import { EmptyState, Spinner } from '@/components/ui/misc';
import Login from '@/portals/auth/Login';
import ForcePasswordReset from '@/portals/auth/ForcePasswordReset';
import MyDetails from '@/portals/student/MyDetails';

const L = (loader) => lazy(loader);
const pages = {
  admin: {
    '': L(() => import('@/portals/admin/Dashboard')),
    users: L(() => import('@/portals/admin/UserOnboarding')),
    import: L(() => import('@/portals/admin/BulkExcelImport')),
    subjects: L(() => import('@/portals/admin/Subjects')),
    semesters: L(() => import('@/portals/admin/Semesters')),
    teachers: L(() => import('@/portals/admin/Teachers')),
    students: L(() => import('@/portals/admin/Students')),
    promotion: L(() => import('@/portals/admin/Promotion')),
    grading: L(() => import('@/portals/admin/Grading')),
    master: L(() => import('@/portals/admin/MasterData')),
    cabins: L(() => import('@/portals/admin/CabinManager')),
    seating: L(() => import('@/portals/admin/SeatingBuilder')),
    timetable: L(() => import('@/portals/admin/TimetableManager')),
    'timetable-setup': L(() => import('@/portals/admin/TimetableSetup')),
    customize: L(() => import('@/portals/admin/PortalCustomizer')),
    terms: L(() => import('@/portals/accountant/SemesterFees')),
    payroll: L(() => import('@/portals/admin/Payroll')),
  },
  professor: {
    '': L(() => import('@/portals/professor/Attendance')),
    marks: L(() => import('@/portals/professor/MarksEntry')),
    class: L(() => import('@/portals/professor/MyClass')),
    'other-classes': L(() => import('@/portals/professor/OtherClasses')),
    timetable: L(() => import('@/portals/professor/MyTimetable')),
    'manage-timetable': L(() => import('@/portals/admin/TimetableManager')),
    salary: L(() => import('@/portals/professor/MySalary')),
    cabin: L(() => import('@/portals/professor/CabinHours')),
    duties: L(() => import('@/portals/professor/ExamDuty')),
  },
  student: {
    '': L(() => import('@/portals/student/DigitalId')),
    attendance: L(() => import('@/portals/student/Attendance')),
    timetable: L(() => import('@/portals/student/Timetable')),
    marks: L(() => import('@/portals/student/Marksheet')),
    electives: L(() => import('@/portals/student/Electives')),
    details: L(() => import('@/portals/student/MyDetails')),
    'seat-cabin': L(() => import('@/portals/student/SeatCabin')),
    fees: L(() => import('@/portals/student/Fees')),
  },
  lab: {
    '': L(() => import('@/portals/professor/MySalary')),
  },
  accountant: {
    '': L(() => import('@/portals/accountant/Collection')),
    structures: L(() => import('@/portals/accountant/FeeStructures')),
    terms: L(() => import('@/portals/accountant/SemesterFees')),
    payroll: L(() => import('@/portals/accountant/Payroll')),
    defaulters: L(() => import('@/portals/accountant/Defaulters')),
    receipts: L(() => import('@/portals/accountant/Receipts')),
  },
};

const Loading = () => <div className="grid h-40 place-items-center"><Spinner className="h-6 w-6" /></div>;

function Guard({ role, children }) {
  const { user } = useAuth();
  const loc = useLocation();
  if (!user) return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  if (user.mustChangePassword) return <Navigate to="/force-password" replace />;
  if (user.needsDetails && role === 'student') return <Navigate to="/welcome" replace />; // asked once, right after the first login
  if (user.role !== role) return <Navigate to={roleHome(user.role)} replace />;
  return children;
}

/** Page wrapper that respects the admin's module toggles (server enforces them too). */
function ModuleGate({ mod, children }) {
  const { moduleOn } = useSite();
  if (mod && !moduleOn(...mod)) return <EmptyState icon={Ban} title="This module is turned off" hint="Your administrator has disabled this section of the portal." />;
  return children;
}

const roleOfKey = (key) => (key === 'lab' ? 'lab_assistant' : key);
function roleRoutes(key) {
  const items = NAV[roleOfKey(key)];
  return Object.entries(pages[key]).map(([path, Page]) => {
    const item = items.find((i) => i.to === `/${key}${path ? `/${path}` : ''}`);
    return <Route key={path} path={path} element={<ModuleGate mod={item?.mod}><Suspense fallback={<Loading />}><Page /></Suspense></ModuleGate>} />;
  });
}

export default function App() {
  const { user } = useAuth();
  return (
    <Routes>
      <Route path="/login" element={user ? <Navigate to={user.mustChangePassword ? '/force-password' : user.needsDetails ? '/welcome' : roleHome(user.role)} replace /> : <Login />} />
      <Route path="/welcome" element={!user ? <Navigate to="/login" replace /> : user.mustChangePassword ? <Navigate to="/force-password" replace /> : user.role === 'student' && user.needsDetails ? <MyDetails forced /> : <Navigate to={roleHome(user.role)} replace />} />
      <Route path="/force-password" element={user ? <ForcePasswordReset /> : <Navigate to="/login" replace />} />
      {Object.keys(pages).map((key) => (
        <Route key={key} path={`/${key}`} element={<Guard role={roleOfKey(key)}><AppShell /></Guard>}>
          {roleRoutes(key)}
          <Route path="*" element={<Navigate to={`/${key}`} replace />} />
        </Route>
      ))}
      <Route path="*" element={<Navigate to={user ? roleHome(user.role) : '/login'} replace />} />
    </Routes>
  );
}
