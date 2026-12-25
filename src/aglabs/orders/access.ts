import { cache } from "react";
import { hasAccountModule, moduleSwitchedOn } from "@/aglabs/modules/account-modules";
import {
  type AccountContext,
  ForbiddenError,
  getCurrentAccount,
  requireRole,
  UnauthorizedError,
} from "@/lib/auth/account";

/** The server switch (TOMCRM_ORDERS_ENABLED), from the module registry. */
export function ordersEnabled(): boolean {
  return moduleSwitchedOn("orders");
}

export async function canReadOrders(account: AccountContext): Promise<boolean> {
  return ordersEnabled() && await hasAccountModule(account, "orders");
}

/**
 * Gate of the Pedidos write routes: switch on, agent role or above and the
 * company's grant. Null means "no Pedidos here" (answer 404).
 */
export async function requireOrders(): Promise<AccountContext | null> {
  if (!ordersEnabled()) return null;
  const account = await requireRole("agent");
  return (await hasAccountModule(account, "orders")) ? account : null;
}

type OrdersAccess = { status: "allowed"; account: AccountContext }
  | { status: "signed-out" | "unavailable" };

// Per request, reused by the page and its layout. Never a cache between users.
export const getOrdersAccess = cache(async (): Promise<OrdersAccess> => {
  if (!ordersEnabled()) return { status: "unavailable" };
  try {
    const account = await getCurrentAccount();
    return await canReadOrders(account) ? { status: "allowed", account } : { status: "unavailable" };
  } catch (error) {
    if (error instanceof UnauthorizedError) return { status: "signed-out" };
    if (error instanceof ForbiddenError) return { status: "unavailable" };
    throw error;
  }
});
