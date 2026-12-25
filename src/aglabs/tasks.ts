// AG LABS: common tasks offered in the assistant panel. Each links to the
// screen that does it. They follow the company: its modules first (Agenda,
// Pedidos), and no welcome flow when an AG LABS agent answers, because a
// flow that replies to messages makes any AI stand down (auto-reply.ts).
import { CalendarDays, MessageSquareText, Package, Radio, Workflow, type LucideIcon } from "lucide-react";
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

const WELCOME_TASK: Task = {
  title: "Criar mensagem de boas-vindas",
  description: "Um fluxo que recebe quem chega",
  href: "/flows",
  icon: Workflow,
  permission: "send-messages",
};

export const TASKS: Task[] = [
  {
    title: "Responder conversas",
    description: "Veja quem está esperando resposta",
    href: "/inbox?filter=waiting",
    icon: MessageSquareText,
  },
  WELCOME_TASK,
  {
    title: "Fazer uma campanha",
    description: "Envie uma mensagem para uma lista",
    href: "/broadcasts/new",
    icon: Radio,
    permission: "send-messages",
  },
];

/** The tasks for this company, most useful first. */
export function tasksFor({ managedAgent, modules }: { managedAgent: boolean; modules: readonly AccountModule[] }): Task[] {
  return [
    ...(modules.includes("agenda") ? [AGENDA_TASK] : []),
    ...(modules.includes("orders") ? [ORDERS_TASK] : []),
    ...TASKS.filter((task) => !(managedAgent && task === WELCOME_TASK)),
  ];
}
