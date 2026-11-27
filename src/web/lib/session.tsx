import { createContext, useContext, type ReactNode } from 'react';
import { useApi } from './hooks';

export interface Me {
  user: null | { id: string; name: string; email: string; timezone: string; roles: string[]; permissions: string[] };
  org?: { name: string; slug: string };
  authMode: string;
  productName: string;
}
const Ctx = createContext<{ me: Me | null; reload: () => void; loading: boolean }>({ me: null, reload: () => {}, loading: true });

export function SessionProvider({ children }: { children: ReactNode }) {
  const s = useApi<Me>('/api/auth/me');
  return <Ctx.Provider value={{ me: s.data, reload: s.reload, loading: s.loading }}>{children}</Ctx.Provider>;
}
export const useSession = () => useContext(Ctx);
export const hasPerm = (me: Me | null, p: string) => !!me?.user?.permissions.includes(p);
