import { focusManager } from '@tanstack/react-query';
import React, { useEffect } from 'react';
import { AppState, StatusBar } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { API_BASE_URL } from './config';
import { RootNavigator } from './navigation/RootNavigator';
import { createServices, ServicesProvider } from './services';
import { keychainStorage } from './session/storage';

const services = createServices({ baseUrl: API_BASE_URL, storage: keychainStorage, fetch });

export function App() {
  useEffect(() => {
    void services.session.load();
    // Coming back to the app refreshes stale data, like returning to a browser tab.
    const sub = AppState.addEventListener('change', (state) =>
      focusManager.setFocused(state === 'active'),
    );
    return () => sub.remove();
  }, []);

  return (
    <SafeAreaProvider>
      <StatusBar barStyle="dark-content" />
      <ServicesProvider services={services}>
        <RootNavigator />
      </ServicesProvider>
    </SafeAreaProvider>
  );
}
