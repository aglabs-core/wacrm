import { describe, expect, it } from "vitest";
import { TASKS, tasksFor } from "./tasks";

const titles = (tasks: { title: string }[]) => tasks.map((t) => t.title);

describe("tasksFor", () => {
  it("keeps the upstream shortcuts for a company without modules or managed agent", () => {
    expect(titles(tasksFor({ managedAgent: false, modules: [] }))).toEqual(titles(TASKS));
  });

  it("puts the company's modules first", () => {
    expect(titles(tasksFor({ managedAgent: false, modules: ["orders", "agenda"] })).slice(0, 2))
      .toEqual(["Agenda de hoje", "Pedidos em aberto"]);
  });

  it("does not offer a welcome flow when an AG LABS agent answers", () => {
    expect(titles(tasksFor({ managedAgent: true, modules: [] }))).not.toContain("Criar mensagem de boas-vindas");
  });
});
