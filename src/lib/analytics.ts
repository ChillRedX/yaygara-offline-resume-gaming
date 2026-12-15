import { getEnv } from '@/lib/env';

type EventProps = Record<string, string | number | boolean>;

declare global {
  interface Window {
    umami?: { track: (name: string, data?: EventProps) => void };
    gtag?: (command: 'event', name: string, params?: EventProps) => void;
    ym?: (counterId: number, method: 'reachGoal', target: string, params?: EventProps) => void;
  }
}

// Sends the event to every analytics tool loaded on the page (via HEADER_JS); does nothing if none are.
export const track = (name: string, props?: EventProps) => {
  if (typeof window === 'undefined') return;
  const senders = [
    () => window.umami?.track(name, props),
    () => window.gtag?.('event', name, props),
    () => {
      const ymId = Number(getEnv('YM_COUNTER_ID'));
      if (ymId) window.ym?.(ymId, 'reachGoal', name, props);
    },
  ];
  // One failing tool must not stop the others
  for (const send of senders) {
    try {
      send();
    } catch (error) {
      console.error('Analytics error:', error);
    }
  }
};
