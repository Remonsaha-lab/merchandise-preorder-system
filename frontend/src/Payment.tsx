import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  CheckCircle2,
  ShieldCheck,
  Timer,
  RefreshCw,
  ArrowRight,
  CircleAlert,
} from "lucide-react";
import { api, notice, money, type Order } from "./api";
import { Summary } from "./Orders";
import "./payment.css";

type Provider = "RAZORPAY" | "CASHFREE";
const names = { RAZORPAY: "Razorpay", CASHFREE: "Cashfree" };
type Attempt = {
  providerPaymentId: string;
  status: string;
  amount: number;
  paymentMethod: string;
  createdAt: string;
  isDuplicate: boolean;
};
type State = {
  mode: string;
  environment?: string;
  providers: Provider[];
  provider?: Provider;
  status: string;
  creation?: string;
  review: boolean;
  orderStatus: string;
  attempts: Attempt[];
};
type Session = {
  mode: string;
  provider: Provider;
  remote: string;
  key?: string;
  session?: string;
  amount: number;
};
declare global {
  interface Window {
    Razorpay: new (options: Record<string, unknown>) => { open: () => void };
    Cashfree: (options: { mode: "sandbox" }) => {
      checkout: (options: {
        paymentSessionId: string;
        redirectTarget: "_modal";
      }) => Promise<unknown>;
    };
  }
}
async function sdk(p: Provider) {
  if (
    p === "RAZORPAY"
      ? typeof window.Razorpay === "function"
      : typeof window.Cashfree === "function"
  )
    return;
  await new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src =
      p === "RAZORPAY"
        ? "https://checkout.razorpay.com/v1/checkout.js"
        : "https://sdk.cashfree.com/js/v3/cashfree.js";
    script.onload = () => resolve();
    script.onerror = () => reject(Error("Checkout unavailable"));
    document.head.appendChild(script);
  });
}
async function hosted(s: Session, o: Order) {
  await sdk(s.provider);
  if (s.provider === "CASHFREE") {
    await window
      .Cashfree({ mode: "sandbox" })
      .checkout({ paymentSessionId: s.session!, redirectTarget: "_modal" });
    await api("payments/cashfree/verify", { orderId: o.id });
  } else {
    await new Promise<void>((resolve, reject) => {
      const checkout = new window.Razorpay({
        key: s.key,
        order_id: s.remote,
        amount: s.amount,
        currency: "INR",
        name: "Campus Supply",
        description: o.orderNumber,
        theme: { color: "#008c90" },
        prefill: {
          name: o.customerName,
          email: o.customerEmail,
          contact: o.customerPhone,
        },
        handler: (result: Record<string, string>) =>
          api("payments/razorpay/verify", { ...result, orderId: o.id }).then(
            () => resolve(),
            reject,
          ),
        modal: { ondismiss: () => resolve() },
      });
      checkout.open();
    });
  }
}
const stamp = (s: string) =>
  new Date(s).toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
  });
export function Payment({ order: o }: { order: Order }) {
  const [state, save] = useState<State>(),
    [choice, pick] = useState<Provider>(),
    [busy, lock] = useState(false),
    [error, fail] = useState("");
  const [method, select] = useState("UPI"),
    [showDemo, demo] = useState(false),
    [now, tick] = useState(Date.now());
  const [checking, wait] = useState(false);
  const [key] = useState(() => crypto.randomUUID());
  const orderId = o.id;
  async function load() {
    const s = await api<State>("payments/" + orderId + "/status");
    save(s);
    if (s.status === "PAID" || s.status === "FAILED" || s.review) wait(false);
    return s;
  }
  async function refresh() {
    try {
      await api("payments/refresh", { orderId });
      fail("");
    } catch (e) {
      fail(notice(e));
    }
    await load().catch((e) => fail(notice(e)));
  }
  useEffect(() => {
    load()
      .then((s) => {
        if (s.provider && s.mode === "test" && s.orderStatus === "OPEN")
          refresh();
      })
      .catch((e) => fail(notice(e)));
    const timer = setInterval(() => tick(Date.now()), 1000);
    const poll = setInterval(() => {
      if (document.visibilityState === "visible") load().catch(() => {});
    }, 5000);
    const recheck = setInterval(() => {
      if (document.visibilityState === "visible" && checking) refresh();
    }, 15000);
    return () => {
      clearInterval(timer);
      clearInterval(poll);
      clearInterval(recheck);
    };
  }, [orderId, checking]);
  if (!state)
    return (
      <div className="panel">
        {error || "Loading payment options…"}{" "}
        <Link to="/orders">My orders</Link>
      </div>
    );
  const p = state.provider || choice || state.providers[0];
  const sim = state.mode === "simulate";
  const remaining = Math.max(
    0,
    Math.ceil((Date.parse(o.paymentExpiresAt) - now) / 1000),
  );
  const pending = state.attempts.some((a) =>
    ["AUTHORIZED", "PENDING", "INITIATED"].includes(a.status),
  );
  const waiting =
    checking || ["CREATING", "UNCERTAIN"].includes(state.creation || "");
  const paid = state.status === "PAID";
  const closed = !remaining || state.orderStatus !== "OPEN";
  const blocked =
    state.review || (!!state.environment && state.environment !== state.mode);
  const refund = state.status.startsWith("REFUND");
  const title = blocked
    ? "Payment review"
    : refund
      ? state.status === "REFUNDED"
        ? "Refunded"
        : "Refund in progress"
      : paid
        ? "Payment successful"
        : closed
          ? "Payment window closed"
          : pending || waiting
            ? "Verifying payment"
            : state.status === "FAILED"
              ? "Payment unsuccessful"
              : "Complete payment";
  async function start() {
    if (busy) return;
    lock(true);
    fail("");
    try {
      const s = await api<Session>("payments/initiate", {
        orderId,
        provider: p,
        idempotencyKey: key,
      });
      if (s.mode === "simulate") demo(true);
      else {
        await hosted(s, o);
        wait(true);
        await refresh();
        setTimeout(() => wait(false), 30000);
      }
    } catch (e) {
      fail(notice(e));
    } finally {
      await load().catch((e) => fail(notice(e)));
      lock(false);
    }
  }
  async function simulate(outcome: string) {
    lock(true);
    fail("");
    try {
      await api("payments/simulate", { orderId, outcome, method });
      demo(false);
      await load();
    } catch (e) {
      fail(notice(e));
    } finally {
      lock(false);
    }
  }
  return (
    <>
      <Link to="/orders">← My orders</Link>
      <div className="between payHeading">
        <h1>{title}</h1>
        {!paid && !closed && (
          <span className="date">
            <Timer /> {Math.floor(remaining / 60)}:
            {String(remaining % 60).padStart(2, "0")} left
          </span>
        )}
      </div>
      <p>
        {o.orderNumber} · {o.customerName}
      </p>
      <div className="split">
        <div>
          <div className="panel payPanel">
            <div className="between">
              <h2>
                {paid
                  ? "Payment details"
                  : state.provider
                    ? names[state.provider]
                    : "Select payment gateway"}
              </h2>
              <small>{sim ? "LOCAL SIMULATION" : "TEST MODE"}</small>
            </div>
            {blocked ? (
              <p className="alert">
                Please contact the organiser before trying another payment. This
                transaction requires review.
              </p>
            ) : refund ? (
              <Link to={"/orders/" + orderId}>View refund details</Link>
            ) : paid ? (
              <>
                <CheckCircle2 className="successIcon" />
                <h2>{money(o.totalAmount)} verified</h2>
                <p>
                  Your test pre-order is confirmed. No real money was charged.
                </p>
                <Link to={"/orders/" + orderId}>
                  Receipt & pickup QR <ArrowRight />
                </Link>
              </>
            ) : closed ? (
              <p>
                Do not pay again if you were debited. Check your order history
                or contact the organiser.
              </p>
            ) : !state.providers.includes(p) ? (
              <p className="alert">
                No matching sandbox credentials configured. Contact the
                organiser.
              </p>
            ) : waiting ? (
              <p>We are checking the gateway order. Please do not pay again.</p>
            ) : pending || (sim && showDemo) ? (
              <>
                {pending && (
                  <p className="alert">
                    Confirmation pending. Please do not start another payment.
                  </p>
                )}
                {sim && (
                  <div className="demo">
                    <h2>Simulate a test result</h2>
                    {!pending && (
                      <div className="sizes">
                        {["UPI", "CARD", "NETBANKING"].map((m) => (
                          <button
                            key={m}
                            aria-pressed={method === m}
                            onClick={() => select(m)}
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                    )}
                    <p>
                      This runs locally without contacting {names[p]}. No bank
                      details needed.
                    </p>
                    <div className="sizes">
                      {(pending
                        ? ["SUCCESS", "FAILED"]
                        : ["SUCCESS", "FAILED", "PENDING", "CANCELLED"]
                      ).map((x) => (
                        <button
                          key={x}
                          disabled={busy}
                          onClick={() => simulate(x)}
                        >
                          {x === "SUCCESS"
                            ? "Success"
                            : x === "FAILED"
                              ? "Failure"
                              : x === "PENDING"
                                ? "Pending"
                                : "Cancel"}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <>
                {state.status === "FAILED" && (
                  <p className="alert">
                    <CircleAlert /> Your last attempt did not complete. Retry on
                    the same order.
                  </p>
                )}
                {state.providers
                  .filter((g) => !state.provider || g === state.provider)
                  .map((g) => (
                    <button
                      className="provider"
                      key={g}
                      aria-pressed={g === p}
                      onClick={() => pick(g)}
                    >
                      <span className={"logo " + g}>{g[0]}</span>
                      <div>
                        <h2>{names[g]}</h2>
                        <p>UPI · Cards · Net banking</p>
                      </div>
                      <span className="radio" />
                    </button>
                  ))}
                <button className="primary" disabled={busy} onClick={start}>
                  {busy
                    ? "Checking gateway…"
                    : (sim
                        ? "Simulate "
                        : state.status === "FAILED"
                          ? "Retry "
                          : "Pay ") + money(o.totalAmount)}
                  <ArrowRight />
                </button>
                <p className="row">
                  <ShieldCheck />
                  {sim
                    ? "Local practice checkout. No real charges."
                    : "Hosted sandbox checkout. Use test details only."}
                </p>
              </>
            )}
            {state.provider && !sim && !paid && !refund && !blocked && (
              <button className="clear" disabled={busy} onClick={refresh}>
                <RefreshCw />
                Check payment status
              </button>
            )}
            {error && (
              <p role="alert" className="alert">
                {error}
              </p>
            )}
          </div>
          {!!state.attempts.length && (
            <div className="panel attempts">
              <h2>Payment history</h2>
              {state.attempts.map((a) => (
                <div className="between" key={a.providerPaymentId}>
                  <div>
                    <b>
                      {state.provider && names[state.provider]} ·{" "}
                      {a.paymentMethod}
                    </b>
                    <p>
                      {a.providerPaymentId} · {stamp(a.createdAt)}
                    </p>
                  </div>
                  <div>
                    <b>{money(a.amount)}</b>
                    <p>{a.isDuplicate ? "Review" : a.status}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="panel">
          <Summary items={o.items} total={o.totalAmount} />
          <Link to="/">Continue shopping</Link>
        </div>
      </div>
    </>
  );
}
