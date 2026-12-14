import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { LoadError, Loading, SectionTitle, fmtDate, ghostBtn, inputCls, labelCls, primaryBtn } from "./ui";

type Goals = ApiResponse<typeof api, "getGoals">["goals"];
type FormState = Omit<Goals, "updatedAt">;

const WORK_TYPES = ["Remote", "Hybrid", "On-site"];
const ROLE_TYPES = ["Contract", "Part-Time", "Full-Time", "Volunteering", "Non-Profit"];

export function GoalsTab() {
  const queryClient = useQueryClient();
  const goals = useQuery({ queryKey: ["goals"], queryFn: () => api.getGoals({}) });
  const [form, setForm] = useState<FormState | null>(null);
  const [dirty, setDirty] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (goals.data && !dirty) {
      const { updatedAt, ...rest } = goals.data.goals;
      setForm(rest);
      setSavedAt(updatedAt);
    }
  }, [goals.data, dirty]);

  const save = useMutation({
    mutationFn: (values: FormState) => api.saveGoals(values),
    onSuccess: (res) => {
      setDirty(false);
      setSavedAt(res.goals.updatedAt);
      setError("");
      queryClient.setQueryData(["goals"], res);
    },
    onError: (e) => setError(e.message),
  });

  if (goals.isPending || !form) {
    return <div className="mx-auto w-full max-w-3xl px-4 py-5"><Loading label="Loading your goals…" /></div>;
  }
  if (goals.isError) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-5">
        <LoadError message={goals.error.message} onRetry={() => void goals.refetch()} />
      </div>
    );
  }

  const set = (key: keyof FormState) => (value: string) => {
    setForm((f) => (f ? { ...f, [key]: value } : f));
    setDirty(true);
  };
  const toggleOption = (key: "workTypes" | "roleTypes", options: string[]) => (option: string) => {
    const current = form[key].split(",").map((s) => s.trim()).filter((s) => options.includes(s));
    const next = current.includes(option)
      ? current.filter((s) => s !== option)
      : options.filter((o) => o === option || current.includes(o));
    set(key)(next.join(", "));
  };

  // Multi-select chips. Nothing selected means every option is acceptable.
  const multiSelect = (key: "workTypes" | "roleTypes", label: string, options: string[]) => {
    const selected = form[key].split(",").map((s) => s.trim()).filter(Boolean);
    return (
      <fieldset>
        <legend className={labelCls}>{label}</legend>
        <div className="flex flex-wrap gap-2">
          {options.map((option) => {
            const active = selected.includes(option);
            return (
              <button key={option} type="button" aria-pressed={active}
                aria-label={`${label}: ${option}`}
                onClick={() => toggleOption(key, options)(option)}
                className={`rounded-lg border px-4 py-2 text-sm font-medium ${
                  active
                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
                }`}>
                {option}
              </button>
            );
          })}
        </div>
        <p className="mt-1.5 text-xs text-[var(--dim)]" role="status">
          {selected.length === 0
            ? "Nothing selected — all options included."
            : `Including: ${selected.join(", ")}`}
        </p>
      </fieldset>
    );
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(form);
  };

  const area = (
    key: keyof FormState, label: string, placeholder: string, rows = 2, hint?: string,
  ) => (
    <div>
      <label htmlFor={`goal-${key}`} className={labelCls}>{label}</label>
      <textarea id={`goal-${key}`} rows={rows} value={form[key]} placeholder={placeholder}
        onChange={(e) => set(key)(e.target.value)} className={`${inputCls} resize-y`} />
      {hint ? <p className="mt-1 text-xs text-[var(--dim)]">{hint}</p> : null}
    </div>
  );
  const field = (key: keyof FormState, label: string, placeholder: string) => (
    <div>
      <label htmlFor={`goal-${key}`} className={labelCls}>{label}</label>
      <input id={`goal-${key}`} value={form[key]} placeholder={placeholder}
        onChange={(e) => set(key)(e.target.value)} className={inputCls} />
    </div>
  );

  return (
    <form onSubmit={onSubmit} className="mx-auto w-full max-w-3xl px-4 py-5">
      <SectionTitle hint="Jarvis searches and scores every posting against this. One item per line where lists help.">
        Goals &amp; Preferences
      </SectionTitle>

      <div className="flex flex-col gap-5">
        {area("targetRoles", "Types Of Roles", "e.g. Senior Software Engineer\nEngineering Manager", 3,
          "The titles you want. This drives every search.")}
        <div className="grid gap-5 sm:grid-cols-2">
          {field("seniority", "Seniority", "e.g. Senior / Staff, 8+ years")}
          {field("salaryExpectation", "Salary Expectation", "e.g. $180k+ base")}
        </div>
        {area("locations", "Locations", "e.g. San Jose, CA\nBay Area\nRemote (US)", 3)}
        <div className="grid gap-5 sm:grid-cols-2">
          {multiSelect("workTypes", "Work Type", WORK_TYPES)}
          {multiSelect("roleTypes", "Role Type", ROLE_TYPES)}
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          {area("targetCompanies", "Companies You Want", "One per line", 3)}
          {area("avoidCompanies", "Companies To Avoid", "One per line — never surfaced", 3)}
        </div>
        {field("visaStatus", "Visa / Work Authorization",
          "e.g. US citizen · H-1B, needs transfer · needs sponsorship")}
        {area("industries", "Industries", "e.g. Fintech, developer tools, health tech", 2,
          "Context Only — Industry Does Not Matter For Matching. Platforms, Search, AI, And DevTools Transfer Across Industries.")}
        <div className="grid gap-5 sm:grid-cols-2">
          {area("mustHaves", "Must-Haves", "e.g. Team leadership, no on-call", 3)}
          {area("dealBreakers", "Deal-Breakers", "e.g. Contract roles, crypto, relocation", 3)}
        </div>
        {area("notes", "Anything Else Jarvis Should Know",
          "Timeline, notice period, what a great role looks like…", 3)}
      </div>

      {error ? <p role="alert" className="mt-4 text-sm text-[var(--danger)]">{error}</p> : null}
      <div className="mt-6 flex flex-wrap items-center gap-3 pb-4">
        <button type="submit" disabled={save.isPending || !dirty} className={primaryBtn}>
          {save.isPending ? "Saving…" : "Save Goals"}
        </button>
        {dirty ? (
          <button type="button" className={ghostBtn}
            onClick={() => {
              if (goals.data) {
                const { updatedAt, ...rest } = goals.data.goals;
                setForm(rest);
                setSavedAt(updatedAt);
              }
              setDirty(false);
            }}>
            Discard Changes
          </button>
        ) : savedAt ? (
          <span className="text-sm text-[var(--dim)]">Saved {fmtDate(savedAt)}</span>
        ) : (
          <span className="text-sm text-[var(--dim)]">Not saved yet — start with your target roles.</span>
        )}
      </div>
    </form>
  );
}
