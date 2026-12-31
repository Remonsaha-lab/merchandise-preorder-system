import { useEffect, useState } from "react";
import { Link, useNavigate, useLocation } from "react-router-dom";
import { MailCheck, UserRound, LogOut, Package } from "lucide-react";
import { Failure, api, notice, type User } from "./api";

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

  "/forgot-password": "Forgot password?",
  "/reset-password": "Reset password",
  "/change-password": "Change password",
};
export function Account({ user }: { user?: User }) {
  const { pathname: path, hash } = useLocation();

  const [busy, setBusy] = useState(false),
    [error, fail] = useState(""),
    [sent, setSent] = useState<{ localMail: boolean; email: string }>();
  const login = path === "/login",
    profile = path === "/profile",
    register = path === "/register",
    forgot = path === "/forgot-password",
    change = path === "/change-password";
  const raw = hash.slice(1);
  const [pending, setPending] = useState<Pending | undefined>(() =>
    register
      ? JSON.parse(sessionStorage.getItem("campus.registration") || "null")
      : null,
  );
  if (pending)
    return (
      <VerifyCode
        pending={pending}
        cancel={() => {
          sessionStorage.removeItem("campus.registration");
          setPending(undefined);
        }}
      />
    );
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
      if (!forgot && data.password !== data.confirm) {
        fail("Passwords do not match.");
        return;
      }
      delete data.confirm;
      if (forgot || register) {
        const result = await api<{
          localMail: boolean;
          retryAfter: number;
          challenge: string;
        }>("auth" + path, data);
        if (register) {
          const next = {
            ...result,
            email: data.email,
            resendAt: Date.now() + result.retryAfter * 1000,
          };
          sessionStorage.setItem("campus.registration", JSON.stringify(next));
          setPending(next);
          return;
        }
        setSent({ localMail: result.localMail, email: data.email });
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
          <h2>
            {sent.localMail ? "Open your local message" : "Check your email"}
          </h2>
          <p>
            {sent.localMail
              ? "Open the newest RESET message for your address in backend/.mail and follow its link. No email was sent to your inbox."
              : "If eligible, you’ll receive a password reset link shortly. Check your spam folder too."}
          </p>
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
            <>
              <Link className="primary" to="/reports">
                Sales & payments
              </Link>
              <Link className="primary" to="/refunds">
                Manage refunds
              </Link>
            </>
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
            {!forgot && !profile && (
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
type Pending = {
  resendAt?: number;
  challenge: string;
  email: string;
  localMail: boolean;
};
function VerifyCode({
  pending: initial,
  cancel,
}: {
  pending: Pending;
  cancel: () => void;
}) {
  const nav = useNavigate();
  const [pending, update] = useState(initial);
  const [now, tick] = useState(Date.now);
  const remaining = Math.max(
    0,
    Math.ceil(((pending.resendAt ?? 0) - now) / 1000),
  );
  const waiting = remaining > 0;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => tick(Date.now()), 500);
    return () => clearInterval(timer);
  }, [waiting]);
  function countdown(seconds: number, localMail = pending.localMail) {
    const time = Date.now();
    const next = { ...pending, localMail, resendAt: time + seconds * 1000 };
    sessionStorage.setItem("campus.registration", JSON.stringify(next));
    update(next);
    tick(time);
  }
  const [code, setCode] = useState(""),
    [error, fail] = useState(""),
    [busy, lock] = useState(false),
    [resent, notify] = useState(false);
  async function submit(resend: boolean) {
    if (busy || (resend && waiting)) return;
    lock(true);
    fail("");
    notify(false);
    try {
      const { challenge } = pending;
      if (resend) {
        const result = await api<{ retryAfter: number; localMail: boolean }>(
          "auth/resend-verification",
          { challenge },
        );
        countdown(result.retryAfter, result.localMail);
        setCode("");
        notify(true);
      } else {
        await api("auth/verify-email", { challenge, code });
        sessionStorage.removeItem("campus.registration");
        nav("/login?verified=1", { replace: true });
      }
    } catch (e) {
      if (resend && e instanceof Failure && e.retryAfter)
        countdown(e.retryAfter);
      fail(notice(e));
    } finally {
      lock(false);
    }
  }
  return (
    <div className="panel account">
      <MailCheck />
      <h1>Verify your email</h1>
      <p>
        Enter the six-digit code for{" "}
        <b style={{ overflowWrap: "anywhere" }}>{pending.email}</b>.
      </p>
      {pending.localMail ? (
        <p className="alert">
          Local testing · Open the newest VERIFY file for your address in{" "}
          <b>backend/.mail</b>. Inbox delivery is off.
        </p>
      ) : (
        <p>
          Look for “Your Campus Supply verification code” in your inbox or spam
          folder.
        </p>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit(false);
        }}
      >
        <label>
          Verification code
          <input
            required
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            value={code}
            onChange={(e) =>
              setCode(e.target.value.replace(/\D/g, "").slice(0, 6))
            }
            placeholder="000000"
            style={{
              textAlign: "center",
              fontSize: 24,
              letterSpacing: "0.32em",
              fontVariantNumeric: "tabular-nums",
            }}
          />
        </label>
        <p>Codes expire in 10 minutes. Only the newest code works.</p>
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        {resent && (
          <p role="status">
            {pending.localMail
              ? "New code saved in the local mailbox."
              : "New code sent. Check your inbox."}
          </p>
        )}
        <button className="primary" disabled={busy || code.length !== 6}>
          {busy ? "Please wait…" : "Verify account"}
        </button>
      </form>
      <div className="between">
        <button disabled={busy || waiting} onClick={() => submit(true)}>
          {waiting
            ? "Resend in " +
              Math.floor(remaining / 60) +
              ":" +
              String(remaining % 60).padStart(2, "0")
            : "Resend code"}
        </button>
        <button disabled={busy} onClick={cancel}>
          Start over
        </button>
      </div>
      <Link to="/login">Already verified? Sign in</Link>
    </div>
  );
}
