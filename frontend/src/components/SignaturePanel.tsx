import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Check, Eye, EyeOff, Info, ShieldAlert, ShieldCheck, X } from "lucide-react";

import { getEventBody } from "../lib/api";
import {
  DEFAULT_CUSTOM,
  PROVIDER_LIST,
  PROVIDERS,
  customProvider,
  detectProvider,
  verifySignature,
  type Algo,
  type CustomConfig,
  type Encoding,
  type Finding,
  type ProviderId,
  type Separator,
  type VerifyResult,
} from "../lib/signatures";
import type { HookEvent } from "../lib/types";

type Mode = ProviderId | "custom";

const CUSTOM_KEY = "hookreplay:custom-hmac";
const ALGOS: Algo[] = ["SHA-1", "SHA-256", "SHA-512"];
const ENCODINGS: Encoding[] = ["hex", "base64"];
const SEPARATORS: { key: string; value: Separator; label: string }[] = [
  { key: "none", value: "", label: "Nothing" },
  { key: "dot", value: ".", label: "A dot ( . )" },
  { key: "colon", value: ":", label: "A colon ( : )" },
  { key: "newline", value: "\n", label: "A new line" },
];

// only the signature settings are remembered, never the secret
function loadCustom(): CustomConfig {
  try {
    const parsed = JSON.parse(localStorage.getItem(CUSTOM_KEY) ?? "null") as Partial<CustomConfig> | null;
    if (parsed && typeof parsed === "object") {
      return {
        header: typeof parsed.header === "string" ? parsed.header : "",
        prefix: typeof parsed.prefix === "string" ? parsed.prefix : "",
        algo: ALGOS.includes(parsed.algo as Algo) ? (parsed.algo as Algo) : DEFAULT_CUSTOM.algo,
        encoding: ENCODINGS.includes(parsed.encoding as Encoding)
          ? (parsed.encoding as Encoding)
          : DEFAULT_CUSTOM.encoding,
        timestampHeader: typeof parsed.timestampHeader === "string" ? parsed.timestampHeader : "",
        separator: SEPARATORS.some((s) => s.value === parsed.separator)
          ? (parsed.separator as Separator)
          : DEFAULT_CUSTOM.separator,
      };
    }
  } catch {
    /* storage unavailable or corrupt */
  }
  return DEFAULT_CUSTOM;
}

const fieldClass =
  "mt-1 w-full rounded-lg border border-line bg-raised px-3 py-2 text-sm text-fg placeholder:text-muted focus:border-signal focus:outline-none";

function FindingRow({ f }: { f: Finding }) {
  const icon =
    f.level === "ok" ? (
      <Check size={16} className="text-live" />
    ) : f.level === "error" ? (
      <X size={16} className="text-bad" />
    ) : f.level === "warn" ? (
      <AlertTriangle size={16} className="text-warn" />
    ) : (
      <Info size={16} className="text-muted" />
    );

  return (
    <li className="flex gap-3 py-2.5">
      <span className="mt-0.5 shrink-0">{icon}</span>
      <div className="min-w-0">
        <p className="text-sm font-medium">{f.title}</p>
        {f.detail && <p className="mt-0.5 text-sm leading-relaxed text-muted">{f.detail}</p>}
      </div>
    </li>
  );
}

export function SignaturePanel({ slug, event }: { slug: string; event: HookEvent }) {
  const detected = detectProvider(event.headers);
  const [mode, setMode] = useState<Mode>(detected ?? "razorpay");
  const [custom, setCustom] = useState<CustomConfig>(loadCustom);
  const [secret, setSecret] = useState("");
  const [reveal, setReveal] = useState(false);
  const [body, setBody] = useState<Uint8Array | null>(null);
  const [bodyError, setBodyError] = useState<string | null>(null);
  const [result, setResult] = useState<VerifyResult | null>(null);

  const provider = useMemo(
    () => (mode === "custom" ? customProvider(custom) : PROVIDERS[mode]),
    [mode, custom],
  );
  const customReady = mode !== "custom" || custom.header.trim() !== "";
  const shown = customReady ? result : null;

  // headers on this request that look like they carry a signature, as one-click suggestions
  const candidates = useMemo(() => {
    const seen = new Set<string>();
    return event.headers
      .map(([name]) => name)
      .filter((name) => /sig|hmac|digest|hash/i.test(name))
      .filter((name) => {
        const key = name.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  }, [event.headers]);

  useEffect(() => {
    try {
      localStorage.setItem(CUSTOM_KEY, JSON.stringify(custom));
    } catch {
      /* storage unavailable */
    }
  }, [custom]);

  // raw bytes, exactly as captured
  useEffect(() => {
    let cancelled = false;
    getEventBody(slug, event.id)
      .then((b) => {
        if (!cancelled) setBody(b);
      })
      .catch((e) => {
        if (!cancelled) setBodyError((e as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, [slug, event.id]);

  // verification runs in the browser; the secret never leaves this component
  useEffect(() => {
    if (!body || !customReady) return;
    let cancelled = false;
    verifySignature({
      provider,
      headers: event.headers,
      body,
      secret,
      receivedAt: Date.parse(event.received_at),
      now: Date.now(),
    })
      .then((r) => {
        if (!cancelled) setResult(r);
      })
      .catch((e) => {
        if (!cancelled) {
          setResult({
            status: "invalid",
            findings: [
              { level: "error", title: "Could not run verification", detail: (e as Error).message },
            ],
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [body, customReady, provider, secret, event.headers, event.received_at]);

  const setField = <K extends keyof CustomConfig>(key: K, value: CustomConfig[K]) =>
    setCustom((c) => ({ ...c, [key]: value }));

  const status = shown?.status;
  const payloadText = custom.timestampHeader.trim()
    ? `${custom.timestampHeader.trim()} value${
        custom.separator === "" ? "" : custom.separator === "\n" ? " + a new line" : ` + "${custom.separator}"`
      } + raw body`
    : "the raw body";

  return (
    <section className="rounded-xl border border-line bg-panel">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3">
        <h3 className="text-sm font-semibold">Signature check</h3>
        <span className="text-xs text-muted">
          {detected
            ? `Detected ${PROVIDERS[detected].label} from the ${PROVIDERS[detected].header} header`
            : "No known signature header found"}
        </span>
      </div>

      <div className="space-y-4 px-5 py-4">
        <div className="grid gap-3 sm:grid-cols-[11rem_minmax(0,1fr)]">
          <div>
            <label htmlFor="sig-provider" className="text-xs text-muted">
              Provider
            </label>
            <select
              id="sig-provider"
              value={mode}
              onChange={(e) => setMode(e.target.value as Mode)}
              className={fieldClass}
            >
              {PROVIDER_LIST.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
              <option value="custom">Custom (HMAC)</option>
            </select>
          </div>

          <div>
            <label htmlFor="sig-secret" className="text-xs text-muted">
              Signing secret
            </label>
            <div className="relative mt-1">
              <input
                id="sig-secret"
                name="webhook-signing-secret"
                type={reveal ? "text" : "password"}
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder="Paste your webhook secret"
                autoComplete="off"
                spellCheck={false}
                data-1p-ignore
                data-lpignore="true"
                className="w-full rounded-lg border border-line bg-raised py-2 pl-3 pr-10 font-mono text-sm text-fg placeholder:text-muted focus:border-signal focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setReveal((v) => !v)}
                aria-label={reveal ? "Hide secret" : "Show secret"}
                className="absolute inset-y-0 right-0 grid w-10 place-items-center text-muted hover:text-fg"
              >
                {reveal ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>
        </div>

        {mode === "custom" && (
          <div className="space-y-3 rounded-lg border border-line bg-raised/40 p-4">
            <p className="text-xs leading-relaxed text-muted">
              Describe how the sender signs. HookReplay computes HMAC over {payloadText} and
              compares it with the header.
            </p>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label htmlFor="c-header" className="text-xs text-muted">
                  Header that carries the signature
                </label>
                <input
                  id="c-header"
                  value={custom.header}
                  onChange={(e) => setField("header", e.target.value)}
                  placeholder="X-Signature"
                  autoComplete="off"
                  spellCheck={false}
                  className={`${fieldClass} font-mono`}
                />
                {candidates.length > 0 && (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <span className="text-xs text-muted">On this request:</span>
                    {candidates.map((name) => (
                      <button
                        key={name}
                        type="button"
                        onClick={() => setField("header", name)}
                        className="rounded-full border border-line px-2.5 py-0.5 font-mono text-xs text-fg transition-colors hover:bg-raised"
                      >
                        {name}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <label htmlFor="c-prefix" className="text-xs text-muted">
                  Text to strip from the start (optional)
                </label>
                <input
                  id="c-prefix"
                  value={custom.prefix}
                  onChange={(e) => setField("prefix", e.target.value)}
                  placeholder="sha256="
                  autoComplete="off"
                  spellCheck={false}
                  className={`${fieldClass} font-mono`}
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="c-algo" className="text-xs text-muted">
                    Hash
                  </label>
                  <select
                    id="c-algo"
                    value={custom.algo}
                    onChange={(e) => setField("algo", e.target.value as Algo)}
                    className={fieldClass}
                  >
                    {ALGOS.map((a) => (
                      <option key={a} value={a}>
                        HMAC-{a}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="c-enc" className="text-xs text-muted">
                    Encoding
                  </label>
                  <select
                    id="c-enc"
                    value={custom.encoding}
                    onChange={(e) => setField("encoding", e.target.value as Encoding)}
                    className={fieldClass}
                  >
                    {ENCODINGS.map((e) => (
                      <option key={e} value={e}>
                        {e}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="c-ts" className="text-xs text-muted">
                  Timestamp header (optional)
                </label>
                <input
                  id="c-ts"
                  value={custom.timestampHeader}
                  onChange={(e) => setField("timestampHeader", e.target.value)}
                  placeholder="X-Timestamp"
                  autoComplete="off"
                  spellCheck={false}
                  className={`${fieldClass} font-mono`}
                />
              </div>

              <div>
                <label htmlFor="c-sep" className="text-xs text-muted">
                  Between timestamp and body
                </label>
                <select
                  id="c-sep"
                  value={SEPARATORS.find((s) => s.value === custom.separator)?.key ?? "none"}
                  onChange={(e) =>
                    setField("separator", SEPARATORS.find((s) => s.key === e.target.value)?.value ?? "")
                  }
                  disabled={custom.timestampHeader.trim() === ""}
                  className={`${fieldClass} disabled:opacity-60`}
                >
                  {SEPARATORS.map((s) => (
                    <option key={s.key} value={s.key}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        )}

        <p className="text-xs text-muted">
          Computed in your browser. The secret is never sent to HookReplay and isn&apos;t stored.
        </p>

        {bodyError ? (
          <p role="alert" className="text-sm text-bad">
            {bodyError}
          </p>
        ) : !customReady ? (
          <div className="rounded-lg bg-raised px-4 py-3 text-sm">
            <p className="font-medium">Enter the name of the header that carries the signature.</p>
            <p className="mt-1 text-muted">
              Pick one of the suggestions above, or type it exactly as the sender documents it.
            </p>
          </div>
        ) : !shown ? (
          <p className="text-sm text-muted">Loading request body…</p>
        ) : status === "needs-secret" ? (
          <div className="rounded-lg bg-raised px-4 py-3 text-sm">
            <p className="font-medium">Enter your signing secret to verify this request.</p>
            <p className="mt-1 text-muted">{provider.secretHint}</p>
          </div>
        ) : (
          <div
            className={`flex items-center gap-3 rounded-lg px-4 py-3 ${
              status === "valid" ? "bg-live/10 text-live" : "bg-bad/10 text-bad"
            }`}
          >
            {status === "valid" ? <ShieldCheck size={20} /> : <ShieldAlert size={20} />}
            <span className="text-sm font-semibold">
              {status === "valid"
                ? "Signature valid"
                : status === "no-signature"
                  ? "No signature found"
                  : "Signature invalid"}
            </span>
          </div>
        )}

        {shown && shown.findings.length > 0 && (
          <ul className="divide-y divide-line">
            {shown.findings.map((f, i) => (
              <FindingRow key={i} f={f} />
            ))}
          </ul>
        )}

        {shown?.status === "invalid" && shown.expected && shown.received && (
          <dl className="space-y-1 rounded-lg bg-raised p-3 font-mono text-xs">
            <div className="flex gap-2">
              <dt className="w-16 shrink-0 text-muted">Received</dt>
              <dd className="min-w-0 break-all text-fg">{shown.received}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="w-16 shrink-0 text-muted">Expected</dt>
              <dd className="min-w-0 break-all text-fg">{shown.expected}</dd>
            </div>
          </dl>
        )}
      </div>
    </section>
  );
}