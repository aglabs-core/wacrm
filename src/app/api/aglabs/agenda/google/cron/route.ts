// AG LABS: cron tick for the Agenda: Google sync and automatic messages. Hit every minute by the
// external pinger with the same x-cron-secret as /api/automations/cron.
import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { runGoogleSync } from '@/aglabs/agenda/google/sync';
import { runAgendaMessages } from '@/aglabs/agenda/messages';
import { engineSendText } from '@/lib/flows/meta-send';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const expected = process.env.AUTOMATION_CRON_SECRET;
  if (!expected)
    return NextResponse.json({ error: 'cron not configured' }, { status: 503 });
  const supplied = Buffer.from(request.headers.get('x-cron-secret') ?? '');
  const wanted = Buffer.from(expected);
  if (supplied.length !== wanted.length || !timingSafeEqual(supplied, wanted))
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (process.env.TOMCRM_AGENDA_ENABLED !== '1')
    return NextResponse.json({ skipped: true });
  const db = supabaseAdmin();
  const [google, messages] = await Promise.allSettled([
    runGoogleSync(db),
    runAgendaMessages(db, (args) =>
      engineSendText({ ...args, aiGenerated: false })
    ),
  ]);
  if (messages.status === 'rejected')
    console.error('[aglabs agenda messages] tick failed', messages.reason);
  if (google.status === 'rejected')
    return NextResponse.json({ error: 'sync failed' }, { status: 500 });
  return NextResponse.json({
    ...google.value,
    messages: messages.status === 'fulfilled' ? messages.value : 'failed',
  });
}
