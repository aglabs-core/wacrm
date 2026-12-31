import { afterEach, describe, expect, it, vi } from "vitest";
import { sendOrderRequest } from "./request";

afterEach(() => vi.unstubAllGlobals());

describe("order request failures", () => {
  it("turns a dropped connection into a recoverable failed save", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await expect(sendOrderRequest("/api/aglabs/orders", "POST", {})).resolves.toEqual({ ok: false, data: {} });
  });
  it("preserves a conflict message so the editor asks for a reload", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: "Recarregue o pedido" }, { status: 409 })));
    await expect(sendOrderRequest("/api/aglabs/orders/id", "PATCH", {})).resolves.toEqual({ ok: false, data: { error: "Recarregue o pedido" } });
  });
  it("keeps an invalid upstream error response on the failure path", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("Gateway unavailable", { status: 502 })));
    await expect(sendOrderRequest("/api/aglabs/orders/id/changes/id", "POST", { approve: false })).resolves.toEqual({ ok: false, data: {} });
  });
  it("does not report a successful save for an HTML response with status 200", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>Unavailable</html>", { status: 200 })));
    await expect(sendOrderRequest("/api/aglabs/orders", "POST", {})).resolves.toEqual({ ok: false, data: {} });
  });
});
