#!/usr/bin/env node
// AG LABS: issue the CRM tools key for a company's team assistant (the
// assistant that talks to the company's own people, e.g. Bia assistente for
// the nutri Gabi). Scope aglabs:team on /api/aglabs/mcp: reads the Agenda
// and the conversations, and sends one message to one customer through the
// managed attendant. Never give this key to the customer-facing agent.
//
// Runs where the CRM runs:
//   docker exec -i <app> node - < scripts/aglabs/team-assistant-key.mjs --account <uuid> --name "Bia assistente"
//   docker exec -i <app> node - < scripts/aglabs/team-assistant-key.mjs --account <uuid> --revoke
//
// Issuing revokes the previous team key of the company and prints the new
// one once (TOMCRM_TEAM_KEY=...), for the assistant's .env.
import crypto from 'node:crypto';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const SB = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SK = process.env.SUPABASE_SERVICE_ROLE_KEY;
const account = opt('account');
if (!SB || !SK) throw new Error('Run inside the CRM (Supabase env missing).');
if (!/^[\da-f-]{36}$/i.test(account ?? '')) throw new Error('Use --account <uuid>.');

const headers = { apikey: SK, Authorization: `Bearer ${SK}`, 'Content-Type': 'application/json' };
async function rest(path, init = {}) {
  const res = await fetch(`${SB}/rest/v1/${path}`, { ...init, headers: { ...headers, ...(init.headers ?? {}) } });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${path}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

const [acc] = await rest(`accounts?id=eq.${account}&select=id,name`);
if (!acc) throw new Error('Empresa não encontrada.');
await rest(`api_keys?account_id=eq.${account}&scopes=cs.{aglabs:team}&revoked_at=is.null`, {
  method: 'PATCH',
  headers: { Prefer: 'return=minimal' },
  body: JSON.stringify({ revoked_at: new Date().toISOString() }),
});
if (args.includes('--revoke')) {
  console.log(`Chave da assistente da equipe revogada em "${acc.name}".`);
  process.exit(0);
}
const name = opt('name', 'Assistente da equipe');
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
    scopes: ['aglabs:team'],
  }),
});
console.log(`Chave da assistente da equipe emitida para "${acc.name}".`);
console.log(`TOMCRM_TEAM_KEY=${plaintext}`);
