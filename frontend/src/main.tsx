import { Reports } from "./Reports";
import { RefundDesk } from "./Refunds";
import { Scanner } from "./Collection";
import {
  BrowserRouter,
  Link,
  useLocation,
  useNavigate,
  Navigate,
} from "react-router-dom";
import { Account } from "./Account";
import { Checkout, Orders } from "./Orders";
import { api, notice, Failure, money, type Cart, type User } from "./api";
import { UserRound } from "lucide-react";
import { useState, useEffect } from "react";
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
type Campaign = {
  id: string;
  name: string;
  closesAt: string;
  products: Product[];
};
type Bag = Record<string, number>;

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
      <button
        disabled={n >= 999}
        aria-label="Increase quantity"
        onClick={() => set(n + 1)}
      >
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
  const { pathname: path } = useLocation();
  const nav = useNavigate();
  const [user, login] = useState<User>();
  const [cart, setCart] = useState<Cart>();
  const [guest, update] = useSaved<Bag>("campus.bag", {});
  const [busy, lock] = useState(false);
  const [message, alertUser] = useState("");
  const bag: Bag = user
    ? Object.fromEntries(
        (cart?.items ?? []).map((i) => [i.variantId, i.quantity]),
      )
    : guest;
  useEffect(() => {
    async function start() {
      const [campaign, profile] = await Promise.all([
        api<Campaign | null>("products"),
        api<User>("auth/me").catch((e) => {
          if (e instanceof Failure && e.status === 401) return;
          throw e;
        }),
      ]);
      login(profile || undefined);
      if (profile && campaign) {
        let saved = await api<Cart>("cart");
        const items = Object.entries(guest)
          .filter(([, n]) => n > 0)
          .map(([variantId, quantity]) => ({ variantId, quantity }));
        if (items.length) {
          const mergeKey =
            localStorage.getItem("campus.merge") || crypto.randomUUID();
          localStorage.setItem("campus.merge", mergeKey);
          try {
            saved = await api<Cart>("cart/merge", {
              cartId: saved.cartId,
              cartVersion: saved.cartVersion,
              mergeKey,
              items,
            });
            localStorage.removeItem("campus.bag");
            update({});
            localStorage.removeItem("campus.merge");
            if (saved.skipped)
              alertUser("Some guest items are no longer available.");
          } catch (e) {
            alertUser("Guest items could not sync. " + notice(e));
          }
        }
        setCart(saved);
      }
      load(campaign);
    }
    start().catch(() => fail(true));
  }, []);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [path]);
  useEffect(() => {
    function refresh(e: StorageEvent) {
      if (e.key === "campus.session") location.reload();
      if (e.key === "campus.bag" && !user && e.newValue)
        update(JSON.parse(e.newValue));
    }
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, [user]);
  function reset() {
    nav("/");
    search("");
    filter("All items");
    select("");
    show(false);
    order("Featured");
  }
  if (data === undefined)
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
  const all = data?.products ?? [];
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
  async function change(id: string, n: number, target = id, add = false) {
    if (busy) return;
    lock(true);
    alertUser("");
    try {
      if (user && cart) {
        const method = add ? "POST" : n ? "PATCH" : "DELETE";
        const endpoint = !id ? "cart" : add ? "cart/items" : "cart/items/" + id;
        const result = await api<Cart>(
          endpoint,
          {
            cartId: cart.cartId,
            cartVersion: cart.cartVersion,
            quantity: n,
            variantId: target,
          },
          method,
        );
        setCart(result);
      } else if (!user) {
        const next = { ...guest };
        if (!id) update({});
        else {
          if (!add) delete next[id];
          if (n) next[target] = (next[target] || 0) + n;
          if (next[target] > 999) {
            alertUser("Maximum quantity is 999 per size.");
            return;
          }
          update(next);
        }
        localStorage.setItem("campus.merge", crypto.randomUUID());
      }
      if (add) nav("/cart");
    } catch (e) {
      alertUser(notice(e));
    } finally {
      lock(false);
    }
  }
  function checkout() {
    if (!user) sessionStorage.setItem("campus.next", "/checkout");
    nav(user ? "/checkout" : "/login");
  }
  const protectedPage = [
    "/collection",
    "/refunds",
    "/reports",
    "/checkout",
    "/profile",
    "/change-password",
    "/orders",
    "/payment",
  ].includes("/" + path.split("/")[1]);
  const subtotal = lines.reduce(
    (s, { n, v, p }) => s + n * (v.priceOverride ?? p.basePrice),
    0,
  );
  const unavailable = Object.keys(bag).filter(
    (k) => bag[k] > 0 && !lines.some((l) => l.v.id === k),
  );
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
              onChange={(e) => {
                search(e.target.value);
                nav("/");
              }}
            />
          </label>
          <button
            aria-label="Saved items"
            aria-pressed={only}
            onClick={() => {
              show(!only);
              nav("/");
            }}
          >
            <Heart fill={only ? "currentColor" : "none"} />
            <span>Saved</span>
          </button>
          <Link
            className="accountLink"
            aria-label={user ? "My profile" : "Sign in"}
            to={user ? "/profile" : "/login"}
          >
            <UserRound />
            <span>{user ? user.fullName.split(" ")[0] : "Sign in"}</span>
          </Link>
          <button className="bag" onClick={() => nav("/cart")}>
            <ShoppingBag />
            Bag <b>{lines.reduce((s, l) => s + l.n, 0)}</b>
          </button>
        </nav>
      </header>
      <main>
        {message && (
          <p className="alert" role="alert">
            {message} <button onClick={() => location.reload()}>Refresh</button>
          </p>
        )}
        {path === "/" ? (
          data ? (
            <>
              <div className="intro">
                <div>
                  <h1>{only ? "Saved items" : data.name}</h1>
                  <p>
                    Pre-order your merch for pickup at the event. Entry is free.
                  </p>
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
                      {shown.length}{" "}
                      {shown.length === 1 ? "product" : "products"}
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
                          change(id, n, id, true);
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
            </>
          ) : (
            <h2>Pre-orders are closed.</h2>
          )
        ) : path === "/cart" ? (
          <>
            <div className="between">
              <h1>Your bag</h1>
              <Link to="/">Continue shopping</Link>
            </div>
            <div className="split">
              <div className="panel">
                <div className="between">
                  <h2>Merchandise</h2>
                  {(lines.length > 0 || unavailable.length > 0) && (
                    <button className="clear" onClick={() => change("", 0)}>
                      Clear bag
                    </button>
                  )}
                </div>
                {lines.map(({ p, v, n }) => (
                  <div className="line" key={v.id}>
                    <Photo p={p} />
                    <div className="grow">
                      <h2>{p.name}</h2>
                      <p>{v.color}</p>
                      <div className="row">
                        <select
                          aria-label={"Size for " + p.name}
                          value={v.id}
                          onChange={(e) => change(v.id, n, e.target.value)}
                        >
                          {p.variants.map((x) => (
                            <option key={x.id} value={x.id}>
                              {x.size}
                            </option>
                          ))}
                        </select>
                        <Quantity n={n} set={(q) => change(v.id, q)} />
                      </div>
                    </div>
                    <b>{money(n * (v.priceOverride ?? p.basePrice))}</b>
                    <button
                      aria-label="Remove item"
                      onClick={() => change(v.id, 0)}
                    >
                      <Trash2 />
                    </button>
                  </div>
                ))}
                {unavailable.map((id) => (
                  <div className="line" key={id}>
                    Unavailable selection{" "}
                    <button onClick={() => change(id, 0)}>Remove</button>
                  </div>
                ))}
                {!lines.length && (
                  <p>
                    Your bag is empty. <Link to="/">Browse the collection</Link>
                  </p>
                )}
              </div>
              <div className="panel">
                <h2>Order summary</h2>
                <div className="between">
                  Subtotal<b>{money(subtotal)}</b>
                </div>
                <div className="between">
                  Event pickup<b>Free</b>
                </div>
                <div className="between total">
                  <h2>Total</h2>
                  <strong>{money(subtotal)}</strong>
                </div>
                <button
                  className="primary"
                  disabled={busy || !lines.length || !!unavailable.length}
                  onClick={checkout}
                >
                  {user ? "Proceed to checkout" : "Sign in to checkout"}
                </button>
                <p>
                  {user
                    ? "Your bag is saved to your account."
                    : "Your bag will sync when you sign in."}
                </p>
              </div>
            </div>
          </>
        ) : protectedPage && !user ? (
          <Navigate to="/login" replace />
        ) : path === "/refunds" || path === "/reports" ? (
          user?.role === "ADMIN" ? (
            path === "/reports" ? (
              <Reports />
            ) : (
              <RefundDesk />
            )
          ) : (
            <p>Administrator access required.</p>
          )
        ) : path === "/collection" ? (
          user && user.role !== "CUSTOMER" ? (
            <Scanner />
          ) : (
            <p>Staff access required.</p>
          )
        ) : path === "/checkout" && user ? (
          <Checkout user={user} cart={cart} />
        ) : /^\/(orders|payment)(\/|$)/.test(path) ? (
          <Orders key={path} />
        ) : [
            "/register",
            "/login",
            "/profile",
            "/change-password",

            "/reset-password",
            "/forgot-password",
          ].includes(path) ? (
          <Account key={path} user={user} />
        ) : (
          <Link to="/">Return to storefront</Link>
        )}
      </main>
    </>
  );
}
createRoot(document.getElementById("root")!).render(
  <BrowserRouter>
    <App />
  </BrowserRouter>,
);
