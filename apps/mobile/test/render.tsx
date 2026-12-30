import { render } from '@testing-library/react-native';
import React from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { RootNavigator } from '../src/navigation/RootNavigator';
import { createServices, ServicesProvider } from '../src/services';
import { MemoryStorage, rig, type Handler, type Reply } from './fakes';

const metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

/** The whole app from the navigator down, against a scripted server. Only the network and the Keystore are fake. */
export async function renderApp(handler: Handler, stored?: object) {
  const late = new Map<string, () => Reply>();
  const net = rig((c) => late.get(`${c.method} ${c.path}`)?.() ?? handler(c));
  const storage = new MemoryStorage();
  storage.blob = stored ? JSON.stringify(stored) : null;
  const services = createServices({ baseUrl: 'http://api', storage, fetch: net.fetch });
  services.queryClient.setDefaultOptions({
    queries: { staleTime: 30_000, retry: false, gcTime: Infinity },
  });
  await services.session.load();
  await render(
    <SafeAreaProvider initialMetrics={metrics}>
      <ServicesProvider services={services}>
        <RootNavigator />
      </ServicesProvider>
    </SafeAreaProvider>,
  );
  return {
    services,
    storage,
    calls: net.calls,
    to: net.to,
    /** Adds an answer while the app is running, for ids that the app makes up. */
    route: (key: string, answer: () => Reply) => void late.set(key, answer),
  };
}
