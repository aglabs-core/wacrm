import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

it("gives every migration a unique Supabase history version", () => {
  const files = readdirSync(resolve(process.cwd(), "supabase/migrations"))
    .filter((name) => name.endsWith(".sql"));
  expect(files.length).toBeGreaterThan(0);
  const byVersion = new Map<string, string[]>();
  for (const name of files) {
    const version = /^(\d+)_/.exec(name)?.[1];
    expect(version, `Missing numeric migration version: ${name}`).toBeDefined();
    const names = byVersion.get(version!) ?? [];
    names.push(name);
    byVersion.set(version!, names);
  }
  expect([...byVersion.values()].filter((names) => names.length > 1)).toEqual([]);
});
