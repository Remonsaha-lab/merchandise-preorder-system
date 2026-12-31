import { RefundPanel } from "./Refunds";
import { Receipt } from "./Collection";
import { Payment } from "./Payment";
import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Store, Clock3, ChevronRight } from "lucide-react";
import {
  api,
  notice,
  money,
  type Cart,
  type Order,
  type Item,
  type User,
  Failure,
} from "./api";
import { Contact } from "./Account";
export function Summary({ items, total }: { items: Item[]; total: number }) {
  return (
    <>
      <h2>Order summary</h2>
      {items.map((i, k) => (
        <div className="line between" key={k}>
          <div>
            <b>{i.productName}</b>
            <p>
              {i.color} · {i.size} × {i.quantity}
            </p>
          </div>
          <b>{money(i.unitPrice * i.quantity)}</b>
        </div>
      ))}
      <div className="between">
        Event pickup<b>Free</b>
      </div>
      <div className="between total">
        <h2>Total</h2>
        <strong>{money(total)}</strong>
      </div>
    </>
  );
}
export function Checkout({ user, cart }: { user: User; cart?: Cart }) {
  const [preview, set] = useState<Cart>(),
    [error, fail] = useState(""),
    [busy, lock] = useState(false);
  const [key] = useState(() => crypto.randomUUID());
  useEffect(() => {
    api<Cart>("checkout/preview")
      .then(set)
      .catch((e) => fail(notice(e)));
  }, []);
  if (!preview)
    return (
      <div className="panel">
        {error || "Checking your bag…"} <Link to="/cart">Review bag</Link>
      </div>
    );
  const changed =
    preview.cartId !== cart?.cartId ||
    preview.cartVersion !== cart.cartVersion ||
    preview.quote !== cart.quote;
  async function place(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || !preview) return;
    const customer = Object.fromEntries(new FormData(e.currentTarget));
    lock(true);
    fail("");
    try {
      const order = await api<Order>("orders", {
        cartId: preview.cartId,
        cartVersion: preview.cartVersion,
        expectedTotal: preview.totalAmount,
        quote: preview.quote,
        customer,
        termsAccepted: true,
        checkoutKey: key,
      });
      location.replace("/payment/" + order.id);
    } catch (err) {
      fail(notice(err));
      lock(false);
      if (err instanceof Failure && err.status === 401)
        location.assign("/login");
    }
  }
  return (
    <>
      <h1>Checkout</h1>
      <p>
        <Link to="/cart">Shopping bag</Link>　/　Checkout　/　Payment
      </p>
      <form className="split" onSubmit={place}>
        <div className="panel">
          <h2>Customer details</h2>
          <Contact user={user} />
          <label>
            College or organisation (optional)
            <input name="collegeName" maxLength={150} />
          </label>
          <label>
            Registration ID (optional)
            <input name="registrationId" maxLength={80} />
          </label>
          <footer>
            <Store />
            <div>
              <b>Event pickup</b>
              <p>
                Collect at the merchandise counter after payment. Event entry is
                free.
              </p>
            </div>
          </footer>
        </div>
        <div className="panel">
          <Summary items={preview.items} total={preview.totalAmount} />
          {changed && (
            <p className="alert">
              Your bag or prices changed. Review this updated summary.
            </p>
          )}
          <label className="check">
            <input type="checkbox" required />I understand this is a merchandise
            pre-order. Payment is required to confirm it.
          </label>
          <p>
            Next, choose a test payment gateway. No real money will be charged.
          </p>
          {error && (
            <p className="alert" role="alert">
              {error}{" "}
              <button type="button" onClick={() => location.reload()}>
                Refresh summary
              </button>
            </p>
          )}
          <button className="primary" disabled={busy}>
            {busy ? "Placing order…" : "Place order & continue"}
            <ChevronRight />
          </button>
        </div>
      </form>
    </>
  );
}
const date = (s: string) =>
  new Date(s).toLocaleString("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
  });
const status = (o: Order) =>
  o.paymentReviewRequired
    ? "Payment review"
    : o.paymentStatus === "EXPIRED"
      ? "Expired"
      : o.paymentStatus === "REFUNDED"
        ? "Refunded"
        : o.paymentStatus === "REFUND_PENDING"
          ? "Refund pending"
          : o.orderStatus === "CANCELLED"
            ? "Cancelled"
            : o.orderStatus === "COMPLETED"
              ? "Collected"
              : o.paymentStatus === "PENDING"
                ? "Payment pending"
                : o.paymentStatus.charAt(0) +
                  o.paymentStatus.slice(1).replaceAll("_", " ").toLowerCase();
export function Orders() {
  const { pathname: path } = useLocation();
  const id = path.split("/")[2];
  const [rows, set] = useState<Order[]>(),
    [error, fail] = useState(""),
    [filter, select] = useState("All orders");
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const result = id
          ? [await api<Order>("orders/" + id)]
          : await api<Order[]>("orders");
        if (active) set(result);
      } catch (e) {
        if (active) fail(notice(e));
      }
    }
    load();
    const timer = setInterval(load, id ? 12000 : 60000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [id]);
  if (!rows)
    return (
      <div className="panel">
        {error || "Loading orders…"} <Link to="/">Storefront</Link>
      </div>
    );
  if (!id) {
    const choices = ["All orders", ...new Set(rows.map(status))];
    const filtered = rows.filter(
      (o) => filter === choices[0] || status(o) === filter,
    );
    return (
      <>
        <div className="between">
          <h1>My orders</h1>
          <Link to="/profile">My profile</Link>
        </div>
        <div className="sizes filters">
          {choices.map((c) => (
            <button
              key={c}
              aria-pressed={filter === c}
              onClick={() => select(c)}
            >
              {c}
            </button>
          ))}
        </div>
        {!filtered.length && (
          <p>
            No orders to show. <Link to="/">Browse merchandise</Link>
          </p>
        )}
        {filtered.map((o) => (
          <Link className="panel history" to={"/orders/" + o.id} key={o.id}>
            <div>
              <h2>{o.orderNumber}</h2>
              <p>
                {date(o.createdAt)} ·{" "}
                {o.items
                  .map((i) => i.productName + " × " + i.quantity)
                  .join(", ")}
              </p>
            </div>
            <b className="date">{status(o)}</b>
            <strong>{money(o.totalAmount)}</strong>
            <ChevronRight />
          </Link>
        ))}
      </>
    );
  }
  const o = rows[0],
    pending =
      !o.paymentReviewRequired &&
      o.orderStatus === "OPEN" &&
      ["FAILED", "PENDING"].includes(o.paymentStatus);
  if (path.startsWith("/payment/")) return <Payment order={o} />;
  const receipt =
    ["PAID", "REFUND_PENDING", "REFUNDED"].includes(o.paymentStatus) &&
    o.gatewayOrders.some((g) => ["test", "simulate"].includes(g.environment));
  async function cancel() {
    if (!confirm("Cancel this unpaid pre-order?")) return;
    try {
      await api("orders/" + id + "/cancel", {});
      location.replace("/orders/" + id);
    } catch (e) {
      fail(notice(e));
    }
  }
  return (
    <>
      <Link to="/orders">← My orders</Link>
      <div className="split">
        <div>
          <div className="panel">
            <div className="date">
              <Clock3 />
              {status(o)}
            </div>
            <h2>{o.orderNumber}</h2>
            <p>Placed {date(o.createdAt)}</p>
            {pending && <p>Payment window ends {date(o.paymentExpiresAt)}.</p>}
            {o.gatewayOrders.length > 0 && (
              <p>
                {o.gatewayOrders[0].provider} ·{" "}
                {o.gatewayOrders[0].environment === "simulate"
                  ? "Local simulation"
                  : "Test mode"}
              </p>
            )}
            {(pending || o.gatewayOrders.length > 0) && (
              <Link className="primary" to={"/payment/" + id}>
                {pending
                  ? o.paymentStatus === "FAILED"
                    ? "Retry payment"
                    : "Continue payment"
                  : "View payment history"}
              </Link>
            )}
            {pending && !o.gatewayOrders.length && (
              <button className="clear" onClick={cancel}>
                Cancel unpaid order
              </button>
            )}
            {error && <p className="alert">{error}</p>}
            <footer>
              <Store />
              <div>
                <b>Event pickup</b>
                <p>
                  {o.customerName}
                  <br />
                  {o.customerEmail}
                  <br />
                  {o.customerPhone}
                </p>
              </div>
            </footer>
          </div>
          {receipt && (
            <div className="panel" style={{ marginTop: 18 }}>
              <Summary items={o.items} total={o.totalAmount} />
            </div>
          )}
          {receipt && <RefundPanel order={o} />}
        </div>
        {receipt ? (
          <Receipt key={o.paymentStatus} order={o} />
        ) : (
          <div className="panel">
            <Summary items={o.items} total={o.totalAmount} />
            <Link to="/" className="primary">
              Continue shopping
            </Link>
          </div>
        )}
      </div>
    </>
  );
}
