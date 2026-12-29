// AG LABS: what Tom can do, offered as one-click requests on Início and in
// his chat. Each prompt is something Tom finishes with his own tools (flow
// drafts, quick replies, the sales briefing, the Agenda answers); nothing is
// saved or sent without the user's click on the card he proposes.
//
// The ideas follow the company: with a managed agent (Bia, Jasmim…) the
// welcome menu is left out, because a flow that answers messages makes any
// AI stand down (auto-reply.ts), and a company with the Agenda gets its day
// first and one with Pedidos its orders, both answered by the CRM itself
// (agenda/tom.ts, orders/tom.ts).
import {
  BarChart3,
  CalendarDays,
  Megaphone,
  MessageSquareReply,
  ShoppingBag,
  Users,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import type { AccountModule } from "@/aglabs/modules/account-modules";

export interface TomIdea {
  /** Card and chip label. */
  title: string;
  detail: string;
  /** What is sent to Tom. */
  prompt: string;
  icon: LucideIcon;
}

const AGENDA_TODAY: TomIdea = {
  title: "Agenda de hoje",
  detail: "Quem está marcado e em que horário",
  prompt: "Agenda de hoje",
  icon: CalendarDays,
};

const ORDERS_TODAY: TomIdea = {
  title: "Pedidos de hoje",
  detail: "Quantos entraram, entregas e retiradas",
  prompt: "Quantos pedidos tivemos hoje?",
  icon: ShoppingBag,
};

const WELCOME_MENU: TomIdea = {
  title: "Montar um menu de boas-vindas",
  detail: "Com botões para os assuntos mais comuns",
  prompt: "Monte um menu de boas-vindas com botões para os assuntos mais comuns dos meus clientes.",
  icon: Workflow,
};

const FOLLOW_UPS: TomIdea = {
  title: "Quem retomar hoje",
  detail: "Negócios parados e quem parou de responder",
  prompt: "Quem eu preciso retomar hoje e o que devo mandar para cada um?",
  icon: Users,
};

const CAMPAIGN: TomIdea = {
  title: "Fazer uma campanha",
  detail: "Eu escrevo, monto e disparo ou agendo",
  prompt: "Quero fazer uma campanha.",
  icon: Megaphone,
};

const QUICK_REPLIES: TomIdea = {
  title: "Criar respostas rápidas",
  detail: "Para as perguntas que mais chegam",
  prompt: "Crie respostas rápidas para as perguntas que meus clientes mais fazem.",
  icon: MessageSquareReply,
};

const FUNNEL: TomIdea = {
  title: "Analisar o funil",
  detail: "Onde as vendas estão parando",
  prompt: "Como está o meu funil e onde estou perdendo vendas?",
  icon: BarChart3,
};

/** Every idea, for a company without a managed agent or modules. */
export const TOM_IDEAS: TomIdea[] = [WELCOME_MENU, FOLLOW_UPS, CAMPAIGN, QUICK_REPLIES, FUNNEL];

/** The ideas for this company, most useful first. */
export function tomIdeasFor({
  managedAgent,
  modules,
}: {
  managedAgent: boolean;
  modules: readonly AccountModule[];
}): TomIdea[] {
  return [
    modules.includes("agenda") && AGENDA_TODAY,
    modules.includes("orders") && ORDERS_TODAY,
    !managedAgent && WELCOME_MENU,
    FOLLOW_UPS,
    CAMPAIGN,
    QUICK_REPLIES,
    FUNNEL,
  ].filter((idea): idea is TomIdea => !!idea);
}
