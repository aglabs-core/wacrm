'use client';

// AG LABS: when a campaign on WhatsApp by QR Code goes out: now or at a
// chosen time, always inside the sending hours. Times are Brasília's.
import { useEffect, useState } from 'react';
import { CalendarClock, Send } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/hooks/use-auth';
import { createClient } from '@/lib/supabase/client';
import { cn } from '@/lib/utils';
import {
  FIRST_CONTACT_DAILY_LIMIT,
  PACING_COLUMNS,
  brasiliaInstant,
  etaText,
  nextAllowedAt,
  pacingFromConfig,
  scheduleProblem,
  whenText,
  type BroadcastPacing,
} from '@/lib/whatsapp/evolution/pacing';

/** null = now; otherwise what the person typed, "2026-12-31T09:00". */
export type SendAt = string | null;

export function useBroadcastPacing(enabled: boolean): BroadcastPacing {
  const { accountId } = useAuth();
  const [pacing, setPacing] = useState(() => pacingFromConfig(null));
  useEffect(() => {
    if (!enabled || !accountId) return;
    let cancelled = false;
    void createClient()
      .from('whatsapp_config')
      .select(PACING_COLUMNS)
      .eq('account_id', accountId)
      .maybeSingle()
      .then(({ data }) => {
        if (!cancelled && data) setPacing(pacingFromConfig(data as unknown as Record<string, unknown>));
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, accountId]);
  return pacing;
}

function tomorrowAt(hour: number): string {
  const d = new Date(Date.now() - 3 * 3_600_000 + 86_400_000);
  return `${d.toISOString().slice(0, 10)}T${String(hour).padStart(2, '0')}:00`;
}

export function SendTiming({
  count,
  pacing,
  value,
  onChange,
  disabled,
}: {
  count: number;
  pacing: BroadcastPacing;
  value: SendAt;
  onChange: (value: SendAt) => void;
  disabled?: boolean;
}) {
  const [now] = useState(() => Date.now());
  const later = value !== null;
  const at = later ? brasiliaInstant(value) : now;
  const problem = later ? scheduleProblem(at, now, pacing) : null;
  const opensAt = nextAllowedAt(now, pacing);
  const option = (active: boolean) =>
    cn(
      'flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium transition-colors',
      active ? 'border-primary bg-primary/5 text-foreground' : 'border-border text-muted-foreground hover:bg-muted/50'
    );

  return (
    <fieldset disabled={disabled} className="border-border bg-card/50 space-y-3 rounded-xl border p-4">
      <legend className="sr-only">Quando enviar</legend>
      <p aria-hidden className="text-foreground text-sm font-medium">Quando enviar</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" aria-pressed={!later} onClick={() => onChange(null)} className={option(!later)}>
          <Send className="size-4" /> Agora
        </button>
        <button
          type="button"
          aria-pressed={later}
          onClick={() => onChange(value ?? tomorrowAt(Math.min(Math.max(9, pacing.startHour), pacing.endHour - 1)))}
          className={option(later)}
        >
          <CalendarClock className="size-4" /> Agendar
        </button>
        {later && (
          <Input
            type="datetime-local"
            aria-label="Data e hora do envio"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            className="border-border bg-muted w-auto"
          />
        )}
      </div>
      <p className={cn('text-xs', problem ? 'text-destructive' : 'text-muted-foreground')}>
        {problem ??
          `${!later && opensAt > now ? `Agora está fora do horário de envio: começa em ${whenText(opensAt)}. ` : ''}As mensagens saem uma por vez, das ${pacing.startHour}h às ${pacing.endHour}h, para proteger o número. Tempo estimado: ${etaText(count, pacing)}.`}
      </p>
      <p className="text-muted-foreground text-xs">
        Quem já conversa com você recebe primeiro. Para quem nunca escreveu, saem no máximo {FIRST_CONTACT_DAILY_LIMIT} por dia, então pode levar mais tempo. Toda mensagem diz como parar de receber.
      </p>
      <p className="text-xs text-amber-700 dark:text-amber-400">
        O WhatsApp não permite envio em massa pelo QR Code e pode restringir o número mesmo devagar. Para listas grandes, use a API oficial.
      </p>
    </fieldset>
  );
}
