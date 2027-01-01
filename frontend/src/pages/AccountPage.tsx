import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowLeft, Loader2 } from "lucide-react";

import { ConfirmDialog } from "../components/ConfirmDialog";
import { DeleteAccountDialog } from "../components/DeleteAccountDialog";
import { Logo } from "../components/Logo";
import { useAuth } from "../hooks/useAuth";
import { changePassword, getAccount, signOutEverywhere } from "../lib/api";
import { validateNewPassword } from "../lib/password";
import type { Account } from "../lib/types";
import { ApiTokensCard } from "../components/ApiTokensCard";
import { ThemeCard } from "../components/ThemeCard";
import { SharedLinksCard } from "../components/SharedLinksCard";

const inputClass =
  "mt-1 w-full rounded-lg border border-line bg-raised px-3 py-2 text-sm text-fg focus:border-signal focus:outline-none";

function Card({
  title,
  description,
  danger = false,
  children,
}: {
  title: string;
  description?: string;
  danger?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section
      className={`rounded-xl border bg-panel ${danger ? "border-bad/30" : "border-line"}`}
    >
      <div className="border-b border-line px-5 py-3">
        <h2 className={`text-sm font-semibold ${danger ? "text-bad" : ""}`}>{title}</h2>
        {description && <p className="mt-0.5 text-xs leading-relaxed text-muted">{description}</p>}
      </div>
      <div className="px-5 py-4">{children}</div>
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase tracking-wide text-muted">{label}</dt>
      <dd className="mt-1 text-sm font-medium text-fg">{value}</dd>
    </div>
  );
}

export default function AccountPage() {
  const { refresh } = useAuth();
  const navigate = useNavigate();

  const [account, setAccount] = useState<Account | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwDone, setPwDone] = useState<string | null>(null);

  const [signOutOpen, setSignOutOpen] = useState(false);
  const [signOutBusy, setSignOutBusy] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  const [deleteOpen, setDeleteOpen] = useState(false);

  const load = useCallback(() => {
    getAccount()
      .then((a) => {
        setAccount(a);
        setLoadError(null);
      })
      .catch((e) => setLoadError((e as Error).message));
  }, []);

  useEffect(load, [load]);

  async function onChangePassword(e: FormEvent) {
    e.preventDefault();
    setPwError(null);
    setPwDone(null);

    const problem = validateNewPassword(current, next, confirm);
    if (problem) {
      setPwError(problem);
      return;
    }

    setPwBusy(true);
    try {
      const r = await changePassword(current, next);
      setCurrent("");
      setNext("");
      setConfirm("");
      setPwDone(
        r.other_sessions_ended > 0
          ? `Password updated. ${r.other_sessions_ended} other ${
              r.other_sessions_ended === 1 ? "session was" : "sessions were"
            } signed out.`
          : "Password updated.",
      );
      load();
    } catch (err) {
      setPwError((err as Error).message);
    } finally {
      setPwBusy(false);
    }
  }

  async function onSignOutEverywhere() {
    setSignOutBusy(true);
    setSignOutError(null);
    try {
      await signOutEverywhere();
      navigate("/", { replace: true });
      await refresh(); // the session is gone, so the gate shows the sign-in page
    } catch (err) {
      setSignOutError((err as Error).message);
      setSignOutBusy(false);
    }
  }

  async function onDeleted() {
    navigate("/", { replace: true });
    await refresh();
  }

  return (
    <div className="min-h-full">
      <header className="flex items-center justify-between border-b border-line px-6 py-4">
        <Logo />
        <Link
          to="/app"
          className="inline-flex items-center gap-1.5 text-sm text-muted transition-colors hover:text-fg"
        >
          <ArrowLeft size={15} />
          Back to endpoints
        </Link>
      </header>

      <main className="mx-auto max-w-2xl space-y-6 px-6 py-10">
        <h1 className="text-2xl font-semibold tracking-tight">Account</h1>

        <Card title="Your account">
          {loadError ? (
            <p role="alert" className="text-sm text-bad">
              {loadError}
            </p>
          ) : !account ? (
            <Loader2 size={16} className="animate-spin text-muted" />
          ) : (
            <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
              <div className="col-span-2">
                <dt className="text-xs font-medium uppercase tracking-wide text-muted">Email</dt>
                <dd className="mt-1 truncate text-sm font-medium text-fg" title={account.email}>
                  {account.email}
                </dd>
              </div>
              <Stat
                label="Member since"
                value={new Date(account.created_at).toLocaleDateString(undefined, {
                  dateStyle: "medium",
                })}
              />
              <Stat label="Active sessions" value={account.sessions} />
              <Stat label="Endpoints" value={account.endpoints} />
              <Stat label="Stored requests" value={account.requests} />
            </dl>
          )}
        </Card>

        <Card
          title="Change password"
          description="Other devices are signed out when you change it. This one stays signed in."
        >
          <form onSubmit={onChangePassword} className="space-y-4">
            <div>
              <label htmlFor="pw-current" className="text-xs font-medium text-muted">
                Current password
              </label>
              <input
                id="pw-current"
                type="password"
                autoComplete="current-password"
                value={current}
                onChange={(e) => setCurrent(e.target.value)}
                className={inputClass}
                required
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="pw-new" className="text-xs font-medium text-muted">
                  New password
                </label>
                <input
                  id="pw-new"
                  type="password"
                  autoComplete="new-password"
                  placeholder="At least 8 characters"
                  value={next}
                  onChange={(e) => setNext(e.target.value)}
                  className={inputClass}
                  required
                />
              </div>
              <div>
                <label htmlFor="pw-confirm" className="text-xs font-medium text-muted">
                  Repeat the new password
                </label>
                <input
                  id="pw-confirm"
                  type="password"
                  autoComplete="new-password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  className={inputClass}
                  required
                />
              </div>
            </div>

            {pwError && (
              <p role="alert" className="text-sm text-bad">
                {pwError}
              </p>
            )}
            {pwDone && (
              <p role="status" className="text-sm text-live">
                {pwDone}
              </p>
            )}

            <button
              type="submit"
              disabled={pwBusy}
              className="inline-flex items-center gap-2 rounded-lg bg-signal px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-signal-hover disabled:opacity-60"
            >
              {pwBusy && <Loader2 size={15} className="animate-spin" />}
              Update password
            </button>
          </form>
        </Card>

        <Card
          title="Sessions"
          description="Sign out of every browser and device, including this one."
        >
          <button
            type="button"
            onClick={() => {
              setSignOutError(null);
              setSignOutOpen(true);
            }}
            className="rounded-lg border border-line px-4 py-2 text-sm font-medium text-fg transition-colors hover:bg-raised"
          >
            Sign out everywhere
          </button>
        </Card>
        <ThemeCard />
        <SharedLinksCard />
        <ApiTokensCard />
        <Card
          danger
          title="Delete account"
          description="Permanently removes your account, endpoints, captured requests and history."
        >
          <button
            type="button"
            onClick={() => setDeleteOpen(true)}
            className="rounded-lg border border-bad/40 px-4 py-2 text-sm font-medium text-bad transition-colors hover:bg-bad/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bad/40"
          >
            Delete my account…
          </button>
        </Card>
      </main>

      <ConfirmDialog
        open={signOutOpen}
        title="Sign out everywhere?"
        description="Every browser and device, including this one, will need to sign in again."
        confirmLabel="Sign out everywhere"
        busy={signOutBusy}
        error={signOutError}
        onConfirm={onSignOutEverywhere}
        onCancel={() => setSignOutOpen(false)}
      />

      <DeleteAccountDialog
        open={deleteOpen}
        account={account}
        onClose={() => setDeleteOpen(false)}
        onDeleted={onDeleted}
      />
    </div>
  );
}