// AG LABS: client cache of Agenda weeks. Switching weeks shows a week that is
// already here right away (and refreshes it behind the scenes), and the
// weeks around the one on screen are fetched ahead, so ‹ › feels instant.
// Server-derived per session: the page clears it when the account changes.
import type { Week } from './types';

export type WeekResult = { data: Week } | { status: number };

type Entry = { at: number; data?: Week; promise: Promise<WeekResult> };

const MAX_ENTRIES = 24;
const cache = new Map<string, Entry>();

export function weekUrl(professional: string, date: string) {
  const q = new URLSearchParams();
  if (professional) q.set('professional', professional);
  if (date) q.set('week', date);
  return `/api/aglabs/agenda?${q}`;
}

/** The last week loaded for this address, however old. */
export function peekWeek(url: string): Week | undefined {
  return cache.get(url)?.data;
}

/**
 * The week at this address: the one already loaded or loading if it is
 * younger than maxAgeMs, otherwise a new request. A failed request is not
 * kept, so the next call tries again.
 */
export function loadWeek(url: string, maxAgeMs: number): Promise<WeekResult> {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at <= maxAgeMs) return hit.promise;
  const entry: Entry = {
    at: Date.now(),
    data: hit?.data,
    promise: fetch(url, { cache: 'no-store' })
      .then(async (response): Promise<WeekResult> => {
        if (!response.ok) return { status: response.status };
        return { data: (await response.json()) as Week };
      })
      .catch((): WeekResult => ({ status: 0 })),
  };
  entry.promise.then((result) => {
    if (cache.get(url) !== entry) return;
    if ('data' in result) entry.data = result.data;
    else cache.delete(url);
  });
  cache.delete(url);
  cache.set(url, entry);
  while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value!);
  return entry.promise;
}

/** Drop every week (after a change, or when the account changes). */
export function forgetWeeks() {
  cache.clear();
}

let owner: string | null = null;

/** Who the cached weeks belong to; a different account starts empty. */
export function claimWeeks(account: string) {
  if (owner !== null && owner !== account) cache.clear();
  owner = account;
}
