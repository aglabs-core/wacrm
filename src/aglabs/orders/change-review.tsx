"use client";

// AG LABS: the customer asked to change an order (through the agent). The
// team only checks and decides: approve applies the new data to the order;
// not approve hands the conversation to the person who decided, so they
// talk to the customer and check another option.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";
import { useAssistant } from "@/aglabs/assistant/context";
import { TONES } from "./tones";
import { sendOrderRequest } from "./request";

export function ChangeDecision({ orderId, changeId }: { orderId: string; changeId: string }) {
  const t = useTranslations("Orders");
  // Whoever answers this company: the managed agent's name or "Atendimento".
  const { agentName } = useAssistant();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();

  async function decide(approve: boolean) {
    setBusy(true);
    const { ok, data } = await sendOrderRequest(`/api/aglabs/orders/${orderId}/changes/${changeId}`, "POST", { approve });
    setBusy(false);
    setConfirming(false);
    if (!ok) { toast.error(data.error ?? t("saveError")); return; }
    if (approve) {
      toast.success(t("changeApproved"));
      startTransition(() => router.refresh());
    } else if (data.conversationId) {
      toast.success(t("changeDeclinedTalk"));
      router.push(`/inbox?c=${encodeURIComponent(data.conversationId)}`);
    } else {
      toast.success(t("changeDeclined"));
      startTransition(() => router.refresh());
    }
  }

  const disabled = busy || pending;
  return <div className="flex flex-wrap gap-2">
    <Button size="lg" type="button" className={cn("font-semibold", TONES.change.button)} disabled={disabled}
      aria-busy={busy} onClick={() => decide(true)}>{t("approveChange")}</Button>
    <Button size="lg" type="button" variant="outline" disabled={disabled} onClick={() => setConfirming(true)}>
      {t("declineChange")}
    </Button>
    <AlertDialog open={confirming} onOpenChange={(open) => { if (!busy) setConfirming(open); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("declineTitle")}</AlertDialogTitle>
          <AlertDialogDescription>{t("declineHelp", { agent: agentName })}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t("cancel")}</AlertDialogCancel>
          <AlertDialogAction disabled={busy} aria-busy={busy} onClick={() => decide(false)}>{t("declineConfirm")}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>;
}

export function PrintNowButton({ label }: { label: string }) {
  return <Button size="lg" type="button" onClick={() => window.print()}>{label}</Button>;
}
