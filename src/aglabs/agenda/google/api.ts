// Minimal Google OAuth + Calendar v3 client (server only). Uses fetch so tests
// can inject a fake implementation.
import {
  GOOGLE_SCOPES,
  callbackUrl,
  googleClient,
  googleEndpoints,
} from './config';

export class GoogleApiError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string
  ) {
    super(`Google API ${status}: ${reason}`);
  }
  /** Token revoked/expired or scopes removed: the user must reconnect. */
  get needsReconnect() {
    return this.status === 401 || this.reason === 'invalid_grant';
  }
}

export type GoogleTime = {
  dateTime?: string;
  date?: string;
  timeZone?: string;
};
export type GoogleEvent = {
  id: string;
  etag?: string;
  status?: 'confirmed' | 'tentative' | 'cancelled';
  summary?: string;
  description?: string;
  transparency?: 'opaque' | 'transparent';
  start?: GoogleTime;
  end?: GoogleTime;
  attendees?: { self?: boolean; responseStatus?: string }[];
  extendedProperties?: { private?: Record<string, string> };
};
export type GoogleCalendar = {
  id: string;
  summary: string;
  primary?: boolean;
  accessRole: string;
  timeZone?: string;
};
export type TokenSet = {
  accessToken: string;
  expiresAt: number;
  refreshToken?: string;
  scope: string[];
};

type Fetch = typeof fetch;

async function failure(response: Response): Promise<GoogleApiError> {
  let reason = response.statusText || 'error';
  try {
    const body = (await response.json()) as {
      error?: string | { message?: string; errors?: { reason?: string }[] };
    };
    if (typeof body.error === 'string') reason = body.error;
    else if (body.error)
      reason = body.error.errors?.[0]?.reason ?? body.error.message ?? reason;
  } catch {
    // Non-JSON body: keep the status text.
  }
  return new GoogleApiError(response.status, reason.slice(0, 120));
}

export function authorizationUrl(state: string) {
  const client = googleClient();
  const redirect = callbackUrl();
  if (!client || !redirect) throw new Error('Google Agenda não configurado');
  const url = new URL(googleEndpoints().auth);
  url.search = new URLSearchParams({
    client_id: client.id,
    redirect_uri: redirect,
    response_type: 'code',
    scope: GOOGLE_SCOPES.join(' '),
    access_type: 'offline',
    // Always return a refresh token, also when reconnecting the same account.
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
  }).toString();
  return url.toString();
}

async function tokenRequest(
  body: Record<string, string>,
  f: Fetch
): Promise<TokenSet> {
  const client = googleClient();
  if (!client) throw new Error('Google Agenda não configurado');
  const response = await f(googleEndpoints().token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: client.id,
      client_secret: client.secret,
      ...body,
    }),
    cache: 'no-store',
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw await failure(response);
  const data = (await response.json()) as {
    access_token: string;
    expires_in: number;
    refresh_token?: string;
    scope?: string;
  };
  return {
    accessToken: data.access_token,
    expiresAt: Date.now() + Math.max(60, data.expires_in - 60) * 1000,
    refreshToken: data.refresh_token,
    scope: (data.scope ?? '').split(/\s+/).filter(Boolean),
  };
}

export function exchangeCode(code: string, f: Fetch = fetch) {
  const redirect = callbackUrl();
  if (!redirect) throw new Error('Google Agenda não configurado');
  return tokenRequest(
    { code, grant_type: 'authorization_code', redirect_uri: redirect },
    f
  );
}

export function refreshAccessToken(refreshToken: string, f: Fetch = fetch) {
  return tokenRequest(
    { refresh_token: refreshToken, grant_type: 'refresh_token' },
    f
  );
}

/** Best effort: the local connection is removed even if Google is unreachable. */
export async function revokeToken(token: string, f: Fetch = fetch) {
  try {
    await f(googleEndpoints().revoke, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
      cache: 'no-store',
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    // Ignore: revocation can also be done from the Google account page.
  }
}

export type CalendarApi = ReturnType<typeof calendarApi>;

export function calendarApi(accessToken: string, f: Fetch = fetch) {
  const base = googleEndpoints().api;
  async function call<T>(
    path: string,
    init: RequestInit = {},
    ok: number[] = []
  ) {
    const response = await f(`${base}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 204 || ok.includes(response.status))
      return null as T;
    if (!response.ok) throw await failure(response);
    return (await response.json()) as T;
  }
  const cal = (id: string) => `/calendars/${encodeURIComponent(id)}`;
  return {
    async calendars() {
      const out: GoogleCalendar[] = [];
      let pageToken: string | undefined;
      do {
        const q = new URLSearchParams({
          minAccessRole: 'writer',
          maxResults: '250',
        });
        if (pageToken) q.set('pageToken', pageToken);
        const page = await call<{
          items?: GoogleCalendar[];
          nextPageToken?: string;
        }>(`/users/me/calendarList?${q}`);
        out.push(...(page.items ?? []));
        pageToken = page.nextPageToken;
      } while (pageToken && out.length < 500);
      return out;
    },
    /** One page of changes. With syncToken: incremental; without: from timeMin. */
    listEvents(
      calendarId: string,
      opts: { syncToken?: string; timeMin?: string; pageToken?: string }
    ) {
      const q = new URLSearchParams({
        singleEvents: 'true',
        showDeleted: 'true',
        maxResults: '250',
      });
      if (opts.syncToken) q.set('syncToken', opts.syncToken);
      else if (opts.timeMin) q.set('timeMin', opts.timeMin);
      if (opts.pageToken) q.set('pageToken', opts.pageToken);
      return call<{
        items?: GoogleEvent[];
        nextPageToken?: string;
        nextSyncToken?: string;
      }>(`${cal(calendarId)}/events?${q}`);
    },
    getEvent(calendarId: string, eventId: string) {
      return call<GoogleEvent | null>(
        `${cal(calendarId)}/events/${encodeURIComponent(eventId)}`,
        {},
        [404, 410]
      );
    },
    insertEvent(calendarId: string, event: Partial<GoogleEvent>) {
      return call<GoogleEvent>(`${cal(calendarId)}/events`, {
        method: 'POST',
        body: JSON.stringify(event),
      });
    },
    patchEvent(
      calendarId: string,
      eventId: string,
      event: Partial<GoogleEvent>
    ) {
      return call<GoogleEvent | null>(
        `${cal(calendarId)}/events/${encodeURIComponent(eventId)}`,
        { method: 'PATCH', body: JSON.stringify(event) },
        [404, 410]
      );
    },
    /** Returns true when gone, including already deleted. */
    async deleteEvent(calendarId: string, eventId: string) {
      await call<null>(
        `${cal(calendarId)}/events/${encodeURIComponent(eventId)}`,
        { method: 'DELETE' },
        [404, 410]
      );
      return true;
    },
  };
}
