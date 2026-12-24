#!/usr/bin/env node
// AG LABS: connect (or update) a company's managed agent — Bia, Jasmim…
//
// Runs where the CRM runs (needs NEXT_PUBLIC_SUPABASE_URL,
// SUPABASE_SERVICE_ROLE_KEY and ENCRYPTION_KEY), for example:
//   docker exec -i -e AGENT_KEY <app> node - < scripts/aglabs/attendant-connect.mjs \
//     --account <uuid> --name Bia --url https://bia.example/atendimento/v1 --model atendimento \
//     --notice-hours 24 [--paused] [--new-tools-key]
//
// Back to the native agent (the company keeps its modules, conversations and
// Transferências; the agent's tools key is revoked):
//   docker exec -i <app> node - < scripts/aglabs/attendant-connect.mjs --account <uuid> --disconnect
//
// The agent's tools follow the company's modules (scripts/aglabs/modules.mjs,
// docs/aglabs/MODULOS.md); --modules here is a shortcut that grants them.
//
// AGENT_KEY is the agent endpoint's key (stored encrypted). With
// --new-tools-key it also issues the key the agent uses for the CRM tools
// (/api/aglabs/mcp, scope aglabs:attendant), revoking the previous one, and
// prints it once. Nothing else is printed in clear.
import crypto from 'node:crypto';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const flag = (name) => args.includes(`--${name}`);

const SB = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SK = process.env.SUPABASE_SERVICE_ROLE_KEY;
const EK = process.env.ENCRYPTION_KEY;
const account = opt('account');
const name = opt('name');
const url = opt('url');
const model = opt('model');
const agentKey = (process.env.AGENT_KEY ?? '').trim();
if (!SB || !SK || !EK) throw new Error('Run inside the CRM (Supabase and encryption env missing).');
if (!/^[\da-f-]{36}$/i.test(account ?? '')) throw new Error('Use --account <uuid>.');

const headers = { apikey: SK, Authorization: `Bearer ${SK}`, 'Content-Type': 'application/json' };
async function rest(path, init = {}) {
  const res = await fetch(`${SB}/rest/v1/${path}`, { ...init, headers: { ...headers, ...(init.headers ?? {}) } });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${path}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}
const revokeToolsKeys = () =>
  rest(`api_keys?account_id=eq.${account}&scopes=cs.{aglabs:attendant}&revoked_at=is.null`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ revoked_at: new Date().toISOString() }),
  });

if (flag('disconnect')) {
  const [acc] = await rest(`accounts?id=eq.${account}&select=id,name`);
  if (!acc) throw new Error('Empresa não encontrada.');
  await rest(`aglabs_attendants?account_id=eq.${account}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
  await revokeToolsKeys();
  // The team assistant's key sends through the attendant: it goes too.
  await rest(`api_keys?account_id=eq.${account}&scopes=cs.{aglabs:team}&revoked_at=is.null`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ revoked_at: new Date().toISOString() }),
  });
  // The native agent answers again under the default name (renamed in Personalizar).
  await rest(`aglabs_assistant?account_id=eq.${account}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ agent_name: 'Atendimento' }),
  });
  console.log(`Empresa "${acc.name}" voltou ao atendimento nativo (ligue-o em Atendimento quando a IA estiver configurada).`);
  process.exit(0);
}

if (!name || !/^https:\/\//.test(url ?? '') || !model)
  throw new Error('Use --account <uuid> --name <nome> --url https://… --model <modelo>.');
function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', Buffer.from(EK, 'hex'), iv);
  const ct = c.update(text, 'utf8', 'hex') + c.final('hex');
  return `${iv.toString('hex')}:${ct}:${c.getAuthTag().toString('hex')}`;
}

const [acc] = await rest(`accounts?id=eq.${account}&select=id,name`);
if (!acc) throw new Error('Empresa não encontrada.');
const [current] = await rest(`aglabs_attendants?account_id=eq.${account}&select=api_key`);
if (!current && !agentKey) throw new Error('Primeira conexão: informe AGENT_KEY.');

const row = {
  account_id: account,
  name,
  base_url: url.replace(/\/+$/, ''),
  model,
  api_key: agentKey ? encrypt(agentKey) : current.api_key,
  enabled: true,
  paused: flag('paused'),
  agenda_notice_hours: Number(opt('notice-hours', '0')),
  agenda_horizon_days: Number(opt('horizon-days', '30')),
  max_replies_per_conversation: Number(opt('max-replies', '30')),
  updated_at: new Date().toISOString(),
};
await rest('aglabs_attendants?on_conflict=account_id', {
  method: 'POST',
  headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
  body: JSON.stringify(row),
});
const modules = (opt('modules', '') || '').split(',').map((m) => m.trim()).filter(Boolean);
for (const m of modules) if (!['agenda', 'orders'].includes(m)) throw new Error(`Módulo desconhecido: ${m}`);
if (modules.length)
  await rest('aglabs_account_modules?on_conflict=account_id,module_key', {
    method: 'POST',
    headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
    body: JSON.stringify(modules.map((module_key) => ({ account_id: account, module_key }))),
  });
// The avatar keeps its look; its name follows the agent's.
await rest(`aglabs_assistant?account_id=eq.${account}`, {
  method: 'PATCH',
  headers: { Prefer: 'return=minimal' },
  body: JSON.stringify({ agent_name: name }),
});
console.log(`Atendente ${name} conectado à empresa "${acc.name}" (${row.paused ? 'pausado' : 'respondendo'}).`);

if (flag('new-tools-key')) {
  await revokeToolsKeys();
  const body = crypto.randomBytes(32).toString('base64url');
  const plaintext = `wacrm_live_${body}`;
  await rest('api_keys', {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({
      account_id: account,
      name: `AG LABS — ${name}`,
      key_prefix: `wacrm_live_${body.slice(0, 8)}`,
      key_hash: crypto.createHash('sha256').update(plaintext).digest('hex'),
      scopes: ['aglabs:attendant'],
    }),
  });
  // Printed once, on its own line, for the agent's .env (TOMCRM_MCP_KEY).
  console.log(`TOMCRM_MCP_KEY=${plaintext}`);
}
