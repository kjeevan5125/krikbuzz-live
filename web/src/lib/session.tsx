import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, setToken, whenSessionExpires, type User } from './api';
import { store } from './store';

interface Session { token: string; user: User }
interface SessionValue { user: User | null; login: (email: string, password: string) => Promise<User>; signup: (email: string, password: string, name: string) => Promise<User>; logout: () => void }
const Context = createContext<SessionValue>(null!);
export const useSession = () => useContext(Context);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(() => {
    const saved = store.get<Session>('session');
    setToken(saved?.token ?? null);
    return saved;
  });
  const save = useCallback((next: Session | null) => {
    setToken(next?.token ?? null);
    store.set('session', next);
    setSession(next);
  }, []);
  useEffect(() => {
    whenSessionExpires(() => save(null));
    if (store.get<Session>('session')) api('/auth/me').catch(() => {});
  }, [save]);
  const value = useMemo<SessionValue>(() => ({
    user: session?.user ?? null,
    login: async (email, password) => { const s = await api<Session>('/auth/login', { body: { email, password } }); save(s); return s.user; },
    signup: async (email, password, name) => { const s = await api<Session>('/auth/signup', { body: { email, password, name } }); save(s); return s.user; },
    logout: () => save(null),
  }), [session, save]);
  return <Context value={value}>{children}</Context>;
}
