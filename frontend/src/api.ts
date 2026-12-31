export class Failure extends Error {
  constructor(
    public status: number,
    msg: string,
    public retryAfter = 0,
  ) {
    super(msg);
  }
}
export async function api<T>(
  path: string,
  body?: unknown,
  method = body ? "POST" : "GET",
): Promise<T> {
  const res = await fetch("/api/" + path, {
    method,
    headers: { "Content-Type": "application/json", "X-Campus": "1" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok)
    throw new Failure(
      res.status,
      data.error || "Please try again.",
      Number(res.headers.get("Retry-After")) || 0,
    );
  return data;
}
export type User = {
  role: "VOLUNTEER" | "ADMIN" | "CUSTOMER";
  id: string;
  fullName: string;
  email: string;
  phone: string;
};
export type Item = {
  productName: string;
  size: string;
  color: string;
  quantity: number;
  unitPrice: number;
};
export type Cart = {
  cartId: string;
  campaignId: string;
  cartVersion: number;
  items: (Item & { variantId: string; available: boolean })[];
  totalAmount: number;
  quote: string;
  canCheckout: boolean;
  skipped?: number;
};
export type Order = {
  id: string;
  orderNumber: string;
  orderStatus: string;
  paymentStatus: string;
  paymentReviewRequired: boolean;
  gatewayOrders: { provider: string; environment: string }[];
  totalAmount: number;
  items: Item[];
  createdAt: string;
  paymentExpiresAt: string;
  customerName: string;
  customerPhone: string;
  customerEmail: string;
};
export const money = (n: number) => "₹" + (n / 100).toLocaleString("en-IN");
export function notice(error: unknown) {
  return error instanceof Failure
    ? error.message
    : "Connection interrupted. Please try again.";
}
