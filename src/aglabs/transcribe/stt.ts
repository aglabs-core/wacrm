// AG LABS: transcription of inbound voice messages (issue #106).
//
// One speech-to-text service for every company: AG LABS' own Whisper on
// VPS3 (infra in the manual), reached at AGLABS_STT_URL with the bearer key
// AGLABS_STT_KEY. The CRM reads the audio from its private storage and
// sends the bytes, never a URL, so the service fetches nothing. Strictly best-effort: without the env vars, or when the
// service fails or is slow, the audio stays available without a transcript. Server only.
import { aiAllowed } from '@/aglabs/billing/ledger'
import type { SupabaseClient } from '@supabase/supabase-js';
import { parseMediaUrl } from '@/lib/storage/media-ref';

/** Same byte cap as shared-stt; duration and codecs are checked there. */
export const STT_MAX_BYTES = 8 * 1024 * 1024;
const STT_TIMEOUT_MS = 45_000;
const MEDIA_TIMEOUT_MS = 15_000;
const MAX_TRANSCRIPT_CHARS = 8_000;

interface SttConfig {
  url: string;
  key: string;
}

export function sttConfig(env: Record<string, string | undefined> = process.env): SttConfig | null {
  const url = env.AGLABS_STT_URL?.trim();
  const key = env.AGLABS_STT_KEY?.trim();
  if (!url || !key) return null;
  try {
    const endpoint = new URL(url);
    if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) return null;
    if (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && endpoint.hostname === '127.0.0.1')) return null;
  } catch {
    return null;
  }
  return { url: url.replace(/\/+$/, ''), key };
}

/** Audio bytes → text, or null on any failure. */
export async function transcribeAudio(
  audio: Uint8Array,
  mimeType: string | null,
  config: SttConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  if (audio.byteLength === 0 || audio.byteLength > STT_MAX_BYTES) return null;
  try {
    const res = await fetchImpl(`${config.url}/v1/transcribe`, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${config.key}`,
        'Content-Type': mimeType?.split(';')[0].trim().toLowerCase() || 'application/octet-stream',
      },
      body: audio as unknown as BodyInit,
      signal: AbortSignal.timeout(STT_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.warn(`[aglabs stt] transcription failed: HTTP ${res.status}`);
      return null;
    }
    const data = (await res.json().catch(() => null)) as { text?: unknown } | null;
    const text = typeof data?.text === 'string' ? data.text.trim() : '';
    return text ? text.slice(0, MAX_TRANSCRIPT_CHARS) : null;
  } catch (err) {
    console.warn('[aglabs stt] transcription failed:', err instanceof Error ? err.name : 'error');
    return null;
  }
}

/**
 * Reads the mirrored audio straight from private storage with the service
 * client. Only objects in the calling company's own chat-media folder are
 * read (same ownership rule as /api/media); anything else returns null.
 */
export async function readOwnAudio(
  db: SupabaseClient,
  mediaUrl: string | null | undefined,
  accountId: string,
): Promise<{ audio: Uint8Array; mimeType: string | null } | null> {
  const ref = parseMediaUrl(mediaUrl);
  if (!ref || ref.bucket !== 'chat-media' || ref.owner.kind !== 'account') return null;
  if (ref.owner.id !== accountId.toLowerCase()) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), MEDIA_TIMEOUT_MS);
    });
    const result = await Promise.race([db.storage.from(ref.bucket).download(ref.path), timeout]);
    if (!result || result.error || !result.data) return null;
    const blob = result.data;
    if (blob.size === 0 || blob.size > STT_MAX_BYTES) return null;
    return { audio: new Uint8Array(await blob.arrayBuffer()), mimeType: blob.type || null };
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Transcribes an inbound audio message and saves the text on its row.
 * Returns the transcript, or null when there is none (not configured,
 * media not in the company's own storage, or the service failed).
 */
export async function transcribeInboundAudio(
  db: SupabaseClient,
  args: {
    accountId: string;
    conversationId: string;
    messageRowId: string;
    mediaUrl: string | null | undefined;
    mediaType: string | null | undefined;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const config = sttConfig();
  if (!config) return null;
  if (!aiAllowed(args.accountId)) return null
  const media = await readOwnAudio(db, args.mediaUrl, args.accountId);
  if (!media) return null;
  const mimeType =
    args.mediaType && args.mediaType !== 'application/octet-stream' ? args.mediaType : media.mimeType;
  const text = await transcribeAudio(media.audio, mimeType ?? null, config, fetchImpl);
  if (!text) return null;
  const { error } = await db
    .from('messages')
    .update({ transcript: text })
    .eq('id', args.messageRowId)
    .eq('conversation_id', args.conversationId);
  if (error) console.warn('[aglabs stt] could not save the transcript:', error.code);
  return text;
}

/** How a transcribed voice message reads to the AI. */
export function voiceMessageText(transcript: string): string {
  return `[Áudio transcrito] ${transcript}`;
}
