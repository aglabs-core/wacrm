// AG LABS: the team decides a change the customer asked for (migração 9040).
// Approve applies the proposed data to the order. Not approve hands the
// conversation to the person who decided: the AI pauses there (the usual
// Transferências rules bring it back later) and they talk to the customer.
import { toErrorResponse } from "@/lib/auth/account";
import { supabaseAdmin } from "@/lib/flows/admin-client";
import { boundedJson, json, uuid } from "@/aglabs/agenda/http";
import { requireOrders } from "@/aglabs/orders/access";
import { decideOrderChange } from "@/aglabs/orders/write";

export const dynamic = "force-dynamic";

const outcome = {
  not_found: [404, "Alteração não encontrada."],
  decided: [409, "Esta alteração já foi decidida. Recarregue o pedido."],
  closed: [409, "O pedido já foi encerrado. Fale com o cliente pela conversa."],
} as const;

export async function POST(req: Request, { params }: { params: Promise<{ id: string; changeId: string }> }) {
  try {
    const account = await requireOrders();
    if (!account) return json({ error: "Pedidos não habilitado." }, 404);
    const { id, changeId } = await params;
    if (!uuid.test(id) || !uuid.test(changeId)) return json({ error: outcome.not_found[1] }, 404);
    let input: Record<string, unknown>;
    try {
      input = (await boundedJson(req, 1024)) as Record<string, unknown>;
    } catch {
      return json({ error: "Dados inválidos." }, 400);
    }
    if (!input || typeof input.approve !== "boolean") return json({ error: "Dados inválidos." }, 400);

    const db = supabaseAdmin();
    const { data: order, error } = await db.from("aglabs_order_changes")
      .select("order:aglabs_order_snapshots!aglabs_order_changes_order_fk(reference,conversation_id)")
      .eq("account_id", account.accountId).eq("order_id", id).eq("id", changeId).maybeSingle();
    if (error) throw error;
    if (!order) return json({ error: outcome.not_found[1] }, 404);
    const target = order.order as unknown as { reference: string; conversation_id: string | null } | null;

    const result = await decideOrderChange(db, {
      accountId: account.accountId, changeId, approve: input.approve, actorUserId: account.userId,
    });
    if (result !== "approved" && result !== "declined") {
      const [code, message] = outcome[result];
      return json({ error: message }, code);
    }

    let conversationId: string | null = null;
    if (result === "declined" && target?.conversation_id) {
      const { error: pauseError } = await db.from("conversations")
        .update({
          ai_autoreply_disabled: true,
          assigned_agent_id: account.userId,
          ai_handoff_summary: `Alteração do pedido ${target.reference} não aprovada: a equipe fala com o cliente.`,
        })
        .eq("account_id", account.accountId).eq("id", target.conversation_id);
      // The decision is saved; a failed pause only means the AI keeps answering.
      if (pauseError) console.error("[orders] pause after declined change failed:", pauseError.code);
      else conversationId = target.conversation_id;
    }
    return json({ ok: true, result, conversationId });
  } catch (err) {
    return toErrorResponse(err);
  }
}
