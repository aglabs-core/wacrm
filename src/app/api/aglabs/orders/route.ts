// AG LABS: create a native order from the Pedidos panel (migrações 9038/9040).
// Agent role and up, only with the module on and granted to the company.
import { toErrorResponse } from "@/lib/auth/account";
import { supabaseAdmin } from "@/lib/flows/admin-client";
import { boundedJson, json, uuid } from "@/aglabs/agenda/http";
import { requireOrders } from "@/aglabs/orders/access";
import { createOrder, OrderInputError, parseFields, parseStatus } from "@/aglabs/orders/write";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const account = await requireOrders();
    if (!account) return json({ error: "Pedidos não habilitado." }, 404);
    let input: Record<string, unknown>;
    try {
      input = (await boundedJson(req, 32_768)) as Record<string, unknown>;
    } catch {
      return json({ error: "Dados inválidos." }, 400);
    }
    if (!input || typeof input !== "object") return json({ error: "Dados inválidos." }, 400);

    const conversationId = input.conversationId ?? null;
    if (conversationId !== null && (typeof conversationId !== "string" || !uuid.test(conversationId)))
      return json({ error: "Conversa inválida." }, 400);

    const db = supabaseAdmin();
    let customerName = input.customerName;
    if (conversationId) {
      // The conversation must be of this company; its contact names the order by default.
      const { data, error } = await db
        .from("conversations")
        .select("id, contact:contacts!conversations_contact_id_fkey(name)")
        .eq("account_id", account.accountId)
        .eq("id", conversationId)
        .maybeSingle();
      if (error) throw error;
      if (!data) return json({ error: "Conversa não encontrada." }, 404);
      const contact = data.contact as unknown as { name: string | null } | null;
      if (!customerName) customerName = contact?.name || null;
    }

    const fields = parseFields({ ...input, customerName });
    const status = input.status === undefined ? undefined : parseStatus(input.status);
    const order = await createOrder(db, {
      accountId: account.accountId,
      conversationId: conversationId as string | null,
      fields,
      status,
      byAgent: false,
      actorUserId: account.userId,
    });
    return json(order, 201);
  } catch (err) {
    if (err instanceof OrderInputError) return json({ error: err.message }, 400);
    return toErrorResponse(err);
  }
}
