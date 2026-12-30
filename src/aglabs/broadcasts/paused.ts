// AG LABS: a queued campaign that someone paused. The status column has no
// such value: it stays "sending", out of the queue, with its last send time.
/** What the person needs to know before pressing Retomar. */
export function pauseText(reason?: string | null): string {
  if (reason === 'disconnected')
    return 'O WhatsApp desconectou, então a campanha parou para proteger o número. Se o WhatsApp avisou de restrição, espere ela acabar antes de retomar.';
  if (reason === 'failures')
    return 'Várias mensagens falharam, então a campanha parou para proteger o número. Confira os erros antes de retomar.';
  return 'Use Retomar para continuar de onde parou. Ninguém recebe duas vezes.';
}

export function isPausedBroadcast(b: { status: string; aglabs_queued?: boolean; aglabs_next_send_at?: string | null }): boolean {
  return b.status === 'sending' && b.aglabs_queued === false && !!b.aglabs_next_send_at;
}
