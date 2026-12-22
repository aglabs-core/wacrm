import { describe, expect, it } from 'vitest';
import { CRM_PROPERTY, eventBody, eventIdFor, inbound } from './mapping';

const now = Date.parse('2026-12-09T12:00:00Z');
const tz = 'America/Sao_Paulo';
const crmId = '7a1f2c34-5b6d-4e7f-8a9b-0c1d2e3f4a5b';

describe('eventIdFor', () => {
  it('is stable and uses only base32hex characters', () => {
    expect(eventIdFor(crmId)).toBe(eventIdFor(crmId));
    expect(eventIdFor(crmId)).toMatch(/^[0-9a-v]{40}$/);
    expect(eventIdFor(crmId)).not.toBe(eventIdFor(crmId.replace('7', '8')));
  });
});

describe('eventBody', () => {
  const base = {
    id: crmId,
    starts_at: '2026-12-10T13:00:00.000Z',
    ends_at: '2026-12-10T13:30:00.000Z',
    title: 'Avaliação',
    note: 'Primeira visita',
    source: 'crm' as const,
    contact: { name: 'Maria Teste', phone: '5511999990000' },
  };
  it('writes title, contact, note and the CRM marker for CRM bookings', () => {
    const body = eventBody(base);
    expect(body.summary).toBe('Avaliação · Maria Teste');
    expect(body.description).toContain('Telefone: 5511999990000');
    expect(body.description).toContain('Primeira visita');
    expect(body.extendedProperties?.private?.[CRM_PROPERTY]).toBe(crmId);
    expect(body.start?.dateTime).toBe(base.starts_at);
  });
  it('only moves the time of events created on Google', () => {
    const body = eventBody({ ...base, source: 'google' });
    expect(Object.keys(body).sort()).toEqual(['end', 'start']);
  });
});

describe('inbound', () => {
  const event = {
    id: 'abc123',
    etag: '"1"',
    status: 'confirmed' as const,
    summary: 'Consulta pelo celular',
    start: { dateTime: '2026-12-11T10:00:00-03:00' },
    end: { dateTime: '2026-12-11T11:00:00-03:00' },
  };
  it('maps a timed event to a booking', () => {
    expect(inbound(event, tz, now)).toEqual({
      action: 'upsert',
      eventId: 'abc123',
      etag: '"1"',
      crmId: null,
      kind: 'booking',
      startsAt: '2026-12-11T13:00:00.000Z',
      endsAt: '2026-12-11T14:00:00.000Z',
      title: 'Consulta pelo celular',
    });
  });
  it('maps all-day events to a block in the professional zone', () => {
    const change = inbound(
      { ...event, start: { date: '2026-12-24' }, end: { date: '2026-12-25' } },
      tz,
      now
    );
    expect(change).toMatchObject({
      action: 'upsert',
      kind: 'block',
      startsAt: '2026-12-24T03:00:00.000Z',
      endsAt: '2026-12-25T03:00:00.000Z',
    });
  });
  it('cancels deleted, free and declined events', () => {
    expect(inbound({ ...event, status: 'cancelled' }, tz, now).action).toBe(
      'cancel'
    );
    expect(
      inbound({ ...event, transparency: 'transparent' }, tz, now).action
    ).toBe('cancel');
    expect(
      inbound(
        { ...event, attendees: [{ self: true, responseStatus: 'declined' }] },
        tz,
        now
      ).action
    ).toBe('cancel');
  });
  it('recognises events created by the CRM', () => {
    const change = inbound(
      {
        ...event,
        extendedProperties: {
          private: { [CRM_PROPERTY]: crmId.toUpperCase() },
        },
      },
      tz,
      now
    );
    expect(change).toMatchObject({ action: 'upsert', crmId });
  });
  it('ignores events far outside the kept window', () => {
    expect(
      inbound(
        {
          ...event,
          start: { dateTime: '2029-01-01T10:00:00Z' },
          end: { dateTime: '2029-01-01T11:00:00Z' },
        },
        tz,
        now
      ).action
    ).toBe('skip');
    expect(inbound({ ...event, end: event.start }, tz, now).action).toBe(
      'skip'
    );
  });
});
