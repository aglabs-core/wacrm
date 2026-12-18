// AG LABS: the order sheet (folha do pedido), for any kind of business: the
// kitchen, the workshop or the delivery person gets what to make and where
// to take it, and the customer signs on delivery. A4 by default; "cupom"
// fits 80 mm receipt printers. Outside the dashboard shell on purpose, and
// always light, whatever the app theme.
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { getOrdersAccess } from "@/aglabs/orders/access";
import { orderAmount, orderDate, ORDER_UUID, STATUS_LABEL_KEY } from "@/aglabs/orders/domain";
import { findOrder, orderExtras } from "@/aglabs/orders/store";
import { PrintNowButton } from "@/aglabs/orders/change-review";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

function fmtDay(iso: string) {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}

export default async function OrderPrintPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const access = await getOrdersAccess();
  if (access.status === "signed-out") redirect("/login");
  if (access.status !== "allowed") notFound();
  const [{ id }, query] = await Promise.all([params, searchParams]);
  if (!ORDER_UUID.test(id)) notFound();
  const [t, locale, result] = await Promise.all([getTranslations("Orders"), getLocale(), findOrder(access.account, "id", id)]);
  if (!result.ok) return <p role="alert" className="p-6">{t("detailError")}</p>;
  const order = result.row;
  if (!order) notFound();
  const extras = await orderExtras(access.account, order);
  const receipt = query.formato === "cupom";
  const cur = order.currency ?? "BRL";
  const money = (c: number) => orderAmount(c, cur, locale);
  const items = order.items ?? [];
  const subtotal = items.length && items.every((i) => i.unit_cents !== null)
    ? items.reduce((s, i) => s + i.quantity * (i.unit_cents as number), 0) : null;
  const payment = [order.payment_method ? t(`pay_${order.payment_method}`) : null,
    order.payment_status === "paid" ? t("paid") : order.payment_status === "pending" ? t("toReceive") : null]
    .filter(Boolean).join(" · ");
  const when = order.scheduled_date
    ? `${fmtDay(order.scheduled_date)}${order.scheduled_slot ? ` · ${order.scheduled_slot}` : ""}`
    : order.scheduled_slot;
  const label = "text-[0.8em] font-semibold uppercase tracking-wide text-neutral-500";

  return <div className="min-h-screen bg-neutral-100 py-6 text-neutral-900 print:bg-white print:py-0" style={{ colorScheme: "light" }}>
    <style>{`@page { size: ${receipt ? "80mm auto" : "A4"}; margin: ${receipt ? "3mm" : "12mm"}; }
      @media print { html, body { background: #fff !important; } }`}</style>
    <nav className="mx-auto mb-4 flex max-w-[210mm] flex-wrap items-center gap-2 px-4 print:hidden" aria-label={t("print")}>
      <PrintNowButton label={t("printNow")} />
      <Link href={`/imprimir/pedido/${order.id}`} className={cn("rounded-lg border px-3 py-2 text-sm", !receipt ? "border-neutral-900 bg-white font-semibold" : "border-neutral-300")}>A4</Link>
      <Link href={`/imprimir/pedido/${order.id}?formato=cupom`} className={cn("rounded-lg border px-3 py-2 text-sm", receipt ? "border-neutral-900 bg-white font-semibold" : "border-neutral-300")}>{t("receiptFormat")}</Link>
      <Link href={`/pedidos/${order.id}`} className="ml-auto text-sm text-neutral-600 underline">{t("backToOrder")}</Link>
    </nav>
    <main className={cn("mx-auto bg-white shadow-sm print:shadow-none",
      receipt ? "w-[80mm] p-3 text-[11px] leading-snug print:w-auto print:p-0" : "w-[210mm] max-w-full p-[12mm] text-[11pt] leading-normal print:w-auto print:p-0")}>
      <header className={cn("flex items-start justify-between gap-4 border-b border-neutral-400", receipt ? "pb-2" : "pb-4")}>
        <div className="min-w-0">
          <p className={cn("font-semibold [overflow-wrap:anywhere]", receipt ? "text-[13px]" : "text-[13pt]")}>{access.account.account.name}</p>
          <h1 className={cn("font-bold", receipt ? "text-[16px]" : "text-[20pt]")}>{t("orderHeading", { reference: order.reference })}</h1>
        </div>
        <div className="shrink-0 text-right">
          <p className="font-semibold">{order.fulfillment ? t(order.fulfillment) : t(STATUS_LABEL_KEY[order.status])}</p>
          <p className="text-neutral-600">{orderDate(order.placed_at, locale)}</p>
        </div>
      </header>

      <section className={cn("grid gap-x-6 gap-y-2", receipt ? "py-2" : "grid-cols-2 py-4")}>
        <div><p className={label}>{t("customer")}</p><p className="font-medium [overflow-wrap:anywhere]">{order.customer_name ?? "—"}</p>
          {extras.phone && <p>{extras.phone}</p>}</div>
        {when && <div><p className={label}>{order.fulfillment === "pickup" ? t("pickupAt") : order.fulfillment === "delivery" ? t("deliveryAt") : t("scheduledDate")}</p>
          <p className="font-semibold">{when}</p></div>}
        {order.delivery_address && <div className={receipt ? "" : "col-span-2"}><p className={label}>{t("address")}</p>
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{order.delivery_address}</p></div>}
      </section>

      <section className={cn("border-t border-neutral-300", receipt ? "pt-2" : "pt-3")}>
        <p className={label}>{t("items")}</p>
        {items.length ? <table className="mt-1 w-full table-fixed border-collapse">
          <colgroup><col className={receipt ? "w-8" : "w-14"} /><col /><col className={receipt ? "w-16" : "w-28"} /></colgroup>
          <thead className="sr-only"><tr><th>{t("quantity")}</th><th>{t("item")}</th><th>{t("total")}</th></tr></thead>
          <tbody>
            {items.map((item, i) => <tr key={i} className="border-b border-neutral-200 align-top [break-inside:avoid]">
              <td className="py-1.5 font-bold tabular-nums">{item.quantity}×</td>
              <td className="py-1.5 [overflow-wrap:anywhere]">{item.name}
                {item.note && <span className="block text-[0.9em] text-neutral-600">{item.note}</span>}</td>
              <td className="py-1.5 text-right tabular-nums">{item.unit_cents !== null ? money(item.quantity * item.unit_cents) : ""}</td>
            </tr>)}
          </tbody>
        </table> : <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{order.summary}</p>}
        <dl className="mt-2 space-y-0.5">
          {subtotal !== null && order.delivery_fee_cents !== null && <>
            <div className="flex justify-between"><dt>{t("subtotal")}</dt><dd className="tabular-nums">{money(subtotal)}</dd></div>
            <div className="flex justify-between"><dt>{t("deliveryFee")}</dt><dd className="tabular-nums">{money(order.delivery_fee_cents)}</dd></div>
          </>}
          {order.amount_cents !== null && <div className={cn("flex justify-between font-bold", receipt ? "text-[13px]" : "text-[13pt]")}>
            <dt>{t("total")}</dt><dd className="tabular-nums">{money(order.amount_cents)}</dd></div>}
          {payment && <div className="flex justify-between"><dt>{t("payment")}</dt><dd>{payment}</dd></div>}
        </dl>
      </section>

      {order.notes && <section className={cn("border-t border-neutral-300", receipt ? "mt-2 pt-2" : "mt-4 pt-3")}>
        <p className={label}>{t("notes")}</p><p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{order.notes}</p>
      </section>}

      {extras.pendingChange && <section className={cn("border border-neutral-900", receipt ? "mt-2 p-1.5" : "mt-4 p-3")}>
        <p className="font-bold">⚠ {t("printPendingChange")}</p>
        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{extras.pendingChange.description}</p>
      </section>}

      {order.status === "cancelado" && <p className="mt-3 border border-neutral-900 p-2 font-bold">
        {t("cancelled")}{order.cancel_reason ? ` · ${order.cancel_reason}` : ""}</p>}

      {!receipt && order.fulfillment !== null && <section className="mt-8 border border-dashed border-neutral-500 p-4 [break-inside:avoid]">
        <p className="font-semibold">{t("receiptTitle")}</p>
        <p className="mt-4">{t("receiptDate")}: ____ / ____ / ________ &nbsp;&nbsp; {t("receiptTime")}: ____ : ____</p>
        <p className="mt-4">{t("receiptName")}: ______________________________________________</p>
        <p className="mt-4">{t("receiptSignature")}: __________________________________________</p>
      </section>}
    </main>
  </div>;
}
