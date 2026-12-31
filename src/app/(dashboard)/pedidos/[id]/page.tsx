import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getOrdersAccess } from "@/aglabs/orders/access";
import { ORDER_UUID } from "@/aglabs/orders/domain";
import { OrderDetail } from "@/aglabs/orders/panel";
import { OrdersRefresh } from "@/aglabs/orders/refresh";
import { findOrder, orderExtras } from "@/aglabs/orders/store";

export const dynamic = "force-dynamic";

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const access = await getOrdersAccess();
  if (access.status === "signed-out") redirect("/login");
  if (access.status !== "allowed") notFound();
  const { id } = await params;
  if (!ORDER_UUID.test(id)) notFound();
  const result = await findOrder(access.account, "id", id);
  if (!result.ok) {
    const t = await getTranslations("Orders");
    return <div className="space-y-3"><p role="alert">{t("detailError")}</p><OrdersRefresh label={t("refresh")} /></div>;
  }
  if (!result.row) notFound();
  const extras = await orderExtras(access.account, result.row);
  return <OrderDetail order={result.row} extras={extras} />;
}
