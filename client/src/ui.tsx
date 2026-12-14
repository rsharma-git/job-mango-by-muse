import { useEffect, useState, type ReactNode } from "react";

export function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const yesterday = new Date(today.getTime() - 86400e3).toDateString() === d.toDateString();
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (sameDay) return `Today ${time}`;
  if (yesterday) return `Yesterday ${time}`;
  return d.toLocaleDateString([], { month: "short", day: "numeric", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

export function fmtDateTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return `${d.toLocaleDateString([], { month: "short", day: "numeric" })}, ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
}

export function Loading({ label }: { label: string }) {
  // Reveal only if loading actually takes a moment: on a fast open the
  // content replaces this before it ever shows, instead of a loading
  // label flashing in and out. Space is reserved either way, so nothing
  // shifts when it does appear.
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setVisible(true), 450);
    return () => window.clearTimeout(t);
  }, []);
  return (
    <div
      className={`flex items-center gap-3 px-1 py-10 text-sm text-[var(--dim)] ${visible ? "" : "invisible"}`}
      role="status"
      aria-hidden={!visible}
    >
      <span className="flex gap-1" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <span key={i} className="typing-dot inline-block h-1.5 w-1.5 rounded-full bg-[var(--dim)]"
            style={{ animationDelay: `${i * 0.18}s` }} />
        ))}
      </span>
      {label}
    </div>
  );
}

export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-5">
      <p className="text-sm text-[var(--text)]">This tab could not load.</p>
      <p className="mt-1 text-sm text-[var(--dim)]">{message}</p>
      <button type="button" onClick={onRetry}
        className="mt-3 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)]">
        Try again
      </button>
    </div>
  );
}

export function SectionTitle({ children, hint }: { children: ReactNode; hint?: string }) {
  return (
    <div className="mb-3">
      <h2 className="text-xl font-semibold tracking-tight text-[var(--text)]">{children}</h2>
      {hint ? <p className="mt-0.5 text-sm text-[var(--dim)]">{hint}</p> : null}
    </div>
  );
}

export function EmptyNote({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-[var(--radius)] border border-dashed border-[var(--border)] px-4 py-6 text-center text-sm text-[var(--dim)]">
      {children}
    </div>
  );
}

export const inputCls =
  "w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-base text-[var(--text)] placeholder:text-[var(--dim)]/70 focus:border-[var(--accent)] focus:outline-none";
export const labelCls = "mb-1 block text-sm font-medium text-[var(--text)]";
export const primaryBtn =
  "inline-flex items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50";
export const ghostBtn =
  "inline-flex items-center justify-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-medium text-[var(--text)] disabled:opacity-50";
