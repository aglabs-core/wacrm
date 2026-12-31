"use client";

// AG LABS: create and edit native orders (origin "crm") from the Pedidos
// panel. A side sheet, the same pattern as the Agenda's booking: customer,
// items (quantity, description, optional price), delivery or pickup with day
// and time, payment and notes. The total adds itself up when every item has
// a price; otherwise the team informs it.
import { useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { MessageSquarePlus, Pencil, Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { nextActionKey, nextOrderStatus, orderAmount, STATUS_LABEL_KEY, TERMINAL_STATUSES, type OrderStatus } from "./domain";
import type { OrderSnapshot } from "./store";
import { TONES, type OrderTone } from "./tones";
import { sendOrderRequest as send } from "./request";

type ItemRow = { key: number; quantity: string; name: string; unitPrice: string; note: string; showNote: boolean };
type Form = {
  customerName: string;
  items: ItemRow[];
  fulfillment: "" | "delivery" | "pickup";
  scheduledDate: string;
  scheduledSlot: string;
  deliveryAddress: string;
  deliveryFee: string;
  paymentMethod: "" | "pix" | "card" | "cash" | "other";
  paid: boolean;
  notes: string;
  amount: string;
  status: OrderStatus;
  cancelReason: string;
};

const field = "h-9 w-full min-w-0 rounded-lg border border-border bg-card px-2.5 text-sm text-card-foreground placeholder:text-muted-foreground/70 focus-visible:outline-2 focus-visible:outline-ring";
const label = "flex min-w-0 flex-col gap-1.5 text-sm font-medium";

function money(cents: number | null) {
  return cents === null ? "" : (cents / 100).toFixed(2).replace(".", ",");
}

/** Same reading as the server (write.ts parseAmount) for the live total. */
function cents(value: string): number | null {
  const raw = value.replace(/r\$|\s/gi, "");
  if (!raw) return null;
  const n = /,\d{1,2}$/.test(raw) ? raw.replace(/\./g, "").replace(",", ".") : raw.replace(",", ".");
  return /^\d+(\.\d{1,2})?$/.test(n) ? Math.round(Number(n) * 100) : Number.NaN;
}

let rowKey = 0;
const emptyRow = (): ItemRow => ({ key: ++rowKey, quantity: "1", name: "", unitPrice: "", note: "", showNote: false });

function initialForm(order?: OrderSnapshot, customerName?: string | null): Form {
  const items: ItemRow[] = order?.items?.length
    ? order.items.map((i) => ({ key: ++rowKey, quantity: String(i.quantity), name: i.name,
      unitPrice: money(i.unit_cents), note: i.note ?? "", showNote: !!i.note }))
    // Orders registered before the item list (summary only) open as one item.
    : order?.summary ? [{ ...emptyRow(), name: order.summary.slice(0, 300) }] : [emptyRow()];
  return {
    customerName: order?.customer_name ?? customerName ?? "",
    items,
    fulfillment: order?.fulfillment ?? "",
    scheduledDate: order?.scheduled_date ?? "",
    scheduledSlot: order?.scheduled_slot ?? "",
    deliveryAddress: order?.delivery_address ?? "",
    deliveryFee: money(order?.delivery_fee_cents ?? null),
    paymentMethod: order?.payment_method ?? "",
    paid: order?.payment_status === "paid",
    notes: order?.notes ?? "",
    // A total typed by hand (items without prices) stays editable.
    amount: order && (!order.items || order.items.some((i) => i.unit_cents === null)) ? money(order.amount_cents) : "",
    status: order?.status ?? "recebido",
    cancelReason: order?.cancel_reason ?? "",
  };
}


function OrderSheet({ open, onClose, order, conversationId, customerName }: {
  open: boolean;
  onClose: () => void;
  order?: OrderSnapshot;
  conversationId?: string;
  customerName?: string | null;
}) {
  const t = useTranslations("Orders");
  const router = useRouter();
  const title = useRef<HTMLHeadingElement>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<Form>(() => initialForm(order, customerName));
  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));
  const setItem = (key: number, patch: Partial<ItemRow>) =>
    setForm((f) => ({ ...f, items: f.items.map((i) => (i.key === key ? { ...i, ...patch } : i)) }));
  const canCancel = order && !TERMINAL_STATUSES.some((status) => status === order.status);
  const delivery = form.fulfillment === "delivery";

  // Live total: the sum when every described item has a price.
  const totals = useMemo(() => {
    const described = form.items.filter((i) => i.name.trim());
    const lines = described.map((i) => ({ q: Number(i.quantity) || 0, c: cents(i.unitPrice) }));
    const priced = described.length > 0 && lines.every((l) => l.c !== null && !Number.isNaN(l.c));
    const subtotal = priced ? lines.reduce((s, l) => s + l.q * (l.c as number), 0) : null;
    const fee = delivery ? cents(form.deliveryFee) : null;
    const total = subtotal === null ? null : subtotal + (fee && !Number.isNaN(fee) ? fee : 0);
    return { priced, subtotal, total };
  }, [form.items, form.deliveryFee, delivery]);

  const hasItem = form.items.some((i) => i.name.trim());

  return <Sheet open={open} onOpenChange={(next, event) => {
    if (saving) { event.cancel(); return; }
    if (!next) onClose();
  }}>
    <SheetContent className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-[30rem]" showCloseButton={false} initialFocus={title}>
      <div className="border-b px-4 py-4 pr-14">
        <SheetTitle ref={title} tabIndex={-1} className="text-lg font-semibold outline-none">
          {order ? t("orderHeading", { reference: order.reference }) : t("newOrder")}
        </SheetTitle>
        <SheetDescription>{order ? t("editHelp") : t("newHelp")}</SheetDescription>
        <SheetClose render={<Button type="button" variant="ghost" size="icon-sm" className="absolute top-4 right-4"
          aria-label={t("close")} disabled={saving} />}>
          <X className="size-4" />
        </SheetClose>
      </div>
      <form className="flex min-h-0 flex-1 flex-col" onSubmit={async (event) => {
        event.preventDefault();
        if (saving) return;
        setSaving(true);
        setError(null);
        const body = {
          customerName: form.customerName || null,
          items: form.items.map((i) => ({ quantity: i.quantity, name: i.name, unitPrice: i.unitPrice || null, note: i.note || null })),
          fulfillment: form.fulfillment || null,
          scheduledDate: form.scheduledDate || null,
          scheduledSlot: form.scheduledSlot || null,
          deliveryAddress: delivery ? form.deliveryAddress || null : null,
          deliveryFee: delivery ? form.deliveryFee || null : null,
          paymentMethod: form.paymentMethod || null,
          paymentStatus: form.paid ? "paid" : form.paymentMethod ? "pending" : null,
          notes: form.notes || null,
          amount: totals.priced ? null : form.amount || null,
          status: form.status,
          cancelReason: form.status === "cancelado" ? form.cancelReason || null : null,
        };
        const { ok, data } = order
          ? await send(`/api/aglabs/orders/${order.id}`, "PATCH", { ...body, revision: order.source_revision })
          : await send("/api/aglabs/orders", "POST", { ...body, conversationId: conversationId ?? null });
        setSaving(false);
        if (!ok) { setError(data.error ?? t("saveError")); return; }
        toast.success(order ? t("saved") : t("created", { reference: data.reference ?? "" }));
        onClose();
        router.refresh();
      }}>
        <fieldset disabled={saving} className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-4 py-4">
          <label className={label}>{t("customer")}
            <input className={field} maxLength={120} value={form.customerName} autoComplete="off"
              onChange={(e) => set("customerName", e.target.value)} />
          </label>

          <section className="space-y-2" aria-label={t("items")}>
            <div className="grid grid-cols-[3.5rem_minmax(0,1fr)_5.5rem_2rem] gap-2 text-xs font-medium text-muted-foreground">
              <span>{t("quantity")}</span><span>{t("item")}</span><span>{t("unitPrice")}</span><span className="sr-only">{t("remove")}</span>
            </div>
            {form.items.map((item, index) => <div key={item.key} className="space-y-1.5">
              <div className="grid grid-cols-[3.5rem_minmax(0,1fr)_5.5rem_2rem] items-center gap-2">
                <input className={cn(field, "text-center tabular-nums")} inputMode="numeric" aria-label={t("quantityOf", { n: index + 1 })}
                  value={item.quantity} onChange={(e) => setItem(item.key, { quantity: e.target.value.replace(/\D/g, "").slice(0, 4) })} />
                <div className="relative min-w-0">
                  <input className={cn(field, "pr-8")} maxLength={300} aria-label={t("itemOf", { n: index + 1 })}
                    placeholder={index === 0 ? t("itemPlaceholder") : undefined} value={item.name}
                    onChange={(e) => setItem(item.key, { name: e.target.value })} />
                  <button type="button" className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground"
                    aria-label={t("itemNote")} aria-pressed={item.showNote} title={t("itemNote")}
                    onClick={() => setItem(item.key, { showNote: !item.showNote })}>
                    <MessageSquarePlus className="size-3.5" aria-hidden />
                  </button>
                </div>
                <input className={cn(field, "text-right tabular-nums")} inputMode="decimal" placeholder="0,00"
                  aria-label={t("unitPriceOf", { n: index + 1 })} value={item.unitPrice}
                  onChange={(e) => setItem(item.key, { unitPrice: e.target.value })} />
                <Button type="button" variant="ghost" size="icon-sm" aria-label={t("removeItem", { n: index + 1 })}
                  disabled={form.items.length === 1} onClick={() => set("items", form.items.filter((i) => i.key !== item.key))}>
                  <Trash2 className="size-3.5" aria-hidden />
                </Button>
              </div>
              {item.showNote && <input className={cn(field, "ml-[calc(3.5rem+0.5rem)] w-[calc(100%-3.5rem-0.5rem-2rem-0.5rem)] text-xs")}
                maxLength={200} placeholder={t("itemNotePlaceholder")} aria-label={t("itemNoteOf", { n: index + 1 })}
                value={item.note} onChange={(e) => setItem(item.key, { note: e.target.value })} />}
            </div>)}
            <Button type="button" variant="ghost" size="sm" disabled={form.items.length >= 50}
              onClick={() => set("items", [...form.items, emptyRow()])}>
              <Plus className="size-3.5" aria-hidden /> {t("addItem")}
            </Button>
          </section>

          <div className="grid grid-cols-2 gap-3">
            <label className={cn(label, !canCancel && "col-span-2")}>{t("fulfillmentLabel")}
              <select className={field} value={form.fulfillment}
                onChange={(e) => set("fulfillment", e.target.value as Form["fulfillment"])}>
                <option value="">{t("notInformed")}</option>
                <option value="delivery">{t("delivery")}</option>
                <option value="pickup">{t("pickup")}</option>
              </select>
            </label>
            {canCancel && <label className={label}>{t("stage")}
              <select className={field} value={form.status} onChange={(e) => set("status", e.target.value as OrderStatus)}>
                <option value={order.status}>{t(STATUS_LABEL_KEY[order.status])}</option>
                <option value="cancelado">{t("cancelled")}</option>
              </select>
            </label>}
            <label className={label}>{t("scheduledDate")}
              <input type="date" className={field} value={form.scheduledDate} onChange={(e) => set("scheduledDate", e.target.value)} />
            </label>
            <label className={label}>{t("scheduledSlot")}
              <input className={field} maxLength={40} placeholder={t("slotPlaceholder")} value={form.scheduledSlot}
                onChange={(e) => set("scheduledSlot", e.target.value)} />
            </label>
          </div>
          {form.status === "cancelado" && <label className={label}>{t("cancelReason")}
            <input className={field} maxLength={300} value={form.cancelReason} onChange={(e) => set("cancelReason", e.target.value)} />
          </label>}

          {delivery && <div className="grid grid-cols-[minmax(0,1fr)_7rem] gap-3">
            <label className={label}>{t("address")}
              <input className={field} maxLength={500} value={form.deliveryAddress} autoComplete="off"
                onChange={(e) => set("deliveryAddress", e.target.value)} />
            </label>
            <label className={label}>{t("deliveryFee")}
              <input className={cn(field, "text-right tabular-nums")} inputMode="decimal" placeholder="0,00" value={form.deliveryFee}
                onChange={(e) => set("deliveryFee", e.target.value)} />
            </label>
          </div>}

          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3">
            <label className={label}>{t("payment")}
              <select className={field} value={form.paymentMethod}
                onChange={(e) => set("paymentMethod", e.target.value as Form["paymentMethod"])}>
                <option value="">{t("notInformed")}</option>
                <option value="pix">{t("pay_pix")}</option>
                <option value="card">{t("pay_card")}</option>
                <option value="cash">{t("pay_cash")}</option>
                <option value="other">{t("pay_other")}</option>
              </select>
            </label>
            <label className="flex h-9 items-center gap-2 text-sm font-medium">
              <input type="checkbox" className="size-4 accent-[var(--primary)]" checked={form.paid}
                onChange={(e) => set("paid", e.target.checked)} />
              {t("paid")}
            </label>
          </div>

          <label className={label}>{t("notes")}
            <textarea className={cn(field, "h-auto min-h-16 py-2")} rows={2} maxLength={1000} placeholder={t("notesPlaceholder")}
              value={form.notes} onChange={(e) => set("notes", e.target.value)} />
          </label>

          <div className="flex items-center justify-between gap-3 rounded-lg bg-muted/60 px-3 py-2 text-sm">
            <span className="font-medium">{t("total")}</span>
            {totals.priced
              ? <span className="font-semibold tabular-nums">{orderAmount(totals.total ?? 0, "BRL")}</span>
              : <input className={cn(field, "w-28 text-right tabular-nums")} inputMode="decimal" placeholder="0,00"
                aria-label={t("amount")} value={form.amount} onChange={(e) => set("amount", e.target.value)} />}
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </fieldset>
        <div className="flex justify-end gap-2 border-t px-4 py-3">
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>{t("cancel")}</Button>
          <Button type="submit" disabled={saving || !hasItem} aria-busy={saving}>
            {order ? t("save") : t("create")}
          </Button>
        </div>
      </form>
    </SheetContent>
  </Sheet>;
}

export function NewOrderButton({ conversationId, customerName }: { conversationId?: string; customerName?: string | null }) {
  const t = useTranslations("Orders");
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState(0);
  return <>
    <Button size="lg" type="button" onClick={() => { setKey((k) => k + 1); setOpen(true); }}>
      <Plus className="size-4" aria-hidden /> {t("newOrder")}
    </Button>
    {open && <OrderSheet key={key} open onClose={() => setOpen(false)} conversationId={conversationId} customerName={customerName} />}
  </>;
}

export function EditOrderButton({ order }: { order: OrderSnapshot }) {
  const t = useTranslations("Orders");
  const [open, setOpen] = useState(false);
  return <>
    <Button variant="outline" size="lg" type="button" onClick={() => setOpen(true)}>
      <Pencil className="size-4" aria-hidden /> {t("edit")}
    </Button>
    {open && <OrderSheet open onClose={() => setOpen(false)} order={order} />}
  </>;
}

/**
 * One click to the usual next stage, from the card or the detail, in the
 * color of the order's current stage. Only the stage changes (the server
 * keeps every other field as it is).
 */
export function AdvanceOrderButton({ order, tone, className }: { order: OrderSnapshot; tone: OrderTone; className?: string }) {
  const t = useTranslations("Orders");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const next = nextOrderStatus(order.status, order.fulfillment);
  const action = nextActionKey(order.status, order.fulfillment);
  if (order.origin !== "crm" || !next || !action) return null;
  return <Button size="lg" type="button" className={cn("font-semibold", TONES[tone].button, className)}
    disabled={busy || pending} aria-busy={busy || pending}
    title={t("advanceTo", { stage: t(STATUS_LABEL_KEY[next]) })} onClick={async () => {
      setBusy(true);
      const { ok, data } = await send(`/api/aglabs/orders/${order.id}`, "PATCH", {
        revision: order.source_revision, status: next, stageOnly: true,
      });
      setBusy(false);
      if (!ok) { toast.error(data.error ?? t("saveError")); return; }
      startTransition(() => router.refresh());
    }}>
    {t(action)}
  </Button>;
}
