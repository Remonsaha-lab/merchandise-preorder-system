import { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import { Download, RotateCw, ChevronRight } from "lucide-react";
import { api, money, notice } from "./api";
import "./reports.css";

type Metrics = {
  orders: number;
  paid: number;
  gross: number;
  refunds: number;
  net: number;
  units: number;
  collected: number;
  held: number;
  failed: number;
  review: number;
  extra: number;
};
type Row = {
  id: string;
  number: string;
  day: string;
  campaign: string;
  provider: string;
  remote: string | null;
  status: string;
  creation: string;
  pickup?: string;
  expected: number;
  gross: number;
  refunds: number;
  extra: number;
  review: boolean;
  issues: { type: string; description: string }[];
  attempts: {
    providerPaymentId: string;
    paymentMethod: string;
    amount: number;
    status: string;
    accepted: boolean;
    refunds: { providerRefundId: string; status: string; amount: number }[];
  }[];
  history: {
    createdAt: string;
    user: { fullName: string };
    metadata: { note?: string; result?: string };
  }[];
};
type Data = {
  mode: string;
  totals: Metrics;
  campaigns: { id: string; name: string }[];
  daily: Record<string, Metrics>;
  methods: Record<string, Metrics>;
  gateways: Record<string, Metrics>;
  products: {
    name: string;
    color: string;
    size: string;
    ordered: number;
    returned: number;
    units: number;
    collected: number;
    held: number;
    net: number;
  }[];
  rows: Row[];
};
type Cell = string | number;
const pretty = (s: string) =>
  s
    .replaceAll("_", " ")
    .toLowerCase()
    .replace(/^./, (x) => x.toUpperCase());
function csv(name: string, rows: Cell[][]) {
  const escape = (cell: Cell) => {
    let s = String(cell);
    if (typeof cell === "string" && /^\s*[=+@-]/.test(s)) s = "'" + s;
    return '"' + s.replaceAll('"', '""') + '"';
  };
  const blob = new Blob(
    ["\ufeff" + rows.map((r) => r.map(escape).join(",")).join("\r\n")],
    { type: "text/csv;charset=utf-8" },
  );
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name + ".csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
const rupees = (n: number) => (n / 100).toFixed(2);
function Table({
  title,
  headers,
  rows,
  mode,
}: {
  title: string;
  headers: string[];
  rows: Cell[][];
  mode: string;
}) {
  return (
    <section className="panel">
      <div className="between">
        <h2>{title}</h2>
        <button
          disabled={!rows.length}
          onClick={() => csv(mode + "-" + title, [headers, ...rows])}
        >
          <Download size={16} /> CSV
        </button>
      </div>
      {rows.length ? (
        <div className="scrollReport">
          <table>
            <thead>
              <tr>
                {headers.map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i}>
                  {row.map((c, j) => (
                    <td key={j}>
                      {headers[j].includes("₹")
                        ? money(Math.round(Number(c) * 100))
                        : c}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>No sales in this selection.</p>
      )}
    </section>
  );
}
const tabs = ["Overview", "Merchandise", "Reconciliation"];
export function Reports() {
  const [data, set] = useState<Data>(),
    [tab, select] = useState(tabs[0]),
    [filters, filter] = useState(""),
    [search, find] = useState(""),
    [state, choose] = useState("All"),
    [open, expand] = useState(""),
    [busy, lock] = useState(false),
    [error, fail] = useState(""),
    [msg, say] = useState(""),
    [checked, mark] = useState<string[]>([]),
    [batch, progress] = useState(""),
    [limit, more] = useState(20);
  async function load(query: string, action?: string, body?: object) {
    lock(true);
    fail("");
    say("");
    progress("");
    try {
      if (action) {
        const r = await api<{ result?: string }>(
          "admin/reports/" + open + "/" + action,
          body ?? {},
        );
        say(r.result ?? "Review note saved");
      }
      const result = await api<Data>("admin/reports?" + query);
      set(result);
      filter(query);
      if (!action) {
        mark([]);
        expand("");
        more(20);
      }
    } catch (e) {
      fail(notice(e));
    } finally {
      lock(false);
    }
  }
  useEffect(() => {
    load("");
  }, []);
  if (!data)
    return (
      <div className="panel">
        {error || "Loading sales…"}{" "}
        {error && <button onClick={() => load("")}>Retry</button>}
      </div>
    );
  const { totals: t, mode } = data;
  const sim = mode === "simulate";
  const rows = data.rows.filter(
    (r) =>
      (state === "All" ||
        (state === "Review" ? r.review : r.status === state)) &&
      [r.number, r.remote, ...r.attempts.map((a) => a.providerPaymentId)]
        .join(" ")
        .toLowerCase()
        .includes(search.toLowerCase().trim()),
  );
  const selected = rows.filter((r) => checked.includes(r.id));
  async function runBatch() {
    if (busy || !selected.length) return;
    lock(true);
    const errors: string[] = [];
    let review = 0;
    for (const [i, row] of selected.entries()) {
      progress("Checking " + (i + 1) + " of " + selected.length);
      try {
        const result = await api<{ result: string }>(
          "admin/reports/" + row.id + "/reconcile",
          {},
        );
        if (["Review required", "Differences"].includes(result.result))
          review++;
      } catch {
        errors.push(row.number);
      }
    }
    await load(filters);
    progress(
      selected.length -
        errors.length +
        " checked · " +
        review +
        " need attention" +
        (errors.length ? " · Could not check " + errors.join(", ") : ""),
    );
  }
  function breakdown(
    title: string,
    field: string,
    values: Record<string, Metrics>,
  ) {
    return (
      <Table
        mode={mode}
        title={title}
        headers={[
          field,
          "Paid orders",
          "Units",
          "Gross ₹",
          "Refunds ₹",
          "Net ₹",
        ]}
        rows={Object.entries(values).map(([k, m]) => [
          k,
          m.paid,
          m.units,
          rupees(m.gross),
          rupees(m.refunds),
          rupees(m.net),
        ])}
      />
    );
  }
  function exportRows() {
    csv(mode + "-orders", [
      [
        "Order",
        "Date IST",
        "Campaign",
        "Gateway",
        "Reference",
        "Status",
        "Expected INR",
        "Gross INR",
        "Refunds INR",
        "Net INR",
        "Unallocated INR",
        "Pickup",
        "Review",
        "Payment IDs",
        "Last check",
      ],
      ...rows.map((r) => [
        r.number,
        r.day,
        r.campaign,
        r.provider,
        r.remote ?? "",
        r.status,
        rupees(r.expected),
        rupees(r.gross),
        rupees(r.refunds),
        rupees(r.gross - r.refunds),
        rupees(r.extra),
        r.pickup ?? "",
        r.review ? "Yes" : "No",
        r.attempts.map((a) => a.providerPaymentId).join(" | "),
        r.history.find((h) => h.metadata.result)?.metadata.result ?? "",
      ]),
    ]);
  }
  return (
    <div className="reportPage">
      <div className="between">
        <div>
          <small>
            ADMINISTRATION　/　{sim ? "LOCAL SIMULATION" : "GATEWAY TEST"}
          </small>
          <h1>Sales & payments</h1>
        </div>
        <Link to="/refunds">
          Manage refunds <ChevronRight size={16} />
        </Link>
      </div>
      <p>
        Merchandise orders with a gateway checkout · Order date in India ·
        Refunds shown against the original sale
      </p>
      <form
        className="reportFilters"
        onSubmit={(e) => {
          e.preventDefault();
          const q = new URLSearchParams();
          new FormData(e.currentTarget).forEach((v, k) => {
            if (v) q.set(k, String(v));
          });
          load(q.toString());
        }}
      >
        <label>
          From
          <input name="from" type="date" />
        </label>
        <label>
          Through
          <input name="to" type="date" />
        </label>
        <label>
          Campaign
          <select name="campaign">
            <option value="">All campaigns</option>
            {data.campaigns.map((c) => (
              <option value={c.id} key={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Gateway
          <select name="provider">
            <option value="">All gateways</option>
            <option value="RAZORPAY">Razorpay</option>
            <option value="CASHFREE">Cashfree</option>
          </select>
        </label>
        <button className="primary" disabled={busy}>
          <RotateCw size={16} /> Apply & refresh
        </button>
      </form>
      {error && (
        <p className="alert" role="alert">
          {error} Showing the last successful report.
        </p>
      )}
      <div className="metrics">
        {[
          ["Net sales", money(t.net), t.units + " net units"],
          ["Gross sales", money(t.gross), t.paid + " paid orders"],
          ["Refunds", money(t.refunds), "Confirmed only"],
          ["Collected", String(t.collected), t.held + " units on hold"],
        ].map(([label, n, sub]) => (
          <div key={label}>
            <span>{label}</span>
            <b>{n}</b>
            <small>{sub}</small>
          </div>
        ))}
      </div>
      <div className="sizes filters">
        {tabs.map((x) => (
          <button key={x} aria-pressed={tab === x} onClick={() => select(x)}>
            {x}
            {x === tabs[2] && t.review ? " (" + t.review + ")" : ""}
          </button>
        ))}
      </div>
      {tab === tabs[0] ? (
        <>
          <section className="panel">
            <div className="between">
              <h2>Payment activity</h2>
              <button onClick={() => select(tabs[2])}>
                View ledger <ChevronRight size={16} />
              </button>
            </div>
            <p>
              {t.orders} checkouts · {t.failed} failed attempts · {t.review}{" "}
              orders to review · {money(t.extra)} unallocated
            </p>
            {Object.entries(data.gateways).map(([k, m]) => (
              <div key={k}>
                <div className="between">
                  <b>{pretty(k)}</b>
                  <b>{money(m.net)} net</b>
                </div>
                <div className="meter">
                  <i
                    style={{ width: (t.net ? (100 * m.net) / t.net : 0) + "%" }}
                  />
                </div>
              </div>
            ))}
          </section>
          {breakdown("Gateway sales", "Gateway", data.gateways)}
          {breakdown("Payment methods", "Method", data.methods)}
          {breakdown("Daily sales", "Order date", data.daily)}
        </>
      ) : tab === tabs[1] ? (
        <>
          <p>
            Net units exclude completed refunds. Held units include pending
            refunds and payment reviews.
          </p>
          <Table
            mode={mode}
            title="Merchandise by size"
            headers={[
              "Product",
              "Colour",
              "Size",
              "Paid",
              "Refunded",
              "Net units",
              "Collected",
              "Held",
              "Awaiting pickup",
              "Net ₹",
            ]}
            rows={data.products.map((p) => [
              p.name,
              p.color,
              p.size,
              p.ordered,
              p.returned,
              p.units,
              p.collected,
              p.held,
              p.units - p.collected - p.held,
              rupees(p.net),
            ])}
          />
        </>
      ) : (
        <section className="panel">
          <div className="between">
            <h2>Order ledger · {rows.length}</h2>
            <button disabled={!rows.length} onClick={exportRows}>
              <Download size={16} /> Orders CSV
            </button>
          </div>
          <p>
            {sim
              ? "Local checks compare stored records only."
              : "Reconcile fetches gateway attempts and imports missing payment events."}{" "}
            Review notes never release pickup holds.
          </p>
          <div className="reportSearch">
            <input
              aria-label="Search orders"
              placeholder="Order or payment reference"
              value={search}
              onChange={(e) => {
                mark([]);
                find(e.target.value);
              }}
            />
            <select
              aria-label="Payment status"
              value={state}
              onChange={(e) => {
                mark([]);
                choose(e.target.value);
              }}
            >
              {[
                "All",
                "Review",
                ...new Set(data.rows.map((r) => r.status)),
              ].map((s) => (
                <option key={s} value={s}>
                  {pretty(s)}
                </option>
              ))}
            </select>
          </div>
          <div className="between">
            <button disabled={busy || !selected.length} onClick={runBatch}>
              {sim ? "Check selected" : "Reconcile selected"} ({selected.length}
              /10)
            </button>
            <button disabled={busy} onClick={() => mark([])}>
              Clear selection
            </button>
          </div>
          {batch && <p role="status">{batch}</p>}
          {!rows.length && <p>No matching orders.</p>}
          {rows.slice(0, limit).map((r) => (
            <div key={r.id} className="ledgerRow">
              <div className="checkRow">
                <input
                  type="checkbox"
                  aria-label={"Select " + r.number}
                  disabled={
                    busy ||
                    (!sim && !r.remote) ||
                    (checked.length >= 10 && !checked.includes(r.id))
                  }
                  checked={checked.includes(r.id)}
                  onChange={(e) =>
                    mark(
                      e.target.checked
                        ? [...checked, r.id]
                        : checked.filter((id) => id !== r.id),
                    )
                  }
                />
                <button
                  className="ledgerHead"
                  aria-expanded={open === r.id}
                  disabled={busy}
                  onClick={() => {
                    expand(open === r.id ? "" : r.id);
                    say("");
                  }}
                >
                  <span>
                    <b>{r.number}</b>
                    <small>
                      {r.day} · {pretty(r.provider)}
                    </small>
                  </span>
                  <span className={r.review ? "reviewFlag" : ""}>
                    {r.review ? "Review" : pretty(r.status)}
                    <small>
                      {
                        r.history.find((h) => h.metadata.result)?.metadata
                          .result
                      }
                    </small>
                  </span>
                  <span>
                    <b>{money(r.expected)}</b>
                    <small>{r.attempts.length} attempts</small>
                  </span>
                  <ChevronRight size={18} />
                </button>
              </div>
              {open === r.id && (
                <div className="ledgerBody">
                  <p>
                    {r.campaign} · {pretty(r.status)} · Pickup{" "}
                    {pretty(r.pickup ?? "unavailable")}
                  </p>
                  <p>Gateway order · {r.remote ?? r.creation}</p>
                  <p>
                    Accepted {money(r.gross)} · Refunded {money(r.refunds)} ·
                    Unallocated {money(r.extra)}
                  </p>
                  {r.attempts.map((a) => (
                    <div key={a.providerPaymentId}>
                      <b>
                        {pretty(a.status)} · {money(a.amount)} ·{" "}
                        {a.paymentMethod} {a.accepted ? "· Accepted" : ""}
                      </b>
                      <p>{a.providerPaymentId}</p>
                      {a.refunds.map((f, i) => (
                        <p key={i}>
                          Refund · {pretty(f.status)} · {money(f.amount)} ·{" "}
                          {f.providerRefundId}
                        </p>
                      ))}
                    </div>
                  ))}
                  {r.issues.map((i, k) => (
                    <p className="alert" key={k}>
                      {pretty(i.type)} · {i.description}
                    </p>
                  ))}
                  <button
                    className="primary"
                    disabled={busy || (!sim && !r.remote)}
                    onClick={() => load(filters, "reconcile")}
                  >
                    {busy
                      ? "Working…"
                      : sim
                        ? "Run local check"
                        : "Reconcile with gateway"}
                  </button>
                  {msg && <b role="status">{msg}</b>}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const form = e.currentTarget;
                      const note = new FormData(form).get("note");
                      load(filters, "note", { note }).then(() => form.reset());
                    }}
                  >
                    <input
                      required
                      minLength={5}
                      maxLength={400}
                      name="note"
                      aria-label="Review note"
                      placeholder="Record investigation or reference"
                    />
                    <button disabled={busy}>Save note</button>
                  </form>
                  {r.history.map((h, i) => (
                    <p key={i}>
                      {new Date(h.createdAt).toLocaleString("en-IN", {
                        timeZone: "Asia/Kolkata",
                      })}{" "}
                      IST · {h.user?.fullName} ·{" "}
                      {h.metadata.note ?? h.metadata.result}
                    </p>
                  ))}
                </div>
              )}
            </div>
          ))}
          {rows.length > limit && (
            <button onClick={() => more(limit + 20)}>Show more</button>
          )}
        </section>
      )}
    </div>
  );
}
