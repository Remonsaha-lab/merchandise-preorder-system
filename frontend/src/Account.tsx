import { useState } from "react";
import { Link, useNavigate, useLocation } from "react-router-dom";
import { MailCheck, UserRound, LogOut, Package } from "lucide-react";
import { api, notice, type User } from "./api";

export function Contact({ user }: { user?: User }) {
  return (
    <>
      <label>
        Full name
        <input
          required
          name="fullName"
          autoComplete="name"
          defaultValue={user?.fullName}
          minLength={2}
          maxLength={100}
        />
      </label>
      <label>
        Email address
        <input
          type="email"
          required
          name="email"
          autoComplete="email"
          defaultValue={user?.email}
          disabled={!!user}
        />
      </label>
      <label>
        Mobile number
        <input
          required
          type="tel"
          name="phone"
          autoComplete="tel-national"
          placeholder="10-digit Indian number"
          pattern="[6-9][0-9]{9}"
          defaultValue={user?.phone}
        />
      </label>
    </>
  );
}
const titles: Record<string, string> = {
  "/login": "Welcome back",
  "/register": "Create account",
  "/profile": "My profile",
  "/verify-email": "Verify your email",
  "/forgot-password": "Forgot password?",
  "/reset-password": "Reset password",
  "/change-password": "Change password",
};
export function Account({ user }: { user?: User }) {
  const { pathname: path, hash } = useLocation();
  const nav = useNavigate();
  const [busy, setBusy] = useState(false),
    [error, fail] = useState(""),
    [sent, setSent] = useState("");
  const login = path === "/login",
    profile = path === "/profile",
    register = path === "/register",
    verify = path === "/verify-email",
    forgot = path === "/forgot-password",
    change = path === "/change-password";
  const [raw] = useState(hash.slice(1));
  const back =
    sessionStorage.getItem("campus.next") === "/checkout" ? "/checkout" : "/";
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const data = Object.fromEntries(new FormData(e.currentTarget)) as Record<
      string,
      string
    >;
    setBusy(true);
    fail("");
    try {
      if (login) {
        await api("auth/login", { ...data, remember: !!data.remember });
        localStorage.setItem("campus.session", crypto.randomUUID());
        sessionStorage.removeItem("campus.next");
        location.assign(back);
        return;
      }
      if (profile) {
        await api("auth/profile", data, "PATCH");
        location.reload();
        return;
      }
      if (verify) {
        await api("auth/verify-email", { token: raw, password: data.password });
        nav("/login?verified=1", { replace: true });
        return;
      }
      if (!forgot && data.password !== data.confirm) {
        fail("Passwords do not match.");
        return;
      }
      delete data.confirm;
      if (forgot || register) {
        const result = await api<{ localMail: boolean }>("auth" + path, data);
        setSent(
          result.localMail
            ? "Local development mode. Open the latest message in backend/.mail and follow its link."
            : "If eligible, you will receive an email shortly. Check your spam folder too.",
        );
      } else {
        await api("auth" + path, { ...data, token: raw });
        localStorage.setItem("campus.session", crypto.randomUUID());
        location.replace("/login?changed=1");
      }
    } catch (e) {
      fail(notice(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="panel account">
      {sent ? (
        <>
          <MailCheck />
          <h2>Check your email</h2>
          <p>{sent}</p>
          <Link to="/login">Back to sign in</Link>
        </>
      ) : (
        <>
          <UserRound />
          <h1>{titles[path]}</h1>
          {login && location.search === "?verified=1" && (
            <p>Email verified. Sign in to continue.</p>
          )}
          {login && location.search === "?changed=1" && (
            <p>Password saved. Sign in again.</p>
          )}
          {profile && user?.role === "ADMIN" && (
            <Link className="primary" to="/refunds">
              Manage refunds
            </Link>
          )}
          {profile && user && user.role !== "CUSTOMER" && (
            <Link className="primary" to="/collection">
              Open collection desk
            </Link>
          )}
          {profile && (
            <Link to="/orders">
              <Package /> My orders
            </Link>
          )}
          <form onSubmit={submit}>
            {(profile || register) && (
              <Contact user={profile ? user : undefined} />
            )}
            {(login || forgot) && (
              <label>
                Email address
                <input
                  type="email"
                  name="email"
                  required
                  autoComplete="email"
                />
              </label>
            )}
            {change && (
              <label>
                Current password
                <input
                  type="password"
                  name="current"
                  required
                  autoComplete="current-password"
                />
              </label>
            )}
            {!forgot && !verify && !profile && (
              <>
                <label>
                  {login ? "Password" : "New password"}
                  <input
                    type="password"
                    required
                    name="password"
                    minLength={login ? 1 : 15}
                    maxLength={128}
                    autoComplete={login ? "current-password" : "new-password"}
                    placeholder={login ? "" : "At least 15 characters"}
                  />
                </label>
                {!login && (
                  <label>
                    Confirm password
                    <input
                      type="password"
                      required
                      name="confirm"
                      autoComplete="new-password"
                    />
                  </label>
                )}
              </>
            )}
            {login && (
              <div className="between">
                <label className="check">
                  <input name="remember" type="checkbox" />
                  Remember me
                </label>
                <Link to="/forgot-password">Forgot password?</Link>
              </div>
            )}
            {verify && (
              <label>
                Confirm your account password
                <input
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  required
                />
              </label>
            )}
            {error && (
              <p className="alert" role="alert">
                {error}
              </p>
            )}
            <button className="primary" disabled={busy}>
              {busy
                ? "Please wait…"
                : login
                  ? "Sign in"
                  : profile
                    ? "Save changes"
                    : forgot
                      ? "Send reset link"
                      : titles[path]}
            </button>
          </form>
          {profile ? (
            <div className="between">
              <Link to="/change-password">Change password</Link>
              <button
                onClick={async () => {
                  try {
                    await api("auth/logout", {});
                    localStorage.setItem("campus.session", crypto.randomUUID());
                    location.replace("/");
                  } catch (e) {
                    fail(notice(e));
                  }
                }}
              >
                <LogOut />
                Sign out
              </button>
            </div>
          ) : login ? (
            <p>
              New to Campus Supply? <Link to="/register">Create account</Link>
            </p>
          ) : (
            <Link to={change ? "/profile" : "/login"}>
              {change ? "Back to profile" : "Back to sign in"}
            </Link>
          )}
        </>
      )}
    </div>
  );
}
