// AG LABS: MCP server (streamable HTTP, stateless JSON) for the agents AG
// LABS manages for a company. Authenticated by an API key of that company
// carrying the 'aglabs:attendant' scope — a scope the settings screen cannot
// grant, so only AG LABS issues these keys. It serves the enabled modules
// (Agenda, Pedidos; docs/aglabs/MODULOS.md).
// A key with the 'aglabs:team' scope instead belongs to the company's own
// assistant (talks to the team, not to customers) and gets the team tools.
import { after } from 'next/server';
import { NextResponse } from 'next/server';
import { requireApiKey } from '@/lib/auth/api-context';
import { forbidden, toApiErrorResponse } from '@/lib/api/v1/respond';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { boundedJson } from '@/aglabs/agenda/http';
import { runGoogleSync } from '@/aglabs/agenda/google/sync';
import { loadAttendant } from '@/aglabs/attendant/config';
import {
  ToolError,
  arrive,
  book,
  cancel,
  confirm,
  findBooking,
  listFreeSlots,
  myBookings,
  reschedule,
} from '@/aglabs/attendant/agenda-tools';
import { ATTENDANT_SCOPE, MODULE_TOOLS } from '@/aglabs/attendant/mcp-tools';
import { customerOrders, registerOrder, requestChange } from '@/aglabs/attendant/orders-tools';
import {
  TEAM_AGENDA_TOOLS,
  TEAM_SCOPE,
  TEAM_TOOLS,
} from '@/aglabs/team/mcp-tools';
import {
  teamAgenda,
  teamConversation,
  teamFindCustomers,
  teamFreeSlots,
  teamSendThroughAttendant,
} from '@/aglabs/team/tools';

export const dynamic = 'force-dynamic';

/** Tools that change the Agenda. Each one by name: an unknown tool changes nothing. */
const CHANGES: Record<string, typeof book> = {
  agenda_marcar: book,
  agenda_remarcar: reschedule,
  agenda_confirmar: confirm,
  agenda_chegou: arrive,
  agenda_desmarcar: cancel,
};

const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];

type RpcRequest = {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
};

function rpcResult(id: unknown, result: unknown) {
  return { jsonrpc: '2.0', id, result };
}
function rpcError(id: unknown, code: number, message: string) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}
function reply(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export async function POST(request: Request) {
  try {
    const key = await requireApiKey(request);
    const team = key.scopes.includes(TEAM_SCOPE);
    // One role per key: a key with both scopes is refused, never widened.
    if (team === key.scopes.includes(ATTENDANT_SCOPE))
      throw forbidden('This API key is not an AG LABS agent key');
    const db = supabaseAdmin();
    const attendant = await loadAttendant(db, key.accountId);
    if (!attendant || !attendant.enabled)
      throw forbidden('No AG LABS agent is enabled for this account');
    // Modules already account for the server switch (accountModules).
    const agenda = attendant.modules.includes('agenda');
    const tools: readonly { name: string }[] = team
      ? agenda
        ? TEAM_TOOLS
        : TEAM_TOOLS.filter(
            (t) => !TEAM_AGENDA_TOOLS.some((a) => a.name === t.name)
          )
      : attendant.modules.flatMap(
          (module): ReadonlyArray<{ name: string }> =>
            module in MODULE_TOOLS
              ? MODULE_TOOLS[module as keyof typeof MODULE_TOOLS]
              : []
        );

    let payload: unknown;
    try {
      payload = await boundedJson(request, 32_768);
    } catch {
      return reply(rpcError(null, -32700, 'Parse error'), 400);
    }
    const batch = Array.isArray(payload);
    const calls = (batch ? payload : [payload]) as RpcRequest[];
    if (!calls.length || calls.length > 10)
      return reply(rpcError(null, -32600, 'Invalid Request'), 400);

    const handle = async (call: RpcRequest) => {
      if (
        !call ||
        typeof call !== 'object' ||
        call.jsonrpc !== '2.0' ||
        typeof call.method !== 'string'
      )
        return rpcError(call?.id, -32600, 'Invalid Request');
      const isNotification = call.id === undefined || call.id === null;
      const params = (
        call.params && typeof call.params === 'object' ? call.params : {}
      ) as Record<string, unknown>;
      switch (call.method) {
        case 'initialize': {
          const asked =
            typeof params.protocolVersion === 'string'
              ? params.protocolVersion
              : '';
          return rpcResult(call.id, {
            protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'tom-crm', version: '1.0.0' },
            instructions: team
              ? 'Ferramentas do Tom CRM para a assistente da equipe desta empresa.'
              : 'Ferramentas do Tom CRM para o atendente desta empresa.',
          });
        }
        case 'ping':
          return isNotification ? null : rpcResult(call.id, {});
        case 'tools/list':
          return rpcResult(call.id, { tools });
        case 'tools/call': {
          const name = typeof params.name === 'string' ? params.name : '';
          const args = (
            params.arguments && typeof params.arguments === 'object'
              ? params.arguments
              : {}
          ) as Record<string, unknown>;
          if (!tools.some((t) => t.name === name))
            return rpcError(call.id, -32602, `Unknown tool: ${name}`);
          const orders = name.startsWith('pedidos_');
          const ctx = { db, attendant, now: Date.now() };
          try {
            let text: string;
            let changed: string | null = null;
            if (team) {
              if (name === 'equipe_agenda') text = await teamAgenda(ctx, args);
              else if (name === 'equipe_horarios_livres')
                text = await teamFreeSlots(ctx, args);
              else if (name === 'equipe_pacientes')
                text = await teamFindCustomers(ctx, args);
              else if (name === 'equipe_conversa')
                text = await teamConversation(ctx, args);
              else if (name === 'equipe_enviar_pelo_atendimento')
                text = await teamSendThroughAttendant(ctx, args);
              else return rpcError(call.id, -32602, `Unknown tool: ${name}`);
            } else if (name === 'pedidos_registrar')
              text = await registerOrder(ctx, args);
            else if (name === 'pedidos_do_cliente')
              text = await customerOrders(ctx, args);
            else if (name === 'pedidos_solicitar_alteracao')
              text = await requestChange(ctx, args);
            else if (name === 'agenda_horarios_livres')
              text = await listFreeSlots(ctx, args);
            else if (name === 'agenda_meus_agendamentos')
              text = await myBookings(ctx, args);
            else if (name === 'agenda_localizar')
              text = await findBooking(ctx, args);
            else {
              const change = CHANGES[name];
              if (!change)
                return rpcError(call.id, -32602, `Unknown tool: ${name}`);
              const out = await change(ctx, args);
              text = out.text;
              changed = out.professionalId;
            }
            if (changed) {
              const professionalId = changed;
              after(() =>
                runGoogleSync(supabaseAdmin(), {
                  accountId: attendant.accountId,
                  professionalId,
                }).catch(() => undefined)
              );
            }
            return rpcResult(call.id, { content: [{ type: 'text', text }] });
          } catch (err) {
            if (err instanceof ToolError)
              return rpcResult(call.id, {
                content: [{ type: 'text', text: err.message }],
                isError: true,
              });
            console.error('[aglabs mcp] tool failed:', name, err);
            return rpcResult(call.id, {
              content: [
                {
                  type: 'text',
                  text: `Erro interno ${orders ? 'em Pedidos' : 'na Agenda'}. Passe a conversa para a equipe.`,
                },
              ],
              isError: true,
            });
          }
        }
        default:
          if (call.method.startsWith('notifications/')) return null;
          return isNotification
            ? null
            : rpcError(call.id, -32601, 'Method not found');
      }
    };

    const results = (await Promise.all(calls.map(handle))).filter(
      (r) => r !== null
    );
    if (!results.length) return new NextResponse(null, { status: 202 });
    return reply(batch ? results : results[0]);
  } catch (err) {
    return toApiErrorResponse(err);
  }
}

export function GET() {
  // No server-initiated stream: this server is stateless.
  return new NextResponse(null, { status: 405, headers: { Allow: 'POST' } });
}

export function DELETE() {
  return new NextResponse(null, { status: 405, headers: { Allow: 'POST' } });
}
