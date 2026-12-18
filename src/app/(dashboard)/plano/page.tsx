'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
type State = {
  enabled: boolean;
  accountId: string;
  active: boolean;
  ready: boolean;
  owner: boolean;
  mode: 'INTERNAL' | 'CUSTOM' | 'RAG' | 'LEGACY' | null;
  status?: string;
  until: number;
};
const endpoint = '/api/aglabs/billing';
async function read(): Promise<State> {
  const res = await fetch(endpoint, { cache: 'no-store' });
  if (!res.ok) throw new Error();
  return res.json();
}
async function post(action: string, accountId: string) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, accountId }),
  });
  if (!res.ok) throw new Error();
  return res.json();
}
export default function Plan() {
  const router = useRouter();
  const [state, set] = useState<State>();
  const [busy, wait] = useState(false);
  const [error, fail] = useState(false);
  useEffect(() => {
    read()
      .then(async (data) => {
        if (
          !data.mode &&
          data.ready &&
          data.owner &&
          data.status &&
          location.search.includes('retorno=1')
        ) {
          await post('refresh', data.accountId);
          return read();
        }
        return data;
      })
      .then(set)
      .catch(() => fail(true));
  }, []);
  async function run(action: string) {
    if (
      busy ||
      (action === 'cancel' &&
        !confirm(
          'Cancelar a assinatura? Você mantém a IA até o fim do período pago. O CRM gratuito continua disponível.'
        ))
    )
      return;
    wait(true);
    fail(false);
    try {
      if (!state) return;
      const { checkout } = await post(action, state.accountId);
      if (checkout) {
        location.assign(checkout);
        return;
      }
      set(await read());
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  const active = state?.active;
  const style =
    'rounded-xl border px-5 py-3 text-sm font-medium disabled:opacity-50';
  return (
    <main className="mx-auto max-w-2xl space-y-5 py-8">
      <a href="/settings" className="text-muted-foreground text-sm">
        ← Configurações
      </a>
      <h1 className="text-3xl font-semibold">Plano da empresa</h1>
      {error && (
        <p role="alert">
          Não foi possível confirmar a situação do plano. Atualize antes de
          tentar de novo.
        </p>
      )}
      {!state && !error && <p>Consultando assinatura…</p>}
      {state && (
        <div className="space-y-5 rounded-2xl border p-6">
          <h2 className="text-xl font-semibold">
            {state.mode
              ? {
                  INTERNAL: 'Conta interna',
                  CUSTOM: 'Gerenciado pela AG LABS',
                  RAG: 'Gerenciado pela AG LABS',
                  LEGACY: 'Acesso preservado',
                }[state.mode]
              : active
                ? 'CRM + Tom'
                : 'CRM gratuito'}
          </h2>
          {!state.enabled ? (
            <p>Gestão de planos indisponível.</p>
          ) : state.mode ? (
            <p>
              {state.mode === 'CUSTOM' || state.mode === 'RAG'
                ? 'A AG LABS gerencia a implantação, o suporte e a mensalidade conforme o contrato da sua empresa.'
                : 'Seu acesso foi preservado.'}{' '}
              A assinatura pública não se aplica a esta empresa.
            </p>
          ) : (
            <>
              <p>
                Um número de WhatsApp, até três pessoas, conversas, contatos,
                funil e automações.
              </p>
              <p>
                <strong>CRM + Tom · R$ 149 por empresa/mês</strong>
              </p>
              <p>
                Inclui assistente e atendimento com IA. A empresa conecta sua
                IA. Consumo do provedor, tarifas da Meta e implantação
                personalizada são separados.
              </p>
              <p>
                O Mercado Pago cobra mensalmente até o cancelamento. Cancele
                aqui para interromper a renovação e manter o acesso até o fim do
                período pago.
              </p>
              {active && (
                <p>
                  IA disponível até{' '}
                  {new Date(state.until).toLocaleDateString('pt-BR')} ·{' '}
                  {state.status === 'authorized'
                    ? 'Renovação ativa'
                    : 'Sem renovação automática'}
                </p>
              )}
              {!active && state.status && (
                <p role="status">
                  {state.status === 'paused'
                    ? 'Assinatura pausada.'
                    : 'Aguardando confirmação do pagamento.'}
                </p>
              )}
              {!state.ready ? (
                <p>Assinaturas em breve.</p>
              ) : !state.owner ? (
                <p>O proprietário da empresa gerencia o pagamento.</p>
              ) : (
                <div className="flex flex-wrap gap-3">
                  {!active &&
                    (!state.status ||
                      ['starting', 'pending'].includes(state.status)) && (
                      <button
                        disabled={busy}
                        className={
                          style + ' bg-primary text-primary-foreground'
                        }
                        onClick={() => router.push('/checkout')}
                      >
                        {state.status
                          ? 'Continuar assinatura'
                          : 'Assinar por R$ 149/mês'}
                      </button>
                    )}
                  {state.status && (
                    <button
                      disabled={busy}
                      className={style}
                      onClick={() => run('refresh')}
                    >
                      Atualizar pagamento
                    </button>
                  )}
                  {state.status && state.status !== 'starting' && (
                    <button
                      disabled={busy}
                      className={style}
                      onClick={() => run('cancel')}
                    >
                      Cancelar assinatura
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </main>
  );
}
