'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { createClient } from '@/lib/supabase/client';
import { GoogleSignIn } from '@/aglabs/components/google-sign-in';

type Plan = {
  accountId: string;
  name: string;
  email: string;
  company: string;
  owner: boolean;
  mode: string | null;
  active: boolean;
  status?: string;
  ready: boolean;
};
const api = '/api/aglabs/billing';
async function read(): Promise<Plan | null> {
  const res = await fetch(api, { cache: 'no-store' });
  if (res.status === 401) return null;
  if (!res.ok) throw Error();
  return res.json();
}
async function send(plan: Plan, action: string) {
  const res = await fetch(api, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action,
      accountId: plan.accountId,
      company: plan.company,
    }),
  });
  if (!res.ok) throw Error();
  return res.json();
}
export default function Checkout() {
  const [plan, set] = useState<Plan | null>();
  const [login, toggle] = useState(false);
  const [sent, confirm] = useState(false);
  const [busy, wait] = useState(false);
  const [error, fail] = useState('');
  const [returning, returned] = useState(false);
  useEffect(() => {
    let stopped = false,
      timer: ReturnType<typeof setTimeout> | undefined,
      tries = 0;
    const back = new URLSearchParams(location.search).get('retorno') === '1';
    async function load() {
      try {
        let data = await read();
        if (stopped) return;
        returned(back);
        if (back && !data) toggle(true);
        if (
          back &&
          data?.owner &&
          data.ready &&
          !data.mode &&
          data.status &&
          !data.active &&
          tries < 6
        ) {
          if (tries % 2 === 0) {
            await send(data, 'refresh').catch(() => null);
            data = await read();
          }
          if (stopped) return;
          tries++;
          if (data && !data.active) timer = setTimeout(load, 8000);
        }
        set(data);
      } catch {
        if (!stopped)
          fail(
            'Não conseguimos consultar seu plano. Atualize a página para tentar novamente.'
          );
      }
    }
    void load();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);
  async function identify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    const value = (k: string) => String(fields.get(k) || '').trim();
    const email = value('email'),
      password = String(fields.get('password') || '');
    if (!login && (!value('company') || !value('name')))
      return fail('Preencha seu nome e o da empresa.');
    wait(true);
    fail('');
    try {
      const auth = createClient().auth;
      const { data, error } = login
        ? await auth.signInWithPassword({ email, password })
        : await auth.signUp({
            email,
            password,
            options: {
              data: {
                full_name: value('name'),
                checkout_company: value('company'),
              },
              emailRedirectTo:
                location.origin + '/auth/callback?next=%2Fcheckout',
            },
          });
      if (error)
        return fail(
          login
            ? 'Confira o e-mail e a senha. Verifique também se o e-mail já foi confirmado.'
            : 'Não foi possível cadastrar. Se já tem conta, entre com seu e-mail. Confira a senha ou tente novamente mais tarde.'
        );
      if (data.session) location.reload();
      else confirm(true);
    } catch {
      fail('Falha na conexão. Tente novamente.');
    } finally {
      wait(false);
    }
  }
  async function pay() {
    if (!plan || busy) return;
    wait(true);
    fail('');
    try {
      const { checkout } = await send(plan, 'subscribe');
      if (checkout) {
        location.assign(checkout);
        return;
      }
      set(await read());
    } catch {
      fail(
        'Não foi possível abrir o Mercado Pago. Atualize a página para conferir a situação antes de tentar novamente.'
      );
    } finally {
      wait(false);
    }
  }
  const notice = error && <p role="alert">{error}</p>;
  if (plan === undefined)
    return <>{notice || <p role="status">Conferindo sua conta…</p>}</>;
  if (!plan) {
    if (sent)
      return (
        <>
          <h2>Confira seu e-mail</h2>
          <p>
            Abra o link de confirmação neste navegador para voltar ao checkout.
            Nenhum pagamento foi feito. Se já tiver cadastro, entre com sua
            senha.
          </p>
          <button
            className="order-action"
            onClick={() => {
              confirm(false);
              toggle(true);
            }}
          >
            Entrar com minha conta
          </button>
        </>
      );
    return (
      <>
        <h2>{login ? 'Entrar para continuar' : 'Dados da empresa'}</h2>
        <p>
          {returning
            ? 'Use a mesma conta da compra.'
            : login
              ? 'Primeira vez no Tom CRM?'
              : 'Já usa o Tom CRM?'}{' '}
          <button
            className="order-link"
            onClick={() => {
              toggle(!login);
              fail('');
            }}
            disabled={busy}
          >
            {login ? 'Criar conta' : 'Entrar'}
          </button>
        </p>
        <form onSubmit={identify}>
          {!login && (
            <>
              <label>
                Seu nome
                <input
                  required
                  name="name"
                  autoComplete="name"
                  maxLength={80}
                />
              </label>
              <label>
                Empresa
                <input
                  required
                  name="company"
                  autoComplete="organization"
                  maxLength={80}
                />
              </label>
            </>
          )}
          <label>
            E-mail
            <input
              required
              name="email"
              type="email"
              autoComplete="email"
              maxLength={254}
            />
          </label>
          <label>
            {login ? 'Senha' : 'Crie uma senha'}
            <input
              required
              name="password"
              type="password"
              autoComplete={login ? 'current-password' : 'new-password'}
              minLength={login ? 1 : 8}
              placeholder={login ? '' : 'Pelo menos 8 caracteres'}
            />
          </label>
          {login ? (
            <a href="/forgot-password">Esqueci a senha</a>
          ) : (
            <p>
              Confirme seu e-mail para continuar ao pagamento. A cobrança só
              começa após sua autorização no Mercado Pago.
            </p>
          )}
          {notice}
          <button className="order-action" disabled={busy}>
            {busy
              ? 'Aguarde…'
              : login
                ? 'Entrar e continuar'
                : 'Criar conta e continuar'}{' '}
            →
          </button>
        </form>
        <GoogleSignIn next={returning ? '/checkout?retorno=1' : '/checkout'} />
      </>
    );
  }
  if (!plan.ready)
    return (
      <>
        <h2>Checkout indisponível</h2>
        <p>Tente novamente em alguns minutos.</p>
      </>
    );
  const blocked =
    plan.mode ||
    plan.active ||
    !plan.owner ||
    ['authorized', 'paused'].includes(plan.status || '');
  return (
    <>
      <h2>
        {plan.mode
          ? 'Acesso existente'
          : plan.active
            ? 'CRM + Tom ativo'
            : !plan.owner
              ? 'Acesso da equipe'
              : plan.status === 'paused'
                ? 'Assinatura pausada'
                : plan.status === 'authorized' || (returning && plan.status)
                  ? 'Confirmando pagamento'
                  : 'Confirme a assinatura'}
      </h2>
      <div className="order-account">
        <strong>{plan.company || plan.name}</strong>
        <p>{plan.email}</p>
      </div>
      {plan.mode ? (
        <p>Esta empresa já tem acesso ao Tom CRM. Não é preciso assinar.</p>
      ) : plan.active ? (
        <p>Pagamento confirmado. Você já pode configurar a IA no CRM.</p>
      ) : !plan.owner ? (
        <p>Somente o proprietário pode assinar pela empresa.</p>
      ) : plan.status === 'paused' ? (
        <p>Consulte sua assinatura antes de retomar.</p>
      ) : (
        <>
          {plan.status && (
            <p role="status">
              O pagamento ainda não foi confirmado. Se já pagou, aguarde a
              atualização ou consulte o plano no CRM.
            </p>
          )}
          {!blocked && (
            <>
              <p>
                O Mercado Pago cobra R$ 149 por mês até o cancelamento. Cancele
                em Configurações → Plano da empresa. O acesso continua até o fim
                do período pago.
              </p>
              {plan.company && (
                <p>
                  Ao continuar, o nome da empresa no CRM será atualizado para{' '}
                  {plan.company}.
                </p>
              )}
              <button className="order-action" disabled={busy} onClick={pay}>
                {busy
                  ? 'Abrindo…'
                  : plan.status
                    ? 'Retomar no Mercado Pago'
                    : 'Continuar no Mercado Pago'}{' '}
                →
              </button>
            </>
          )}
        </>
      )}
      {notice}
      {blocked && (
        <a
          className="order-action"
          href={plan.mode || plan.active ? '/dashboard' : '/plano'}
        >
          {plan.mode || plan.active ? 'Abrir CRM' : 'Consultar plano'}
        </a>
      )}
      {plan.status && <a href="/plano">Gerenciar assinatura</a>}
    </>
  );
}
