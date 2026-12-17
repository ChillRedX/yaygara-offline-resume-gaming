/*
    Name: Yaygara
    Author: Mert S. Kaplan, mail@mertskaplan.com
    Licence: GNU GPLv3
    Source: https://github.com/mertskaplan/yaygara
*/

import { enableMapSet } from "immer";
enableMapSet();
import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import {
  createBrowserRouter,
  RouterProvider,
} from "react-router-dom";
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { RouteErrorBoundary } from '@/components/RouteErrorBoundary';
import '@/index.css'
import { LanguageWrapper } from '@/components/LanguageWrapper';
import { RootRedirector } from '@/components/RootRedirector';
import { ThemeManager } from '@/components/ThemeManager';
import { preloadTranslations, refreshTranslations } from '@/lib/i18n';
import { SuspenseLayout } from '@/components/SuspenseLayout';
import { registerSW } from 'virtual:pwa-register';

// Preload all language files on app startup for instant language switching
preloadTranslations();

const HomePage = lazy(() => import('@/pages/HomePage').then(m => ({ default: m.HomePage })));
const SetupPage = lazy(() => import('@/pages/SetupPage').then(m => ({ default: m.SetupPage })));
const GamePage = lazy(() => import('@/pages/GamePage').then(m => ({ default: m.GamePage })));
const ScoreboardPage = lazy(() => import('@/pages/ScoreboardPage').then(m => ({ default: m.ScoreboardPage })));

import { fetchDecksManifest, fetchFullDeck } from '@/lib/decks';

const getServiceWorkerContainer = (): ServiceWorkerContainer | undefined => {
  try {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return undefined;
    return navigator.serviceWorker;
  } catch (error) {
    console.warn('Service workers are unavailable in this browser.', error);
    return undefined;
  }
};

const isMetaInAppBrowser = (): boolean => {
  try {
    return typeof navigator !== 'undefined' && /(FBAN|FBAV|Instagram)/i.test(navigator.userAgent);
  } catch (error) {
    console.warn('Could not inspect browser user agent.', error);
    return false;
  }
};

// Preload components and decks in the background for instant navigation and offline support
const preloadAssets = () => {
  // Wait for initial render and idle time
  if (typeof window !== 'undefined') {
    window.addEventListener('load', () => {
      // Small delay to ensure initial load is completely finished
      setTimeout(async () => {
        // 1. Preload JS Pages (non-blocking)
        import('@/pages/SetupPage');
        setTimeout(() => import('@/pages/GamePage'), 1000);
        setTimeout(() => import('@/pages/ScoreboardPage'), 2000);

        // 2. Refresh Translations and then Preload Decks
        try {
          // Force a background refresh of translation files from the network for immediate UI update
          await refreshTranslations().catch(() => { });

          // Preload decks sequentially to avoid network congestion
          const filenames = await fetchDecksManifest();
          filenames.forEach((filename: string, index: number) => {
            setTimeout(() => {
              fetchFullDeck(filename).catch(() => { });
            }, 1000 + (index * 500));
          });
        } catch (e) {
          console.error("Failed to refresh translations or preload decks", e);
        }
      }, 2000);
    });
  }
};

preloadAssets();

import { isTelemetryEnabled, getTelemetryUrl } from '@/lib/env';
if (isTelemetryEnabled()) {
  console.log(`%c📡 Telemetry: ENABLED\n🔗 Target: ${getTelemetryUrl()}`, 'color: #0ea5e9; font-weight: bold; font-size: 12px;');
}

import { track } from '@/lib/analytics';
window.addEventListener('appinstalled', () => track('pwa_install'));

const router = createBrowserRouter([
  {
    path: "/",
    element: <RootRedirector />,
    errorElement: <RouteErrorBoundary />,
  },
  {
    path: "/:lang",
    element: <SuspenseLayout><LanguageWrapper><HomePage /></LanguageWrapper></SuspenseLayout>,
    errorElement: <RouteErrorBoundary />,
  },
  {
    path: "/:lang/setup",
    element: <SuspenseLayout><LanguageWrapper><SetupPage /></LanguageWrapper></SuspenseLayout>,
    errorElement: <RouteErrorBoundary />,
  },
  {
    path: "/:lang/kurulum",
    element: <SuspenseLayout><LanguageWrapper><SetupPage /></LanguageWrapper></SuspenseLayout>,
    errorElement: <RouteErrorBoundary />,
  },
  {
    path: "/:lang/play",
    element: <SuspenseLayout><LanguageWrapper><GamePage /></LanguageWrapper></SuspenseLayout>,
    errorElement: <RouteErrorBoundary />,
  },
  {
    path: "/:lang/oyun",
    element: <SuspenseLayout><LanguageWrapper><GamePage /></LanguageWrapper></SuspenseLayout>,
    errorElement: <RouteErrorBoundary />,
  },
  {
    path: "/:lang/score",
    element: <SuspenseLayout><LanguageWrapper><ScoreboardPage /></LanguageWrapper></SuspenseLayout>,
    errorElement: <RouteErrorBoundary />,
  },
  {
    path: "/:lang/skor",
    element: <SuspenseLayout><LanguageWrapper><ScoreboardPage /></LanguageWrapper></SuspenseLayout>,
    errorElement: <RouteErrorBoundary />,
  },
], {
  future: {
    v7_relativeSplatPath: true,
  },
});
import { LazyMotion, domAnimation } from 'framer-motion';

// Do not touch this code
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <ThemeManager>
        <LazyMotion features={domAnimation}>
          <RouterProvider
            router={router}
            future={{ v7_startTransition: true }}
          />
        </LazyMotion>
      </ThemeManager>
    </ErrorBoundary>
  </StrictMode>,
)
if (import.meta.env.PROD && getServiceWorkerContainer() && !isMetaInAppBrowser()) {
  try {
    registerSW({
      immediate: true,
      onRegisterError(error) {
        console.error('Service-worker registration failed:', error);
      },
    });
  } catch (error) {
    console.error('Could not register the service worker.', error);
  }
}