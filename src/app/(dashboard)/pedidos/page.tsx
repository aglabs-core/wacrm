import { notFound, redirect } from "next/navigation";
import { getOrdersAccess } from "@/aglabs/orders/access";
import { asQueueStage, ORDER_UUID, readOrderCursor } from "@/aglabs/orders/domain";
import { OrdersPanel } from "@/aglabs/orders/panel";
import { listOrderHandoffs, listOrders, type OrdersView } from "@/aglabs/orders/store";

export const dynamic = "force-dynamic";

export default async function OrdersPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const access = await getOrdersAccess();
  if (access.status === "signed-out") redirect("/login");
  if (access.status !== "allowed") notFound();
  const params = await searchParams;
  const conversationId = params.conversa;
  if (conversationId !== undefined && (typeof conversationId !== "string" || !ORDER_UUID.test(conversationId))) notFound();
  const view: OrdersView = conversationId ? { kind: "conversation", conversationId }
    : params.historico === "hoje" ? { kind: "history" }
      : { kind: "queue", stage: asQueueStage(typeof params.etapa === "string" ? params.etapa : undefined),
        search: typeof params.q === "string" && params.q.trim() ? params.q.trim().slice(0, 60) : undefined };
  const cursor = readOrderCursor(typeof params.cursor === "string" ? params.cursor : undefined);
  const [orders, handoffs] = await Promise.all([
    listOrders(access.account, view, cursor),
    view.kind === "queue" ? listOrderHandoffs(access.account) : null,
  ]);
  return <OrdersPanel hasCursor={!!cursor} view={view} orders={orders} handoffs={handoffs} />;
}
