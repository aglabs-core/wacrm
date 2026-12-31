/** Keep the editor and change review recoverable when the connection drops. */
export async function sendOrderRequest(url: string, method: "POST" | "PATCH", body: object) {
  try {
    const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = (await res.json()) as { error?: string; reference?: string; conversationId?: string | null };
    return { ok: res.ok, data };
  } catch {
    return { ok: false, data: {} as { error?: string; reference?: string; conversationId?: string | null } };
  }
}
