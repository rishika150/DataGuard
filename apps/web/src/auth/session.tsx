import { type Role, ROLES, type UserDto } from '@dataguard/contracts';
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react';
import { api, setUnauthenticatedHandler } from '../api/client';

interface Session {
  user: UserDto | null;
  checking: boolean;
  signIn: (user: UserDto) => void;
  signOut: () => Promise<void>;
  can: (role: Role) => boolean;
}
const Context = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserDto | null>(null);
  const [checking, setChecking] = useState(true);
  useEffect(() => {
    setUnauthenticatedHandler(() => setUser(null));
    api
      .get<{ user: UserDto }>('/auth/me')
      .then((r) => setUser(r.user))
      .catch(() => setUser(null))
      .finally(() => setChecking(false));
  }, []);
  const value = useMemo<Session>(
    () => ({
      user,
      checking,
      signIn: setUser,
      signOut: async () => {
        await api.post('/auth/logout');
        setUser(null);
      },
      can: (role) => user !== null && ROLES.indexOf(user.role) >= ROLES.indexOf(role),
    }),
    [user, checking],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useSession(): Session {
  const s = useContext(Context);
  if (!s) throw new Error('SessionProvider is missing');
  return s;
}
