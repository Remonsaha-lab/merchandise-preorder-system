import { useState, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import {
  Asterisk,
  Heart,
  ShoppingBag,
  Search,
  Plus,
  Minus,
  SlidersHorizontal,
  Store,
  CalendarDays,
  X,
  Trash2,
  ArrowUpDown,
} from "lucide-react";
import "./style.css";

type Variant = {
  id: string;
  size: string;
  color: string;
  priceOverride: number | null;
};
type Product = {
  id: string;
  name: string;
  imageUrl: string;
  tile: number;
  basePrice: number;
  category: string;
  variants: Variant[];
};
type Campaign = { name: string; closesAt: string; products: Product[] };
type Bag = Record<string, number>;
const money = (n: number) => "₹" + (n / 100).toLocaleString("en-IN");
const sizes = ["S", "M", "L", "XL", "XXL", "One size"];
function useSaved<T>(key: string, initial: T) {
  const [value, set] = useState<T>(
    () => JSON.parse(localStorage.getItem(key) ?? "null") ?? initial,
  );
  useEffect(
    () => localStorage.setItem(key, JSON.stringify(value)),
    [key, value],
  );
  return [value, set] as const;
}
function Photo({ p }: { p: Product }) {
  return (
    <div
      className="photo"
      role="img"
      aria-label={p.variants[0].color + " " + p.name}
      style={{
        backgroundImage: "url(" + p.imageUrl + ")",
        backgroundPosition:
          (p.tile % 3) * 50 + "% " + (p.tile < 3 ? 0 : 100) + "%",
      }}
    />
  );
}
function Quantity({ n, set }: { n: number; set: (n: number) => void }) {
  return (
    <div className="step">
      <button
        aria-label="Decrease quantity"
        disabled={n <= 1}
        onClick={() => set(n - 1)}
      >
        <Minus />
      </button>
      {n}
      <button aria-label="Increase quantity" onClick={() => set(n + 1)}>
        <Plus />
      </button>
    </div>
  );
}
function Card({
  p,
  saved,
  toggle,
  add,
  size,
}: {
  p: Product;
  saved: boolean;
  toggle: () => void;
  add: (id: string, n: number) => void;
  size: string;
}) {
  const [n, set] = useState(1);
  const [choice, choose] = useState(size || p.variants[0].size);
  const v = p.variants.find((x) => x.size === choice) ?? p.variants[0];
  return (
    <article>
      <div className="image">
        <Photo p={p} />
        <button
          className="like"
          aria-label={"Save " + p.name}
          aria-pressed={saved}
          onClick={toggle}
        >
          <Heart fill={saved ? "currentColor" : "none"} />
        </button>
      </div>
      <div className="details">
        <div className="between">
          <h2>{p.name}</h2>
          <strong>{money(v.priceOverride ?? p.basePrice)}</strong>
        </div>
        <p>{v.color}</p>
        <div className="sizes">
          {p.variants.map((x) => (
            <button
              key={x.id}
              aria-pressed={x.id === v.id}
              onClick={() => choose(x.size)}
            >
              {x.size}
            </button>
          ))}
        </div>
        <div className="row">
          <Quantity n={n} set={set} />
          <button
            className="primary"
            onClick={() => {
              add(v.id, n);
              set(1);
            }}
          >
            <ShoppingBag /> Add to bag
          </button>
        </div>
      </div>
    </article>
  );
}
function App() {
  const [data, load] = useState<Campaign | null>();
  const [error, fail] = useState(false);
  const [query, search] = useState("");
  const [cat, filter] = useState("All items");
  const [size, select] = useState("");
  const [sort, order] = useState("Featured");
  const [saved, save] = useSaved<string[]>("campus.saved", []);
  const [only, show] = useState(false);
  const [bag, update] = useSaved<Bag>("campus.bag", {});
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    fetch("/api/products")
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then(load)
      .catch(() => fail(true));
  }, []);
  function reset() {
    search("");
    filter("All items");
    select("");
    show(false);
    order("Featured");
  }
  if (!data)
    return (
      <main>
        {error ? (
          <button onClick={() => location.reload()}>
            Store unavailable · Retry
          </button>
        ) : data === null ? (
          "Pre-orders are closed."
        ) : (
          "Loading collection…"
        )}
      </main>
    );
  const all = data.products;
  for (const p of all)
    p.variants.sort((a, b) => sizes.indexOf(a.size) - sizes.indexOf(b.size));
  const cats = ["All items", ...new Set(all.map((p) => p.category))];
  const shown = all.filter(
    (p) =>
      (!only || saved.includes(p.id)) &&
      (cat === cats[0] || p.category === cat) &&
      (!size || p.variants.some((v) => v.size === size)) &&
      (p.name + " " + p.category + " " + p.variants[0].color)
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  if (sort !== "Featured")
    shown.sort(
      (a, b) => (a.basePrice - b.basePrice) * (sort === "Low to high" ? 1 : -1),
    );
  const lines = all.flatMap((p) =>
    p.variants
      .filter((v) => bag[v.id] > 0)
      .map((v) => ({ p, v, n: bag[v.id] })),
  );
  function change(id: string, n: number) {
    update({ ...bag, [id]: n });
  }
  return (
    <>
      <header>
        <nav>
          <button className="brand" onClick={reset}>
            <Asterisk />
            Campus Supply
          </button>
          <label className="search">
            <Search />
            <input
              type="search"
              value={query}
              placeholder="Search merchandise"
              onChange={(e) => search(e.target.value)}
            />
          </label>
          <button
            aria-label="Saved items"
            aria-pressed={only}
            onClick={() => show(!only)}
          >
            <Heart fill={only ? "currentColor" : "none"} />
            <span>Saved</span>
          </button>
          <button className="bag" onClick={() => dialog.current?.showModal()}>
            <ShoppingBag />
            Bag <b>{lines.reduce((s, l) => s + l.n, 0)}</b>
          </button>
        </nav>
      </header>
      <main>
        <div className="intro">
          <div>
            <h1>{only ? "Saved items" : data.name}</h1>
            <p>Pre-order your merch for pickup at the event. Entry is free.</p>
          </div>
          <div className="date">
            <CalendarDays />
            Pre-orders close{" "}
            {new Date(data.closesAt).toLocaleDateString("en-IN", {
              day: "numeric",
              month: "short",
              year: "numeric",
              timeZone: "Asia/Kolkata",
            })}
          </div>
        </div>
        <section>
          <aside>
            <div className="between">
              <h2>
                <SlidersHorizontal /> Filters
              </h2>
              <button className="clear" onClick={reset}>
                Reset
              </button>
            </div>
            <h3>Category</h3>
            <div className="categories">
              {cats.map((c) => (
                <button
                  key={c}
                  aria-pressed={cat === c}
                  onClick={() => filter(c)}
                >
                  {c}
                  <small>
                    {
                      all.filter((p) => c === cats[0] || p.category === c)
                        .length
                    }
                  </small>
                </button>
              ))}
            </div>
            <h3>Size</h3>
            <div className="sizes">
              {sizes.map((s) => (
                <button
                  key={s}
                  aria-pressed={size === s}
                  onClick={() => select(size === s ? "" : s)}
                >
                  {s}
                </button>
              ))}
            </div>
            <footer>
              <Store />
              <div>
                <b>Event pickup</b>
                <p>Collect your order at the merchandise counter.</p>
              </div>
            </footer>
          </aside>
          <div>
            <div className="between toolbar">
              <b>
                {shown.length} {shown.length === 1 ? "product" : "products"}
              </b>
              <label>
                <ArrowUpDown />
                <select
                  aria-label="Sort products"
                  value={sort}
                  onChange={(e) => order(e.target.value)}
                >
                  <option>Featured</option>
                  <option value="Low to high">Price ↑</option>
                  <option value="High to low">Price ↓</option>
                </select>
              </label>
            </div>
            <div className="grid">
              {shown.map((p) => (
                <Card
                  key={p.id + size}
                  p={p}
                  size={size}
                  saved={saved.includes(p.id)}
                  toggle={() =>
                    save(
                      saved.includes(p.id)
                        ? saved.filter((id) => id !== p.id)
                        : [...saved, p.id],
                    )
                  }
                  add={(id, n) => {
                    change(id, (bag[id] ?? 0) + n);
                    dialog.current?.showModal();
                  }}
                />
              ))}
            </div>
            {!shown.length && (
              <button className="clear" onClick={reset}>
                No matches · Show all items
              </button>
            )}
          </div>
        </section>
      </main>
      <dialog ref={dialog}>
        <div className="between">
          <h2>Your bag</h2>
          <button
            aria-label="Close bag"
            onClick={() => dialog.current?.close()}
          >
            <X />
          </button>
        </div>
        {lines.map(({ v, p, n }) => (
          <div className="line" key={v.id}>
            <Photo p={p} />
            <div>
              <b>
                {p.name} · {v.size}
              </b>
              <Quantity n={n} set={(n) => change(v.id, n)} />
            </div>
            <b>{money(n * (v.priceOverride ?? p.basePrice))}</b>
            <button aria-label="Remove item" onClick={() => change(v.id, 0)}>
              <Trash2 />
            </button>
          </div>
        ))}
        {lines.length ? (
          <div className="between">
            <b>Subtotal</b>
            <strong>
              {money(
                lines.reduce(
                  (s, { p, v, n }) => s + n * (v.priceOverride ?? p.basePrice),
                  0,
                ),
              )}
            </strong>
          </div>
        ) : (
          <p>Your bag is empty.</p>
        )}
        <p>Preview only. Checkout is not enabled.</p>
        <button className="primary" onClick={() => dialog.current?.close()}>
          Continue shopping
        </button>
      </dialog>
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
