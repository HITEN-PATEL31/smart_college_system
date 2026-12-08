import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';
import { useSite } from '@/context/ThemeContext';
import { NAV } from './nav';

/** Menu items for the signed-in role, honouring admin module toggles and the professor's timetable permission. */
export function useNavItems() {
  const { user } = useAuth();
  const { moduleOn } = useSite();
  const perm = useQuery({
    queryKey: ['tt', 'perm-me'], queryFn: () => api.get('/timetable/permissions/me'), staleTime: 60_000, retry: false,
    enabled: user.role === 'professor' && moduleOn('professor', 'timetable'),
  });
  const mentor = useQuery({ queryKey: ['mentor', 'divisions'], queryFn: () => api.get('/mentor/divisions'), staleTime: 60_000, retry: false, enabled: user.role === 'professor' });
  const has = { ttManager: perm.data?.canManage, mentor: mentor.data?.length > 0 };
  return (NAV[user.role] || []).filter((i) => (!i.mod || moduleOn(...i.mod)) && (!i.needs || has[i.needs]));
}
