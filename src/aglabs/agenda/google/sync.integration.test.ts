// Two-way sync against a real (disposable) Supabase database and an in-memory
// Google Calendar. Runs only when AGENDA_IT_SUPABASE_URL, AGENDA_IT_SERVICE_KEY,
// AGENDA_IT_ACCOUNT_ID and AGENDA_IT_PROFESSIONAL_ID point at a local stack with
// all migrations applied and one active professional without bookings.
import { randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { decrypt, encrypt } from '@/lib/whatsapp/encryption';
import { GoogleApiError, type CalendarApi, type GoogleEvent } from './api';
import { CRM_PROPERTY, eventIdFor } from './mapping';
import { accessToken, pullChanges, pushPending, type Connection } from './sync';

const url = process.env.AGENDA_IT_SUPABASE_URL;
const key = process.env.AGENDA_IT_SERVICE_KEY;

class FakeCalendar {
  seq = 0;
  events = new Map<string, GoogleEvent & { seq: number }>();
  private touch(e: GoogleEvent) {
    this.seq += 1;
    const stored = { ...e, etag: `"${this.seq}"`, seq: this.seq };
    this.events.set(e.id, stored);
    return stored;
  }
  /** Changes made directly on Google (phone, web). */
  external = {
    create: (e: Omit<GoogleEvent, 'id'>) =>
      this.touch({ ...e, id: `ext${this.seq + 1}`, status: 'confirmed' }),
    move: (id: string, start: string, end: string) =>
      this.touch({
        ...this.events.get(id)!,
        start: { dateTime: start },
        end: { dateTime: end },
      }),
    remove: (id: string) =>
      this.touch({ ...this.events.get(id)!, status: 'cancelled' }),
  };
  api: CalendarApi = {
    calendars: async () => [
      { id: 'cal', summary: 'Teste', accessRole: 'owner', primary: true },
    ],
    listEvents: async (_cal, opts) => {
      const since = opts.syncToken ? Number(opts.syncToken) : 0;
      const items = [...this.events.values()]
        .filter((e) => e.seq > since && (since > 0 || e.status !== 'cancelled'))
        .map((event) => {
          const { seq, ...e } = event;
          void seq;
          return e;
        });
      return { items, nextSyncToken: String(this.seq) };
    },
    getEvent: async (_cal, id) => this.events.get(id) ?? null,
    insertEvent: async (_cal, e) => {
      if (e.id && this.events.has(e.id))
        throw new GoogleApiError(409, 'duplicate');
      return this.touch({
        ...(e as GoogleEvent),
        id: e.id ?? randomUUID().replace(/-/g, ''),
      });
    },
    patchEvent: async (_cal, id, e) => {
      const current = this.events.get(id);
      if (!current) return null;
      return this.touch({ ...current, ...e, id } as GoogleEvent);
    },
    deleteEvent: async (_cal, id) => {
      if (this.events.has(id)) this.external.remove(id);
      return true;
    },
  };
}

describe.skipIf(!url || !key || !process.env.AGENDA_IT_PROFESSIONAL_ID)(
  'Agenda ↔ Google sync (database)',
  () => {
    let db: SupabaseClient;
    const google = new FakeCalendar();
    // Provisioned beforehand (professionals are not writable by service_role).
    const accountId = process.env.AGENDA_IT_ACCOUNT_ID ?? '';
    const professionalId = process.env.AGENDA_IT_PROFESSIONAL_ID ?? '';
    let conn: Connection;

    const rows = async () => {
      const { data, error } = await db
        .from('aglabs_agenda_reservations')
        .select(
          'id,starts_at,ends_at,title,source,cancelled_at,sync_state,google_event_id,conflict'
        )
        .eq('account_id', accountId)
        .order('starts_at');
      if (error) throw error;
      return data!;
    };
    const sync = async () => {
      await pushPending(db, conn, google.api);
      const { data } = await db
        .from('aglabs_agenda_google_connections')
        .select('sync_token')
        .eq('account_id', accountId)
        .single();
      conn.sync_token = data!.sync_token;
      await pullChanges(db, conn, google.api);
      const after = await db
        .from('aglabs_agenda_google_connections')
        .select('sync_token')
        .eq('account_id', accountId)
        .single();
      conn.sync_token = after.data!.sync_token;
    };

    beforeAll(async () => {
      db = createClient(url!, key!, { auth: { persistSession: false } });
      const c = await db.from('aglabs_agenda_google_connections').insert({
        account_id: accountId,
        professional_id: professionalId,
        status: 'active',
        calendar_id: 'cal',
        refresh_token: 'unused',
      });
      if (c.error) throw c.error;
      conn = {
        account_id: accountId,
        professional_id: professionalId,
        status: 'active',
        calendar_id: 'cal',
        refresh_token: 'unused',
        access_token: null,
        access_token_expires_at: null,
        sync_token: null,
      };
    });

    afterAll(async () => {
      if (!db) return;
      await db
        .from('aglabs_agenda_google_connections')
        .delete()
        .eq('account_id', accountId)
        .eq('professional_id', professionalId);
      await db
        .from('aglabs_agenda_reservations')
        .delete()
        .eq('account_id', accountId)
        .eq('professional_id', professionalId);
    });

    it('keeps both sides equal through creates, moves and cancellations', async () => {
      // 1. Booking created in the CRM is written to Google with the CRM marker.
      const booked = await db.rpc('aglabs_agenda_book_internal', {
        p_account_id: accountId,
        p_professional_id: professionalId,
        p_request_id: randomUUID(),
        p_starts_at: '2026-12-10T13:00:00Z',
        p_ends_at: '2026-12-10T13:30:00Z',
        p_contact_id: null,
        p_title: 'Avaliação',
        p_note: 'Primeira vez',
      });
      expect(booked.data.status).toBe('reserved');
      const crmId = booked.data.id as string;
      await sync();
      const event = google.events.get(eventIdFor(crmId))!;
      expect(event.summary).toBe('Avaliação');
      expect(event.extendedProperties?.private?.[CRM_PROPERTY]).toBe(crmId);
      expect((await rows())[0]).toMatchObject({
        sync_state: 'synced',
        google_event_id: event.id,
      });

      // 2. Rescheduled on the phone: the CRM follows.
      google.external.move(
        event.id,
        '2026-12-10T15:00:00Z',
        '2026-12-10T15:30:00Z'
      );
      await sync();
      expect(
        Date.parse((await rows()).find((r) => r.id === crmId)!.starts_at)
      ).toBe(Date.parse('2026-12-10T15:00:00Z'));

      // 3. Created on the phone: appears in the CRM as a Google booking.
      const phone = google.external.create({
        summary: 'Marcado no celular',
        start: { dateTime: '2026-12-11T13:00:00Z' },
        end: { dateTime: '2026-12-11T14:00:00Z' },
      });
      await sync();
      const mirrored = (await rows()).find(
        (r) => r.google_event_id === phone.id
      )!;
      expect(mirrored).toMatchObject({
        source: 'google',
        title: 'Marcado no celular',
      });

      // 4. Rescheduled in the CRM: Google moves, its title is kept.
      const moved = await db.rpc('aglabs_agenda_update_internal', {
        p_account_id: accountId,
        p_reservation: mirrored.id,
        p_starts_at: '2026-12-11T16:00:00Z',
        p_ends_at: '2026-12-11T17:00:00Z',
        p_contact_id: null,
        p_title: 'Marcado no celular',
        p_note: null,
        p_cancel: false,
      });
      expect(moved.data.status).toBe('updated');
      await sync();
      expect(google.events.get(phone.id)).toMatchObject({
        summary: 'Marcado no celular',
        start: { dateTime: '2026-12-11T16:00:00.000Z' },
      });
      expect((await rows()).find((r) => r.id === mirrored.id)!.sync_state).toBe(
        'synced'
      );

      // 5. Deleted on the phone: the CRM booking is cancelled.
      google.external.remove(event.id);
      await sync();
      expect(
        (await rows()).find((r) => r.id === crmId)!.cancelled_at
      ).not.toBeNull();

      // 6. Cancelled in the CRM: removed from Google.
      await db.rpc('aglabs_agenda_update_internal', {
        p_account_id: accountId,
        p_reservation: mirrored.id,
        p_starts_at: null,
        p_ends_at: null,
        p_contact_id: null,
        p_title: null,
        p_note: null,
        p_cancel: true,
      });
      await sync();
      expect(google.events.get(phone.id)!.status).toBe('cancelled');
    });

    it('does not duplicate an event when the first write response was lost', async () => {
      const booked = await db.rpc('aglabs_agenda_book_internal', {
        p_account_id: accountId,
        p_professional_id: professionalId,
        p_request_id: randomUUID(),
        p_starts_at: '2026-12-12T13:00:00Z',
        p_ends_at: '2026-12-12T14:00:00Z',
        p_contact_id: null,
        p_title: 'Retorno',
        p_note: null,
      });
      const crmId = booked.data.id as string;
      // Google created it, but the CRM never heard back.
      await google.api.insertEvent('cal', {
        id: eventIdFor(crmId),
        summary: 'Retorno',
      });
      const before = google.events.size;
      await sync();
      expect(google.events.size).toBe(before);
      expect((await rows()).find((r) => r.id === crmId)).toMatchObject({
        sync_state: 'synced',
        google_event_id: eventIdFor(crmId),
      });
    });

    it('flags an event created on Google over an existing booking instead of dropping it', async () => {
      const clash = google.external.create({
        summary: 'Encaixe',
        start: { dateTime: '2026-12-12T13:30:00Z' },
        end: { dateTime: '2026-12-12T14:30:00Z' },
      });
      await sync();
      expect(
        (await rows()).find((r) => r.google_event_id === clash.id)
      ).toMatchObject({
        conflict: true,
        cancelled_at: null,
      });
    });

    it('discards events from a calendar replaced while its response was pending', async () => {
      let release!: (page: {
        items: GoogleEvent[];
        nextSyncToken: string;
      }) => void;
      let started!: () => void;
      const called = new Promise<void>((resolve) => {
        started = resolve;
      });
      const response = new Promise<{
        items: GoogleEvent[];
        nextSyncToken: string;
      }>((resolve) => {
        release = resolve;
      });
      const pending = pullChanges(
        db,
        { ...conn },
        {
          ...google.api,
          listEvents: async () => {
            started();
            return response;
          },
        }
      );
      await called;
      try {
        const changed = await db
          .from('aglabs_agenda_google_connections')
          .update({
            calendar_id: 'replacement',
            refresh_token: 'replacement-refresh',
            sync_token: null,
          })
          .eq('account_id', accountId)
          .eq('professional_id', professionalId);
        if (changed.error) throw changed.error;
        release({
          items: [
            {
              id: 'stale-old-calendar-event',
              summary: 'Must not import',
              start: { dateTime: '2026-12-15T13:00:00Z' },
              end: { dateTime: '2026-12-15T14:00:00Z' },
            },
          ],
          nextSyncToken: 'old-calendar-token',
        });
        const outcome = await Promise.allSettled([pending]);
        expect(
          (await rows()).filter(
            (r) => r.google_event_id === 'stale-old-calendar-event'
          )
        ).toHaveLength(0);
        expect(outcome[0].status).toBe('rejected');
      } finally {
        await db
          .from('aglabs_agenda_google_connections')
          .update({
            calendar_id: conn.calendar_id,
            refresh_token: conn.refresh_token,
            sync_token: conn.sync_token,
          })
          .eq('account_id', accountId)
          .eq('professional_id', professionalId);
      }
    });

    it('does not replace a new connection with a late token refresh (real database)', async () => {
      vi.stubEnv('GOOGLE_CALENDAR_CLIENT_ID', 'fixture-client');
      vi.stubEnv('GOOGLE_CALENDAR_CLIENT_SECRET', 'fixture-client-secret');
      const old = {
        ...conn,
        refresh_token: encrypt('old-refresh'),
        access_token: null,
        access_token_expires_at: null,
      };
      const initial = await db
        .from('aglabs_agenda_google_connections')
        .update(old)
        .eq('account_id', accountId)
        .eq('professional_id', professionalId);
      if (initial.error) throw initial.error;
      let release!: (response: Response) => void;
      let started!: () => void;
      const called = new Promise<void>((resolve) => {
        started = resolve;
      });
      const response = new Promise<Response>((resolve) => {
        release = resolve;
      });
      const pending = accessToken(db, old, async () => {
        started();
        return response;
      });
      try {
        await called;
        const replacement = await db
          .from('aglabs_agenda_google_connections')
          .update({
            refresh_token: encrypt('new-refresh'),
            access_token: encrypt('new-access'),
          })
          .eq('account_id', accountId)
          .eq('professional_id', professionalId);
        if (replacement.error) throw replacement.error;
        release(
          Response.json({
            access_token: 'late-access',
            refresh_token: 'late-refresh',
            expires_in: 3600,
          })
        );
        await expect(pending).rejects.toThrow('connection changed');
        const current = await db
          .from('aglabs_agenda_google_connections')
          .select('refresh_token,access_token')
          .eq('account_id', accountId)
          .eq('professional_id', professionalId)
          .single();
        if (current.error) throw current.error;
        expect(decrypt(current.data.refresh_token)).toBe('new-refresh');
        expect(decrypt(current.data.access_token)).toBe('new-access');
      } finally {
        vi.unstubAllEnvs();
      }
    });
  }
);
