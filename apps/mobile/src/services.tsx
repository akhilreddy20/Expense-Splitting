import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React, { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react';
import { ApiClient } from './api/client';
import { createApi, type Api } from './api/endpoints';
import { NetworkError } from './api/errors';
import { SessionStore, type SessionState, type SessionStorage } from './session/session';

export interface Services {
  session: SessionStore;
  api: Api;
  queryClient: QueryClient;
}

/** The composition root: everything the screens need, wired once and replaceable in tests. */
export function createServices(deps: {
  baseUrl: string;
  storage: SessionStorage;
  fetch: typeof fetch;
}): Services {
  const session = new SessionStore(deps.storage);
  const client = new ApiClient({ baseUrl: deps.baseUrl, session, fetch: deps.fetch });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { staleTime: 30_000, retry: (n, err) => err instanceof NetworkError && n < 1 },
      mutations: { retry: false },
    },
  });

  // Cached groups belong to one person. Drop them the moment that person changes, before any screen can draw.
  let owner: string | null = null;
  session.subscribe(() => {
    const s = session.getState();
    const next = s.status === 'authenticated' ? s.user.id : null;
    if (next !== owner) queryClient.clear();
    owner = next;
  });
  return { session, api: createApi(client, session), queryClient };
}

const Context = createContext<Services | null>(null);

export function ServicesProvider({
  services,
  children,
}: {
  services: Services;
  children: ReactNode;
}) {
  return (
    <Context.Provider value={services}>
      <QueryClientProvider client={services.queryClient}>{children}</QueryClientProvider>
    </Context.Provider>
  );
}

function useServices(): Services {
  const s = useContext(Context);
  if (!s) throw new Error('ServicesProvider is missing');
  return s;
}
export const useApi = (): Api => useServices().api;
export function useSession(): SessionState {
  const { session } = useServices();
  return useSyncExternalStore(session.subscribe, session.getState);
}
export function useUserId(): string {
  const s = useSession();
  return s.status === 'authenticated' ? s.user.id : '';
}
