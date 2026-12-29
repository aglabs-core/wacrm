'use client';

// AG LABS: a campaign on WhatsApp by QR Code goes out one message at a
// time from the server queue. Waiting between messages is normal, not a
// campaign that "stopped halfway": this shows it going, and pauses it.
import { useEffect, useRef, useState } from 'react';
import { Loader2, PauseCircle } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { createClient } from '@/lib/supabase/client';
import { nextAllowedAt, whenText } from '@/lib/whatsapp/evolution/pacing';
import { useBroadcastPacing } from './send-timing';

const REFRESH_MS = 10_000;
/** The queue waits this long or more only when the daily limit is reached. */
const LIMIT_WAIT_MS = 21 * 60_000;

export function BroadcastQueueStatus({
  broadcast,
  pending,
  canPause,
  onChange,
}: {
  broadcast: { id: string; status: string; aglabs_next_send_at?: string | null };
  pending: number;
  canPause: boolean;
  onChange: () => void;
}) {
  const [pausing, setPausing] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  });
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
      onChangeRef.current();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, []);

  const next = broadcast.aglabs_next_send_at ? Date.parse(broadcast.aglabs_next_send_at) : 0;
  const pacing = useBroadcastPacing(true);
  const scheduled = broadcast.status === 'scheduled';
  const waiting = next - now > LIMIT_WAIT_MS;
  const closed = waiting && nextAllowedAt(now, pacing) !== now;
  const state = scheduled
    ? { title: `Agendada para ${whenText(next)}`, text: 'O envio começa sozinho. Pode fechar esta tela.' }
    : closed
      ? { title: 'Fora do horário de envio', text: `Continua sozinho em ${whenText(next)}.` }
      : waiting
        ? { title: 'Limite diário atingido', text: 'O envio continua sozinho quando o limite do dia liberar.' }
        : { title: 'Enviando aos poucos', text: 'Há pausas variadas entre as mensagens, e uma maior a cada 10, para proteger o número. Pode fechar esta tela.' };

  const pause = async () => {
    setPausing(true);
    const { error } = await createClient().from('broadcasts').update({ aglabs_queued: false, ...(scheduled && { status: 'sending' }) }).eq('id', broadcast.id);
    setPausing(false);
    if (error) return void toast.error('Não consegui pausar. Tente de novo.');
    toast.success(scheduled ? 'Agendamento cancelado. Nada foi enviado.' : 'Envio pausado. Use Retomar para continuar.');
    onChange();
  };

  return (
    <div className="border-border bg-card flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4">
      <div className="text-sm">
        <p className="text-foreground font-medium">{state.title}</p>
        <p className="text-muted-foreground mt-0.5">
          {scheduled
            ? `Vai para ${pending} ${pending === 1 ? 'pessoa' : 'pessoas'}. `
            : pending === 1
              ? 'Falta 1 pessoa. '
              : `Faltam ${pending} pessoas. `}
          {state.text}
        </p>
      </div>
      {canPause && (
        <Button variant="outline" size="sm" onClick={() => void pause()} disabled={pausing}>
          {pausing ? <Loader2 className="size-3.5 animate-spin" /> : <PauseCircle className="size-3.5" />} {scheduled ? 'Cancelar agendamento' : 'Pausar envio'}
        </Button>
      )}
    </div>
  );
}
