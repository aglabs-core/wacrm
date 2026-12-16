'use client';

// AG LABS: true on the desktop layout (md and up), false on phones, null
// before the browser answers. The Agenda renders only the view on screen.
import { useSyncExternalStore } from 'react';

const QUERY = '(min-width: 48rem)';

function subscribe(onChange: () => void) {
  const media = window.matchMedia(QUERY);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

export function useDesktop(): boolean | null {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(QUERY).matches,
    () => null
  );
}
