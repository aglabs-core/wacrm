'use client';

// AG LABS: pace of broadcasts on WhatsApp connected by QR code. The queue
// worker (/api/aglabs/broadcast-queue) waits a random pause between two
// messages and stops at a daily cap; this card edits those values
// and the sending hours on whatsapp_config (migrations 9002 and 9048).
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Gauge, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { PACING_COLUMNS, PACING_LIMITS } from '@/lib/whatsapp/evolution/pacing';

const pt = {
  title: 'Ritmo de envio',
  description:
    'Uma mensagem por vez, com pausa aleatória, limite diário e só no horário escolhido (Brasília). Devagar protege o número.',
  minDelay: 'Pausa mín. (s)',
  maxDelay: 'Pausa máx. (s)',
  dailyLimit: 'Limite/dia',
  startHour: 'Das (hora)',
  endHour: 'Até (hora)',
  // AG LABS: with the daily cap, how long a full day's sends take is
  // the useful number ("257/hour" with a 200/day cap misleads).
  estimate: (perHour: number, daily: number, duration: string) =>
    daily <= perHour
      ? `Cerca de ${perHour} por hora: as ${daily} do dia saem em uns ${duration}.`
      : `Cerca de ${perHour} por hora: as ${daily} do dia levam uns ${duration}.`,
  save: 'Salvar',
  saved: 'Ritmo de envio salvo',
  invalid:
    'Use pausa mínima de pelo menos 30 s, máxima de até 600 s e ao menos 30 s maior que a mínima, limite de 1 a 100 por dia e um horário de início antes do fim.',
  failed: 'Não foi possível salvar. Tente de novo.',
};
const en: typeof pt = {
  title: 'Sending pace',
  description:
    'One message at a time, with a random pause, a daily cap and only in the chosen hours (Brasília time). Going slowly protects the number.',
  minDelay: 'Min pause (s)',
  maxDelay: 'Max pause (s)',
  dailyLimit: 'Daily limit',
  startHour: 'From (hour)',
  endHour: 'Until (hour)',
  estimate: (perHour: number, daily: number, duration: string) =>
    `About ${perHour} per hour: the day's ${daily} take about ${duration}.`,
  save: 'Save',
  saved: 'Sending pace saved',
  invalid:
    'Use a minimum pause of at least 30 s, a maximum up to 600 s and at least 30 s above the minimum, a limit of 1 to 100 per day and a start hour before the end.',
  failed: "Couldn't save. Try again.",
};
const copy = process.env.NEXT_PUBLIC_APP_LOCALE === 'pt' ? pt : en;

type Pacing = { min: number; max: number; daily: number; start: number; end: number };

export function isValidPacing(p: Pacing): boolean {
  return (
    Number.isInteger(p.min) &&
    Number.isInteger(p.max) &&
    Number.isInteger(p.daily) &&
    p.min >= PACING_LIMITS.minDelayS &&
    p.max >= p.min + PACING_LIMITS.minSpreadS &&
    p.max <= PACING_LIMITS.maxDelayS &&
    p.daily >= 1 &&
    p.daily <= PACING_LIMITS.dailyLimit &&
    Number.isInteger(p.start) &&
    Number.isInteger(p.end) &&
    p.start >= 0 &&
    p.start < p.end &&
    p.end <= 24
  );
}

export function BroadcastPacing() {
  const { accountId } = useAuth();
  const [form, setForm] = useState<Record<keyof Pacing, string> | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    void createClient()
      .from('whatsapp_config')
      .select(PACING_COLUMNS)
      .eq('account_id', accountId)
      .maybeSingle()
      .then(({ data }) => {
        if (cancelled || !data) return;
        const row = data as unknown as Record<string, number>;
        setForm({
          min: String(row.aglabs_broadcast_min_delay_s ?? 45),
          max: String(row.aglabs_broadcast_max_delay_s ?? 150),
          daily: String(row.aglabs_broadcast_daily_limit ?? 40),
          start: String(row.aglabs_broadcast_start_hour ?? 8),
          end: String(row.aglabs_broadcast_end_hour ?? 20),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  if (!form) return null;

  const values: Pacing = {
    min: Number(form.min),
    max: Number(form.max),
    daily: Number(form.daily),
    start: form.start === '' ? NaN : Number(form.start),
    end: Number(form.end),
  };
  const valid = isValidPacing(values);
  const perHour = valid ? Math.round(3600 / ((values.min + values.max) / 2)) : null;
  const dayMinutes = valid ? Math.round((values.daily * (values.min + values.max)) / 2 / 60) : 0;
  const duration =
    dayMinutes < 60
      ? `${Math.max(dayMinutes, 1)} min`
      : `${Math.floor(dayMinutes / 60)} h${dayMinutes % 60 ? ` ${dayMinutes % 60} min` : ''}`;

  async function save() {
    if (!accountId) return;
    if (!valid) {
      toast.error(copy.invalid);
      return;
    }
    setSaving(true);
    const { error } = await createClient()
      .from('whatsapp_config')
      .update({
        aglabs_broadcast_min_delay_s: values.min,
        aglabs_broadcast_max_delay_s: values.max,
        aglabs_broadcast_daily_limit: values.daily,
        aglabs_broadcast_start_hour: values.start,
        aglabs_broadcast_end_hour: values.end,
      } as never)
      .eq('account_id', accountId);
    setSaving(false);
    if (error) toast.error(copy.failed);
    else toast.success(copy.saved);
  }

  const field = (key: keyof Pacing, label: string, max: number) => (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={`pacing-${key}`} className="whitespace-nowrap text-xs">
        {label}
      </Label>
      <Input
        id={`pacing-${key}`}
        type="number"
        inputMode="numeric"
        min={key === 'start' ? 0 : key === 'daily' || key === 'end' ? 1 : 30}
        max={max}
        value={form[key]}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
      />
    </div>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Gauge className="size-4" />
          {copy.title}
        </CardTitle>
        <CardDescription>{copy.description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid grid-cols-3 gap-2">
          {field('min', copy.minDelay, 600)}
          {field('max', copy.maxDelay, 600)}
          {field('daily', copy.dailyLimit, 100)}
          {field('start', copy.startHour, 23)}
          {field('end', copy.endHour, 24)}
        </div>
        <div className="flex items-center justify-between gap-3">
          <p className={valid ? 'text-muted-foreground text-xs' : 'text-destructive text-xs'}>
            {valid && perHour ? copy.estimate(perHour, values.daily, duration) : copy.invalid}
          </p>
          <Button onClick={save} disabled={saving || !valid} size="sm">
            {saving && <Loader2 className="size-4 animate-spin" />}
            {copy.save}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
