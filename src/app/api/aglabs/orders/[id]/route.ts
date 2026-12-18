// AG LABS: change the stage and details of a native order (migrações 9038/9040).
// Imported orders (origin "external") stay read-only. `stageOnly` moves the
// stage and keeps every other field exactly as stored.
import { toErrorResponse } from "@/lib/auth/account";
import { supabaseAdmin } from "@/lib/flows/admin-client";
import { boundedJson, json, uuid } from "@/aglabs/agenda/http";
import { requireOrders } from "@/aglabs/orders/access";
import {
  fieldsFromStored, OrderInputError, parseCancelReason, parseFields, parseStatus, STORED_FIELD_COLUMNS,
  type StoredOrderFields, updateOrder,
} from "@/aglabs/orders/write";

export const dynamic = "force-dynamic";

const outcome = {
  not_found: [404, "Pedido não encontrado."],
  stale: [409, "Este pedido foi alterado por outra pessoa. Recarregue e tente de novo."],
  external: [409, "Este pedido vem de outro sistema e só pode ser alterado lá."],
} as const;

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const account = await requireOrders();
    if (!account) return json({ error: "Pedidos não habilitado." }, 404);
    const { id } = await params;
    if (!uuid.test(id)) return json({ error: "Pedido não encontrado." }, 404);
    let input: Record<string, unknown>;
    try {
      input = (await boundedJson(req, 32_768)) as Record<string, unknown>;
    } catch {
      return json({ error: "Dados inválidos." }, 400);
    }
    if (!input || typeof input !== "object") return json({ error: "Dados inválidos." }, 400);
    const revision = input.revision;
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1)
      return json({ error: "Recarregue o pedido e tente de novo." }, 409);

    const db = supabaseAdmin();
    const status = parseStatus(input.status);
    let fields;
    let cancelReason = parseCancelReason(input.cancelReason);
    if (input.stageOnly === true) {
      const { data, error } = await db.from("aglabs_order_snapshots").select(STORED_FIELD_COLUMNS)
        .eq("account_id", account.accountId).eq("id", id).maybeSingle();
      if (error) throw error;
      if (!data) return json({ error: outcome.not_found[1] }, 404);
      const stored = data as unknown as StoredOrderFields;
      fields = fieldsFromStored(stored);
      cancelReason ??= stored.cancel_reason;
    } else {
      fields = parseFields(input);
    }

    const result = await updateOrder(db, {
      accountId: account.accountId,
      orderId: id,
      expectedRevision: revision,
      status,
      fields,
      cancelReason,
      actorUserId: account.userId,
    });
    if (result !== "updated") {
      const [code, error] = outcome[result];
      return json({ error }, code);
    }
    return json({ ok: true });
  } catch (err) {
    if (err instanceof OrderInputError) return json({ error: err.message }, 400);
    return toErrorResponse(err);
  }
}
