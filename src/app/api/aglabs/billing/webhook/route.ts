import { notify, ready, signed } from '@/aglabs/billing/provider';
export async function POST(req: Request) {
  if (!ready()) return new Response(null, { status: 503 });
  const query = new URL(req.url).searchParams;
  const id = query.get('data.id') ?? '';
  if (!signed(req, id)) return new Response(null, { status: 401 });
  try {
    const body = await req.json();
    if (String(body.data?.id) !== id || !body.live_mode)
      return new Response(null, { status: 200 });
    await notify(body.type, id);
    return new Response(null, { status: 200 });
  } catch {
    console.error('[tom-billing] Falha ao reconciliar evento do Mercado Pago');
    return new Response(null, { status: 503 });
  }
}
