import { useState, useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import {
  Download,
  Mail,
  ScanLine,
  Camera,
  ImageUp,
  CheckCircle2,
  ShieldCheck,
  Copy,
  RotateCcw,
} from "lucide-react";
import { api, notice, money, type Order, type Item } from "./api";
import "./collection.css";

type Pass = {
  receiptNumber: string;
  environment: string;
  generatedAt: string;
  provider: string;
  method: string;
  paymentId: string;
  status: string;
  collectedAt?: string;
  counter?: string;
  qr: string | null;
  starts: string | null;
  ends: string | null;
};
const date = (s: string) =>
  new Date(s).toLocaleString("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
  });
export function Receipt({ order }: { order: Order }) {
  const [pass, set] = useState<Pass>(),
    [error, fail] = useState(""),
    [feedback, tell] = useState(""),
    [busy, lock] = useState(false);
  const url = "orders/" + order.id + "/receipt";
  useEffect(() => {
    let active = true;
    async function read() {
      try {
        const value = await api<Pass>(url);
        if (active) {
          set(value);
          fail("");
        }
      } catch (e) {
        if (active) fail(notice(e));
      }
    }
    read();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") read();
    }, 15000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [url]);
  async function send() {
    lock(true);
    try {
      const r = await api<{ localMail: boolean }>(url + "/email", {});
      tell(
        r.localMail
          ? "Saved to the local mailbox in backend/.mail. No email was sent."
          : "Sent to your verified email.",
      );
    } catch (e) {
      tell(notice(e));
    } finally {
      lock(false);
    }
  }
  if (error) return <p className="alert">{error}</p>;
  if (!pass) return <p>Opening receipt…</p>;
  return (
    <div className="panel pass">
      <div className="between">
        <h2>
          <ScanLine />
          Pickup pass
        </h2>
        <small>{pass.environment}</small>
      </div>
      {pass.qr ? (
        <>
          <img src={pass.qr} alt="Single-use merchandise pickup code" />
          <div className="date">
            <ShieldCheck />
            Single use · Test only
          </div>
          <p>Show your code to a volunteer. Keep it private.</p>
          {pass.starts && <p>Opens {date(pass.starts)}</p>}
          {pass.ends && <p>Closes {date(pass.ends)}</p>}
          <a href={pass.qr} download={pass.receiptNumber + ".png"}>
            <Download />
            Save QR image
          </a>
        </>
      ) : (
        <div className="pickupNote">
          <b>{pass.status}</b>
          {pass.collectedAt && (
            <p>
              {date(pass.collectedAt)} · Counter {pass.counter}
            </p>
          )}
        </div>
      )}
      <div className="paper">
        <div className="between">
          <h2>Payment receipt</h2>
          <strong>{money(order.totalAmount)}</strong>
        </div>
        <p>
          {pass.receiptNumber} · {date(pass.generatedAt)}
        </p>
        <p>
          {pass.provider} · {pass.method}
        </p>
        <p>Payment ID · {pass.paymentId}</p>
      </div>
      <a className="primary" href={"/api/" + url + ".pdf"} download>
        <Download />
        Download PDF receipt
      </a>
      <button className="clear" disabled={busy} onClick={send}>
        <Mail />
        {busy ? "Preparing…" : "Email my receipt"}
      </button>
      {feedback && <p role="status">{feedback}</p>}
      <p>Practice only. No real payment or merchandise.</p>
    </div>
  );
}

type Preview = {
  orderId: string;
  number: string;
  items: Item[];
  customer: string;
  campaign: string;
  environment: string;
  collectedAt?: string;
  counter?: string;
};
async function decode(
  source: CanvasImageSource,
  width: number,
  height: number,
) {
  const { default: jsQR } = await import("jsqr");
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 1400 / Math.max(width, height));
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return jsQR(
    ctx.getImageData(0, 0, canvas.width, canvas.height).data,
    canvas.width,
    canvas.height,
  )?.data;
}
export function Scanner() {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const generation = useRef(0);
  const [scanning, scan] = useState(false),
    [counter, assign] = useState("01"),
    [token, save] = useState("");
  const [info, show] = useState<Preview>(),
    [error, fail] = useState(""),
    [busy, lock] = useState(false);
  function stop() {
    generation.current++;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    scan(false);
  }
  useEffect(() => () => stop(), []);
  async function verify(code: string, confirm = false) {
    if (busy) return;
    stop();
    fail("");
    lock(true);
    try {
      const result = await api<Preview>(
        "collection/" + (confirm ? "confirm" : "verify"),
        {
          token: code,
          ...(confirm ? { orderId: info!.orderId, counter } : {}),
        },
      );
      show(result);
      save(confirm ? "" : code);
    } catch (e) {
      fail(notice(e));
      show(undefined);
      save("");
    } finally {
      lock(false);
    }
  }
  async function camera() {
    stop();
    fail("");
    const id = generation.current;
    try {
      const source = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      if (id !== generation.current) {
        source.getTracks().forEach((t) => t.stop());
        return;
      }
      stream.current = source;
      scan(true);
      const el = video.current!;
      el.srcObject = source;
      await el.play();
      while (generation.current === id) {
        if (el.videoWidth && el.readyState >= 2) {
          const data = await decode(el, el.videoWidth, el.videoHeight);
          if (id === generation.current && data) {
            await verify(data);
            break;
          }
        }
        await new Promise((r) => setTimeout(r, 260));
      }
    } catch {
      if (generation.current === id) {
        stop();
        fail(
          "Camera unavailable. Allow camera access on HTTPS or localhost, or upload a QR image.",
        );
      }
    }
  }
  async function upload(file?: File) {
    if (!file) return;
    stop();
    fail("");
    try {
      const image = await createImageBitmap(file);
      const data = await decode(image, image.width, image.height);
      image.close();
      if (data) await verify(data);
      else fail("No readable QR found. Upload the saved QR image.");
    } catch {
      fail("Could not open this image. Try a PNG or JPEG.");
    }
  }
  function reset() {
    stop();
    show(undefined);
    fail("");
    save("");
  }
  return (
    <div className="desk">
      <Link to="/profile">← My profile</Link>
      <h1>Collection desk</h1>
      <p>Practice only. Do not distribute real merchandise.</p>
      <div className="split">
        <div className="panel">
          <h2>
            <ScanLine />
            Scan a pickup pass
          </h2>
          <label>
            Counter
            <input
              value={counter}
              maxLength={24}
              disabled={!!info}
              onChange={(e) => assign(e.target.value)}
            />
          </label>
          <video muted playsInline ref={video} hidden={!scanning} />
          {!info ? (
            <>
              <button
                className="primary"
                disabled={busy}
                onClick={scanning ? stop : camera}
              >
                <Camera />
                {scanning ? "Stop camera" : "Start camera"}
              </button>
              <label className="file">
                <ImageUp />
                Upload QR image
                <input
                  type="file"
                  accept="image/*"
                  disabled={busy}
                  onChange={(e) => {
                    upload(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
              </label>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  verify(token.trim());
                }}
              >
                <label>
                  Or paste the scanned code
                  <input
                    autoComplete="off"
                    placeholder="CS1-…"
                    required
                    value={token}
                    onChange={(e) => save(e.target.value)}
                  />
                </label>
                <button className="clear" disabled={busy}>
                  <Copy />
                  Verify code
                </button>
              </form>
            </>
          ) : (
            <button className="clear" disabled={busy} onClick={reset}>
              <RotateCcw />
              {info.collectedAt ? "Scan next pass" : "Cancel and rescan"}
            </button>
          )}
        </div>
        <div className="panel">
          {error ? (
            <div role="alert" className="alert">
              <h2>Handover blocked</h2>
              <p>{error}</p>
              <p>
                Do not hand out items. Scan again to check the latest status.
              </p>
            </div>
          ) : info ? (
            <>
              <div className="date">
                {info.environment} ·{" "}
                {info.collectedAt ? "Recorded" : "Verified"}
              </div>
              <h2>{info.customer}</h2>
              <p>
                {info.number} · {info.campaign}
              </p>
              {info.items.map((i, k) => (
                <div key={k} className="line between">
                  <div>
                    <b>{i.productName}</b>
                    <p>
                      {i.color} · {i.size}
                    </p>
                  </div>
                  <strong>× {i.quantity}</strong>
                </div>
              ))}
              {info.collectedAt ? (
                <div className="pickupNote" role="status">
                  <h2>
                    <CheckCircle2 />
                    Test collection recorded
                  </h2>
                  <p>
                    {date(info.collectedAt)} · Counter {info.counter}
                  </p>
                </div>
              ) : (
                <>
                  <p>
                    Check the customer and all sizes. Wait for confirmation
                    before handover.
                  </p>
                  <button
                    className="primary"
                    disabled={busy || !counter.trim()}
                    onClick={() => verify(token, true)}
                  >
                    {busy ? "Confirming…" : "Confirm test collection"}
                  </button>
                </>
              )}
            </>
          ) : (
            <>
              <h2>Order review</h2>
              <p>
                {busy
                  ? "Checking pass…"
                  : "Scan to see the customer, order number, sizes and quantities. Scanning alone does not mark an order collected."}
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
