import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { ArrowLeft, BellRing, Bot, Clock3, MessageSquare, Package, Phone, Printer, Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";
import {
  dueDayLabel, orderAmount, orderDate, ORDER_TZ, QUEUE_STAGES, STATUS_LABEL_KEY, type QueueStage,
} from "./domain";
import { ORDERS_PATH } from "./paths";
import { AdvanceOrderButton, EditOrderButton, NewOrderButton } from "./order-editor";
import { ChangeDecision } from "./change-review";
import { OrdersRefresh } from "./refresh";
import type { OrderCardRow, OrderChange, OrderEvent, OrderHandoff, OrderSnapshot, OrdersView } from "./store";
import { orderTone, STATUS_TONE, TONES } from "./tones";

const control = buttonVariants({ variant: "outline", size: "lg" });
type T = Awaited<ReturnType<typeof getTranslations<"Orders">>>;
type Text = { t: T; locale: string };
const stageLabels = {
  novos: "stageNew", producao: "stageProduction", prontos: "stageReady", entrega: "stageDelivery",
} as const satisfies Record<QueueStage, string>;

export function ordersHref(view: OrdersView, cursor?: string) {
  const params = new URLSearchParams();
  if (view.kind === "queue" && view.stage) params.set("etapa", view.stage);
  if (view.kind === "queue" && view.search) params.set("q", view.search);
  if (view.kind === "history") params.set("historico", "hoje");
  if (view.kind === "conversation") params.set("conversa", view.conversationId);
  if (cursor) params.set("cursor", cursor);
  return params.size ? `${ORDERS_PATH}?${params}` : ORDERS_PATH;
}

export function conversationHref(id: string) {
  return `/inbox?c=${encodeURIComponent(id)}`;
}

export function printHref(id: string, format?: "cupom") {
  return `/imprimir/pedido/${id}${format ? `?formato=${format}` : ""}`;
}

function Amount({ order, locale }: { order: OrderSnapshot; locale: string }) {
  return order.amount_cents !== null && order.currency
    ? <span className="font-semibold tabular-nums">{orderAmount(order.amount_cents, order.currency, locale)}</span> : null;
}

function StageBadge({ order, t }: { order: OrderSnapshot; t: T }) {
  return <span className={cn("rounded px-2 py-0.5 text-xs font-semibold whitespace-nowrap", TONES[STATUS_TONE[order.status]].badge)}>
    {t(STATUS_LABEL_KEY[order.status])}
  </span>;
}

/** "hoje · 14:00", "amanhã", "14/12 · manhã": the day agreed with the customer. */
function dueText(order: OrderSnapshot, t: T) {
  if (!order.scheduled_date) return null;
  const day = dueDayLabel(order.scheduled_date);
  const dayText = day === "today" ? t("dueToday") : day === "tomorrow" ? t("dueTomorrow") : day;
  return order.scheduled_slot ? `${dayText} · ${order.scheduled_slot}` : dayText;
}

/** "Entrega hoje · 14:00", "Retirada 14/12 · manhã", "Para amanhã". */
function dueLine(order: OrderSnapshot, t: T) {
  const due = dueText(order, t);
  if (!due) return null;
  return order.fulfillment ? `${t(order.fulfillment)} ${due}` : t("dueFor", { when: due });
}

function paymentText(order: OrderSnapshot, t: T) {
  if (!order.payment_method && !order.payment_status) return null;
  const method = order.payment_method ? t(`pay_${order.payment_method}`) : null;
  const state = order.payment_status === "paid" ? t("paid") : order.payment_status === "pending" ? t("toReceive") : null;
  return [method, state].filter(Boolean).join(" · ");
}

function OrderCard({ order, t, locale }: { order: OrderCardRow } & Text) {
  const tone = orderTone(order.status, order.pending_change);
  const due = dueLine(order, t);
  const detail = `${ORDERS_PATH}/${order.id}`;
  const name = order.customer_name || t("orderHeading", { reference: order.reference });
  const when = due ?? [orderDate(order.placed_at, locale), order.fulfillment ? t(order.fulfillment) : null].filter(Boolean).join(" · ");
  return <article data-order={order.reference} className={cn(
    "group/card relative flex min-w-0 flex-col overflow-hidden rounded-lg border bg-card text-card-foreground transition-shadow",
    "hover:shadow-md has-[a[data-open]:focus-visible]:ring-3 has-[a[data-open]:focus-visible]:ring-ring/50",
  )}>
    <span aria-hidden className={cn("h-1 w-full shrink-0", TONES[tone].stripe)} />
    <div className="flex min-w-0 flex-1 flex-col gap-1.5 px-3.5 pt-3 pb-3">
      <div className="flex min-w-0 items-baseline justify-between gap-2">
        <h2 className="min-w-0 truncate font-semibold" title={name}>
          {/* The whole card opens the order; the buttons below sit above this link. */}
          <Link href={detail} prefetch={false} data-open aria-label={t("detailsLabel", { reference: order.reference })}
            className="outline-none after:absolute after:inset-0 after:content-['']">{name}</Link>
        </h2>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{order.reference}</span>
      </div>
      <p className="line-clamp-2 min-h-10 text-sm [overflow-wrap:anywhere]" title={order.summary ?? undefined}>
        {order.summary ?? <span className="text-muted-foreground">—</span>}
      </p>
      <p className={cn("truncate text-xs", due ? "font-medium text-foreground" : "text-muted-foreground")}>{when}</p>
      <div className="mt-auto flex min-w-0 items-center justify-between gap-2 pt-1">
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <StageBadge order={order} t={t} />
          {order.pending_change && <span className={cn("rounded px-2 py-0.5 text-xs font-semibold whitespace-nowrap", TONES.change.badge)}>
            {t("changeBadge")}
          </span>}
          {order.agent_closed && <Bot className="size-3.5 shrink-0 text-muted-foreground" aria-label={t("agentClosed")} />}
        </div>
        <Amount order={order} locale={locale} />
      </div>
    </div>
    <div className="relative z-10 flex items-center gap-2 border-t px-2.5 py-2">
      {order.pending_change
        ? <Link href={`${detail}#alteracao`} prefetch={false}
          className={cn(buttonVariants({ size: "lg" }), "flex-1 font-semibold", TONES.change.button)}>{t("reviewChange")}</Link>
        : <AdvanceOrderButton order={order} tone={tone} className="flex-1" />}
      {order.origin !== "crm" || !order.pending_change && ["concluido", "cancelado"].includes(order.status)
        ? <span className="flex-1 truncate text-xs text-muted-foreground">{t(STATUS_LABEL_KEY[order.status])}</span> : null}
      <Link href={printHref(order.id)} prefetch={false} target="_blank" title={t("print")}
        aria-label={t("printLabel", { reference: order.reference })}
        className={buttonVariants({ variant: "ghost", size: "icon-lg" })}>
        <Printer className="size-4" aria-hidden />
      </Link>
    </div>
  </article>;
}

function OrderStickers({ rows, more, t, locale }: { rows: OrderHandoff[]; more: boolean } & Text) {
  if (rows.length === 0) return null;
  return <section className="space-y-3" aria-label={t("titleHuman")}>
    <div className="space-y-1">
      <h2 className="text-lg font-semibold">{t("titleHuman")}</h2>
      <p className="text-sm text-muted-foreground">{t("helperHuman")}</p>
    </div>
    <div className="flex flex-wrap gap-3" aria-live="polite">
      {rows.map(({ state, conversation_id, conversation, source_updated_at }) => {
        const called = state === "called";
        return <Link key={conversation_id} href={conversationHref(conversation_id)} prefetch={false}
          className={cn("flex w-48 max-w-full min-w-0 flex-col gap-2 rounded-md rounded-br-2xl border-t-[5px] px-3 py-2.5 shadow-sm transition-shadow hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
            called ? "border-t-[#deb009] bg-[#fff1a6] text-[#3e320f]" : "border-t-[#408358] bg-[#dff0e3] text-[#1d442b]")}
          data-handoff={state}>
          <span className="flex items-center gap-1.5 text-xs font-bold">
            {called ? <BellRing className="size-3.5 shrink-0" aria-hidden /> : <MessageSquare className="size-3.5 shrink-0" aria-hidden />}
            {t(called ? "waiting" : "claimed")}
          </span>
          <span className="font-semibold [overflow-wrap:anywhere]">{conversation?.contact?.name || t("linkedConversation")}</span>
          <span className="text-xs">{orderDate(source_updated_at, locale)} · {t("openConversation")}</span>
        </Link>;
      })}
    </div>
    {more && <p className="text-sm text-muted-foreground">{t("moreHandoffs", { count: rows.length })}</p>}
  </section>;
}

/** Orders due on a later day go after today's work (as on the Rio Jardim panel). */
function queueOrder(rows: OrderCardRow[]) {
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: ORDER_TZ });
  const later = (r: OrderCardRow) => !!r.scheduled_date && r.scheduled_date > today && !r.pending_change;
  return [...rows.filter((r) => !later(r)), ...rows.filter(later)];
}

function StageChips({ view, t }: { view: Extract<OrdersView, { kind: "queue" }>; t: T }) {
  const chip = (active: boolean) => cn(
    "inline-flex h-8 items-center rounded-full border px-3 text-sm font-medium transition-colors",
    active ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card hover:bg-muted",
  );
  const all = !view.stage && !view.search;
  return <nav aria-label={t("stage")} className="flex flex-wrap items-center gap-2">
    <Link href={ORDERS_PATH} prefetch={false} className={chip(all)} aria-current={all ? "page" : undefined}>{t("allStages")}</Link>
    {(Object.keys(stageLabels) as QueueStage[]).map((key) => {
      const active = view.stage === key && !view.search;
      return <Link key={key} href={ordersHref({ kind: "queue", stage: key })} prefetch={false} className={chip(active)}
        aria-current={active ? "page" : undefined}>
        <span aria-hidden className={cn("mr-1.5 size-2 rounded-full", TONES[STATUS_TONE[QUEUE_STAGES[key][0]]].stripe)} />
        {t(stageLabels[key])}
      </Link>;
    })}
  </nav>;
}

export async function OrdersPanel({ view, orders, handoffs, hasCursor }: {
  hasCursor: boolean;
  view: OrdersView;
  orders: { ok: true; rows: OrderCardRow[]; next?: string } | { ok: false };
  handoffs: { ok: true; rows: OrderHandoff[]; more: boolean } | { ok: false } | null;
}) {
  const [t, locale] = await Promise.all([getTranslations("Orders"), getLocale()]);
  return <div className="mx-auto flex w-full max-w-screen-2xl flex-col gap-5">
    <header className="flex flex-wrap items-end justify-between gap-3 border-b border-border pb-4">
      <div className="min-w-0">
        <h1 className="text-2xl font-bold">{t(view.kind === "history" ? "history" : view.kind === "conversation" ? "conversationOrders" : "page")}</h1>
        <p className="mt-1 hidden text-sm text-muted-foreground sm:block">{t("subtitle")}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {view.kind === "queue" ? <Link href={ordersHref({ kind: "history" })} prefetch={false} className={control}><Clock3 className="size-4" aria-hidden /> {t("history")}</Link>
          : <Link href={ORDERS_PATH} prefetch={false} className={control}><ArrowLeft className="size-4" aria-hidden /> {t("backQueue")}</Link>}
        <OrdersRefresh label={t("refresh")} auto={view.kind === "queue" && !hasCursor} />
        {view.kind !== "history" && <NewOrderButton conversationId={view.kind === "conversation" ? view.conversationId : undefined} />}
      </div>
    </header>
    {handoffs?.ok ? <OrderStickers rows={handoffs.rows} more={handoffs.more} t={t} locale={locale} />
      : handoffs && <p role="alert" className="text-sm text-muted-foreground">{t("handoffError")}</p>}
    {view.kind === "queue" && <div className="flex flex-wrap items-center justify-between gap-3">
      <StageChips view={view} t={t} />
      <form action={ORDERS_PATH} role="search" className="relative w-full sm:w-64">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <input type="search" name="q" defaultValue={view.search ?? ""} key={view.search ?? ""} maxLength={60}
          placeholder={t("searchPlaceholder")} aria-label={t("searchLabel")}
          className="h-9 w-full rounded-lg border border-border bg-card pr-2.5 pl-8 text-sm text-card-foreground focus-visible:outline-2 focus-visible:outline-ring" />
      </form>
    </div>}
    {view.kind === "queue" && view.search && <p className="text-sm text-muted-foreground">{t("searchResults", { q: view.search })}</p>}
    {view.kind === "history" && <p className="text-sm text-muted-foreground">{t("historyHelp")}</p>}
    {view.kind === "conversation" && <p><Link href={conversationHref(view.conversationId)} className={control} prefetch={false}><MessageSquare className="size-4" aria-hidden /> {t("convBack")}</Link></p>}
    {!orders.ok ? <p role="alert" className="rounded-lg border border-border bg-card p-4">{t("loadError")}</p>
      : orders.rows.length === 0 ? <p className="rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground"><Package className="mr-2 inline size-4" aria-hidden /> {t("empty")}</p>
        : <section aria-label={t("page")} className="grid auto-rows-fr grid-cols-[repeat(auto-fill,minmax(min(100%,250px),1fr))] gap-3">
          {(view.kind === "queue" ? queueOrder(orders.rows) : orders.rows).map((order) =>
            <OrderCard key={order.id} order={order} t={t} locale={locale} />)}
        </section>}
    {((orders.ok && orders.next) || hasCursor) && <div className="flex flex-wrap gap-2">
      {orders.ok && orders.next && <Link href={ordersHref(view, orders.next)} prefetch={false} className={control}>{t("nextPage")}</Link>}
      {hasCursor && <Link href={ordersHref(view)} prefetch={false} className={control}>{t("firstPage")}</Link>}
    </div>}
  </div>;
}

function ItemsTable({ order, t, locale }: { order: OrderSnapshot } & Text) {
  const cur = order.currency ?? "BRL";
  if (!order.items?.length) {
    return order.summary ? <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{order.summary}</p> : null;
  }
  const subtotal = order.items.every((i) => i.unit_cents !== null)
    ? order.items.reduce((s, i) => s + i.quantity * (i.unit_cents as number), 0) : null;
  return <div className="space-y-2">
    <ul className="divide-y divide-border">
      {order.items.map((item, i) => <li key={i} className="flex items-start justify-between gap-3 py-2 text-sm">
        <span className="min-w-0">
          <span className="font-medium tabular-nums">{item.quantity}×</span> <span className="[overflow-wrap:anywhere]">{item.name}</span>
          {item.note && <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{item.note}</span>}
        </span>
        {item.unit_cents !== null && <span className="shrink-0 tabular-nums">{orderAmount(item.quantity * item.unit_cents, cur, locale)}</span>}
      </li>)}
    </ul>
    <dl className="space-y-1 text-sm">
      {subtotal !== null && order.delivery_fee_cents !== null && <>
        <div className="flex justify-between"><dt className="text-muted-foreground">{t("subtotal")}</dt><dd className="tabular-nums">{orderAmount(subtotal, cur, locale)}</dd></div>
        <div className="flex justify-between"><dt className="text-muted-foreground">{t("deliveryFee")}</dt><dd className="tabular-nums">{orderAmount(order.delivery_fee_cents, cur, locale)}</dd></div>
      </>}
      {order.amount_cents !== null && <div className="flex justify-between text-base font-semibold"><dt>{t("total")}</dt>
        <dd className="tabular-nums">{orderAmount(order.amount_cents, cur, locale)}</dd></div>}
    </dl>
  </div>;
}

function proposedLines(change: OrderChange, order: OrderSnapshot, t: T) {
  const p = change.proposed ?? {};
  const lines: { label: string; from: string | null; to: string }[] = [];
  if (p.fulfillment) lines.push({ label: t("fulfillmentLabel"), from: order.fulfillment ? t(order.fulfillment) : null, to: t(p.fulfillment) });
  if (p.scheduled_date) lines.push({ label: t("scheduledDate"), from: order.scheduled_date && fmtDay(order.scheduled_date), to: fmtDay(p.scheduled_date) });
  if (p.scheduled_slot) lines.push({ label: t("scheduledSlot"), from: order.scheduled_slot, to: p.scheduled_slot });
  if (p.delivery_address) lines.push({ label: t("address"), from: order.delivery_address, to: p.delivery_address });
  if (p.notes) lines.push({ label: t("notes"), from: order.notes, to: p.notes });
  return lines;
}

function fmtDay(iso: string) {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}

const EVENT_KEY = {
  created: "evCreated", status: "evStatus", edited: "evEdited",
  change_requested: "evChangeRequested", change_approved: "evChangeApproved", change_declined: "evChangeDeclined",
} as const satisfies Record<OrderEvent["kind"], string>;

export async function OrderDetail({ order, extras }: {
  order: OrderSnapshot;
  extras: { pendingChange: OrderChange | null; changes: OrderChange[]; events: OrderEvent[]; phone: string | null };
}) {
  const [t, locale] = await Promise.all([getTranslations("Orders"), getLocale()]);
  const change = extras.pendingChange;
  const tone = orderTone(order.status);
  const due = dueText(order, t);
  const payment = paymentText(order, t);
  return <article className="mx-auto flex w-full max-w-3xl flex-col gap-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Link href={ORDERS_PATH} prefetch={false} className={control}><ArrowLeft className="size-4" aria-hidden /> {t("backQueue")}</Link>
      <div className="flex flex-wrap gap-2">
        <Link href={printHref(order.id)} prefetch={false} target="_blank" className={control}><Printer className="size-4" aria-hidden /> {t("print")}</Link>
        {order.origin === "crm" && <EditOrderButton order={order} />}
      </div>
    </div>

    {change && <section id="alteracao" aria-labelledby="alteracao-titulo"
      className="scroll-mt-20 space-y-3 rounded-lg border border-amber-400/60 bg-amber-400/10 p-4">
      <h2 id="alteracao-titulo" className="font-semibold">{t("changeTitle")}</h2>
      <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{change.description}</p>
      {proposedLines(change, order, t).length > 0 && <dl className="space-y-1 text-sm">
        {proposedLines(change, order, t).map((l) => <div key={l.label} className="flex flex-wrap gap-x-2">
          <dt className="font-medium">{l.label}:</dt>
          <dd className="[overflow-wrap:anywhere]">{l.from && <><span className="text-muted-foreground line-through">{l.from}</span> → </>}{l.to}</dd>
        </div>)}
      </dl>}
      <p className="text-xs text-muted-foreground">{t("changeHelp")}</p>
      <ChangeDecision orderId={order.id} changeId={change.id} />
    </section>}

    <div className="overflow-hidden rounded-lg border border-border bg-card text-card-foreground">
      <span aria-hidden className={cn("block h-1 w-full", TONES[tone].stripe)} />
      <div className="space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-2xl font-bold [overflow-wrap:anywhere]">{t("orderHeading", { reference: order.reference })}</h1>
          <div className="flex items-center gap-1.5"><StageBadge order={order} t={t} />
            {order.agent_closed && <span className="inline-flex items-center gap-1 rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground"><Bot className="size-3.5" aria-hidden /> {t("agentClosedShort")}</span>}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          {order.customer_name && <span className="font-medium [overflow-wrap:anywhere]">{order.customer_name}</span>}
          {extras.phone && <span className="inline-flex items-center gap-1 text-muted-foreground"><Phone className="size-3.5" aria-hidden />{extras.phone}</span>}
          {order.conversation_id && <Link href={conversationHref(order.conversation_id)} prefetch={false}
            className="inline-flex items-center gap-1 text-primary hover:underline"><MessageSquare className="size-3.5" aria-hidden /> {t("openConversation")}</Link>}
        </div>
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <div><dt className="text-muted-foreground">{t("placedAt")}</dt><dd>{orderDate(order.placed_at, locale)}</dd></div>
          {(order.fulfillment || due) && <div><dt className="text-muted-foreground">{order.fulfillment ? t(order.fulfillment) : t("scheduledDate")}</dt>
            <dd className={cn(due && "font-medium first-letter:uppercase")}>{due ?? t("noDate")}</dd></div>}
          {order.delivery_address && <div className="sm:col-span-2"><dt className="text-muted-foreground">{t("address")}</dt>
            <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{order.delivery_address}</dd></div>}
          {payment && <div><dt className="text-muted-foreground">{t("payment")}</dt><dd>{payment}</dd></div>}
        </dl>
        <ItemsTable order={order} t={t} locale={locale} />
        {order.notes && <div className="rounded-md bg-muted/60 p-3 text-sm"><p className="mb-1 font-medium">{t("notes")}</p>
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{order.notes}</p></div>}
        {order.status === "cancelado" && order.cancel_reason && <p className="text-sm text-destructive">{t("cancelledBecause", { reason: order.cancel_reason })}</p>}
        {order.origin !== "crm" && <p className="text-sm text-muted-foreground">{t("readOnly", { when: orderDate(order.source_updated_at, locale) })}</p>}
        {order.origin === "crm" && !change && <AdvanceOrderButton order={order} tone={tone} className="w-full sm:w-auto" />}
        {extras.events.length > 0 && <details className="border-t pt-3 text-sm">
          <summary className="cursor-pointer font-medium">{t("timeline")}</summary>
          <ol className="mt-2 space-y-1.5">
            {extras.events.map((e) => <li key={e.id} className="flex flex-wrap justify-between gap-x-3">
              <span>{t(EVENT_KEY[e.kind], { stage: e.status ? t(STATUS_LABEL_KEY[e.status]) : "" })}
                <span className="text-muted-foreground"> · {e.by_agent ? t("byAgent") : e.actor?.full_name ?? t("byTeam")}</span></span>
              <time className="text-muted-foreground tabular-nums" dateTime={e.at}>{orderDate(e.at, locale)}</time>
            </li>)}
          </ol>
        </details>}
      </div>
    </div>
  </article>;
}
