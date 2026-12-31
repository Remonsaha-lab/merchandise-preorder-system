import { useEffect, useState } from "react";
import { api, money, notice, type Order } from "./api";
import "./refunds.css";
const labels = {
  REQUESTED: "Awaiting approval",
  PROCESSING: "Processing",
  REJECTED: "Declined",
  FAILED: "Failed",
  SUCCESS: "Refunded",
};
type Row = {
  id: string;
  status: keyof typeof labels;
  createdAt: string;
  reason: string;
  amount: number;
  decisionNote: string | null;
  providerRefundId: string | null;
  providerStatus: string | null;
};
type Review = Row & {
  provider: string;
  paymentId: string;
  customerName: string;
  orderNumber: string;
  paymentReviewRequired: boolean;
  items: { productName: string; size: string; quantity: number }[];
  approvedBy: { fullName: string } | null;
};
function Detail({ r }: { r: Row }) {
  return (
    <div className="refundDetail">
      <div className="between">
        <b>{labels[r.status]}</b>
        <strong>{money(r.amount)}</strong>
      </div>
      <small>{new Date(r.createdAt).toLocaleString("en-IN")}</small>
      <p>{r.reason}</p>
      {r.decisionNote && <p>Admin note · {r.decisionNote}</p>}
      {r.providerRefundId && (
        <small>Refund reference · {r.providerRefundId}</small>
      )}
    </div>
  );
}
export function RefundPanel({ order }: { order: Order }) {
  const [data, set] = useState<{ rows: Row[]; canRequest: boolean }>(),
    [open, toggle] = useState(false),
    [error, fail] = useState(""),
    [busy, lock] = useState(false);
  const [key] = useState(() => crypto.randomUUID());
  const path = "orders/" + order.id + "/refunds";
  useEffect(() => {
    let active = true;
    api<{ rows: Row[]; canRequest: boolean }>(path)
      .then((v) => {
        if (active) set(v);
      })
      .catch((e) => fail(notice(e)));
    return () => {
      active = false;
    };
  }, [order, path]);
  if (!error && !data?.canRequest && !data?.rows.length) return null;
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const reason = new FormData(e.currentTarget).get("reason");
    lock(true);
    fail("");
    try {
      await api(path, { reason, idempotencyKey: key });
      location.reload();
    } catch (e) {
      fail(notice(e));
      lock(false);
    }
  }
  return (
    <section className="panel refunds">
      <h2>Merchandise refund</h2>
      {order.paymentStatus === "REFUND_PENDING" && (
        <p>
          Pickup is paused while your request is being reviewed or processed.
        </p>
      )}
      {order.paymentStatus === "REFUNDED" && (
        <p>
          The full refund is confirmed. Your pickup pass is permanently
          disabled.
        </p>
      )}
      {data?.rows.map((r) => (
        <Detail r={r} key={r.id} />
      ))}
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {data?.canRequest &&
        (open ? (
          <form onSubmit={submit}>
            <p>
              Request a full refund before collection. This pauses pickup
              immediately. If declined or unsuccessful, eligible passes work
              again.
            </p>
            <label>
              Reason for refund
              <textarea
                name="reason"
                required
                minLength={5}
                maxLength={400}
                placeholder="Tell us why you need a refund"
              />
            </label>
            <div className="between">
              <button
                type="button"
                disabled={busy}
                onClick={() => toggle(false)}
              >
                Cancel
              </button>
              <button className="primary" disabled={busy}>
                Request {money(order.totalAmount)} refund
              </button>
            </div>
          </form>
        ) : (
          <button className="clear" onClick={() => toggle(true)}>
            Request full refund
          </button>
        ))}
    </section>
  );
}
export function RefundDesk() {
  const [data, set] = useState<{ mode: string; rows: Review[] }>(),
    [query, search] = useState(""),
    [tab, select] = useState("All"),
    [error, fail] = useState(""),
    [busy, lock] = useState(false);
  async function load() {
    set(await api<{ mode: string; rows: Review[] }>("admin/refunds"));
  }
  useEffect(() => {
    load().catch((e) => fail(notice(e)));
  }, []);
  async function act(r: Review, action: string, note = "") {
    if (busy) return;
    if (action === "reject" && note.length < 5) {
      alert("Give the customer a reason of at least five characters.");
      return;
    }
    const decision = ["approve", "reject"].includes(action);
    if (
      decision &&
      !confirm(
        (action === "approve" ? "Approve" : "Decline") +
          " the " +
          money(r.amount) +
          " refund for " +
          r.orderNumber +
          "?",
      )
    )
      return;
    lock(true);
    fail("");
    try {
      const result = await api<{ notice?: string }>(
        "admin/refunds/" + r.id + (decision ? "/decision" : "/check"),
        decision ? { decision: action, note } : { outcome: action },
      );
      await load();
      if (result.notice) fail(result.notice);
    } catch (e) {
      fail(notice(e));
    } finally {
      lock(false);
    }
  }
  const rows = data?.rows.filter(
    (r) =>
      (tab === "All" || labels[r.status] === tab) &&
      [r.customerName, r.paymentId, r.orderNumber, r.providerRefundId, r.id]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <div className="between">
        <h1>Refunds</h1>
        <button disabled={busy} onClick={() => location.reload()}>
          Refresh
        </button>
      </div>
      {data && (
        <p>
          {data.mode === "simulate"
            ? "Local simulation · Choose an outcome after approval."
            : "Gateway test mode · Approval submits to the original provider."}{" "}
          No real money moves.
        </p>
      )}
      <div className="sizes filters">
        {["All", ...Object.values(labels)].map((t) => (
          <button key={t} aria-pressed={t === tab} onClick={() => select(t)}>
            {t}
          </button>
        ))}
      </div>
      <input
        className="refundSearch"
        type="search"
        placeholder="Search by customer, order, payment or refund"
        aria-label="Search refunds"
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {rows && !rows.length && <p>No matching refunds.</p>}
      {rows?.map((r) => (
        <section key={r.id} className="panel refunds">
          <div className="between">
            <h2>{r.orderNumber}</h2>
            <b className="date">{r.provider}</b>
          </div>
          <p>
            {r.customerName} ·{" "}
            {r.items
              .map((i) => i.productName + " / " + i.size + " × " + i.quantity)
              .join(", ")}
          </p>
          <small>
            Payment · {r.paymentId}
            <br />
            Request · {r.id}
          </small>
          <Detail r={r} />
          {r.approvedBy && (
            <p>
              Approved by {r.approvedBy.fullName} · {r.providerStatus}
            </p>
          )}
          {r.paymentReviewRequired && (
            <p className="alert">
              Payment discrepancy. Review the gateway records before proceeding.
            </p>
          )}
          {r.status === "REQUESTED" && !r.paymentReviewRequired && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const action = (
                  (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement
                )?.value;
                if (action)
                  act(
                    r,
                    action,
                    String(new FormData(e.currentTarget).get("note")).trim(),
                  );
              }}
            >
              <label>
                Note to customer (required to decline)
                <textarea name="note" maxLength={400} />
              </label>
              <div className="between">
                <button disabled={busy} value="reject">
                  Decline
                </button>
                <button disabled={busy} className="primary" value="approve">
                  Approve refund
                </button>
              </div>
            </form>
          )}
          {r.status === "PROCESSING" &&
            (data?.mode === "simulate" ? (
              <div className="between">
                <button disabled={busy} onClick={() => act(r, "FAILED")}>
                  Simulate failure
                </button>
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() => act(r, "SUCCESS")}
                >
                  Simulate success
                </button>
              </div>
            ) : (
              <button disabled={busy} onClick={() => act(r, "check")}>
                Check gateway status
              </button>
            ))}
        </section>
      ))}
    </>
  );
}
