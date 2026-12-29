// AG LABS: manual shortcuts in the assistant panel. Work that Tom performs
// stays in tom-ideas.ts; company modules remain first when enabled.
import { CalendarDays, MessageSquareText, Package, type LucideIcon } from "lucide-react";
import type { AccountModule } from "@/aglabs/modules/account-modules";
import { ORDERS_PATH } from "@/aglabs/orders/paths";

export interface Task {
  title: string;
  description: string;
  href: string;
  icon: LucideIcon;
  permission?: "send-messages" | "edit-settings";
}

const AGENDA_TASK: Task = {
  title: "Agenda de hoje",
  description: "Veja os atendimentos do dia",
  href: "/agenda",
  icon: CalendarDays,
};

const ORDERS_TASK: Task = {
  title: "Pedidos em aberto",
  description: "Acompanhe e avance os pedidos",
  href: ORDERS_PATH,
  icon: Package,
};

export const TASKS: Task[] = [
  {
    title: "Responder conversas",
    description: "Veja quem está esperando resposta",
    href: "/inbox?filter=waiting",
    icon: MessageSquareText,
  },
];

/** The tasks for this company, most useful first. */
export function tasksFor({ modules }: { managedAgent: boolean; modules: readonly AccountModule[] }): Task[] {
  return [
    ...(modules.includes("agenda") ? [AGENDA_TASK] : []),
    ...(modules.includes("orders") ? [ORDERS_TASK] : []),
    ...TASKS,
  ];
}
