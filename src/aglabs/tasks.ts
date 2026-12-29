// AG LABS: shortcuts in the assistant panel, only for what the person does
// on a screen. What Tom does himself is a request to him: tom-ideas.ts.
import { MessageSquareText, type LucideIcon } from "lucide-react";

export interface Task {
  title: string;
  description: string;
  href: string;
  icon: LucideIcon;
  permission?: "send-messages" | "edit-settings";
}

export const TASKS: Task[] = [
  {
    title: "Responder conversas",
    description: "Veja quem está esperando resposta",
    href: "/inbox?filter=waiting",
    icon: MessageSquareText,
  },
];
