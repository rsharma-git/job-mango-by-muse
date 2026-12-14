import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fileToBase64 } from "@hatch/space-sdk/client";
import { FileText, Download, RefreshCw, ScanSearch, Sparkles, Trash2, Upload } from "lucide-react";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";
import { extractText } from "./extract";
import { ensureSourceDocsRead } from "./sources";
import { Markdown } from "./markdown";
import {
EmptyNote, LoadError, Loading, SectionTitle, fmtDate, ghostBtn, inputCls, primaryBtn,
} from "./ui";

const FIELDS = actionFields<typeof Actions>();

// No embedded PDF viewer: pdf.js made the whole space a ~2.5 MB download
// that had to be parsed on every open, which hung the app on the phone.
// PDFs open/download as the original file instead; the text Jarvis reads
// is shown and editable below.

type Doc = ApiResponse<typeof api, "listDocuments">["documents"][number];
type Resume = ApiResponse<typeof api, "listResumes">["resumes"][number];
type Analysis = ApiResponse<typeof api, "listResumeAnalyses">["analyses"][number];

const MAX_BYTES = 10 * 1024 * 1024;

function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function DocumentsTab() {
  const queryClient = useQueryClient();
  const docs = useQuery({ queryKey: ["documents"], queryFn: () => api.listDocuments({}) });
  const resumes = useQuery({ queryKey: ["resumes"], queryFn: () => api.listResumes({}) });
  const analyses = useQuery({
    queryKey: ["resume-analyses"], queryFn: () => api.listResumeAnalyses({}),
  });
  const goalsQuery = useQuery({ queryKey: ["goals"], queryFn: () => api.getGoals({}) });
  const presenceQuery = useQuery({
    queryKey: ["online-presence"], queryFn: () => api.listOnlinePresence({}),
  });
  const [analysisError, setAnalysisError] = useState("");
  const [kind, setKind] = useState<"resume" | "other">("resume");
  const [uploadContext, setUploadContext] = useState("");
  const [uploading, setUploading] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["documents"] });
    void queryClient.invalidateQueries({ queryKey: ["resumes"] });
    void queryClient.invalidateQueries({ queryKey: ["resume-analyses"] });
    void queryClient.invalidateQueries({ queryKey: ["search-coverage"] });
  };

  const scrollToAnalysis = () => {
    setTimeout(() => {
      document.getElementById("resume-analysis")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 60);
  };

  const analyze = useMutation({
    mutationFn: (documentId?: number) =>
      api.analyzeResume(documentId === undefined ? {} : { documentId }),
    onSuccess: () => {
      setAnalysisError("");
      invalidate();
      scrollToAnalysis();
    },
    onError: (e) => {
      setAnalysisError(e.message);
      scrollToAnalysis();
    },
  });

  const uploadFiles = async (files: File[]) => {
    setNotice("");
    let anyUploaded = false;
    for (const file of files) {
      if (file.size > MAX_BYTES) {
        setNotice(`${file.name} is over 10 MB and was skipped.`);
        continue;
      }
      setUploading((u) => [...u, file.name]);
      try {
        const [extractedText, encoded] = await Promise.all([
          extractText(file),
          fileToBase64(file),
        ]);
        const res = await api.uploadDocument({
          kind, name: file.name, mime: file.type, size: file.size,
          dataBase64: encoded.dataBase64, extractedText, context: uploadContext,
        });
        anyUploaded = true;
        if (res.extractedChars < 40) {
          setNotice(
            `${file.name} uploaded, but little text could be read from it. Open it below and paste the text so it can feed your resume.`,
          );
        }
      } catch (e) {
        setNotice(`Could not upload ${file.name}: ${e instanceof Error ? e.message : "unknown error"}`);
      } finally {
        setUploading((u) => u.filter((n) => n !== file.name));
        invalidate();
      }
    }
    if (anyUploaded) setUploadContext("");
  };

  const onPick = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (files.length) void uploadFiles(files);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length) void uploadFiles(files);
  };

  const generate = useMutation({
    mutationFn: () => api.generateResume({}),
    onSuccess: () => {
      setNotice("Your powerful resume is ready below.");
      invalidate();
    },
    onError: (e) => setNotice(e.message),
  });

  const docList = docs.data?.documents ?? [];

  // A job-portal spreadsheet uploaded before spreadsheets could be read
  // gets read now, automatically, so role search can use its portals.
  const unreadSources = docList.filter((d) => d.needsSourceRead);
  const unreadKey = unreadSources.map((d) => d.id).join(",");
  useEffect(() => {
    if (!unreadKey) return;
    let cancelled = false;
    void ensureSourceDocsRead(unreadSources).then((read) => {
      if (!cancelled && read > 0) {
        setNotice("Read your job-portal list — those portals are now included in role search. See Where Roles Are Searched in the Search Agent tab.");
        invalidate();
        void queryClient.invalidateQueries({ queryKey: ["search-coverage"] });
      }
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unreadKey]);
  const usable = docList.filter(
    (d) => d.includeInResume && !d.isSearchSource
      && (d.extractedChars > 40 || d.context.trim().length > 10),
  );
  const presenceLabels: Record<string, string> = {
    linkedin: "LinkedIn", github: "GitHub", portfolio: "Portfolio", other: "Other",
  };
  const usablePresence = (presenceQuery.data?.links ?? []).filter(
    (l) => l.includeInResume
      && (l.extractedText.trim().length > 40 || l.context.trim().length > 10),
  );
  const includedPresence = (presenceQuery.data?.links ?? []).filter((l) => l.includeInResume);
  const resumeList = resumes.data?.resumes ?? [];
  const active = resumeList.find((r) => r.isActive) ?? resumeList[0];
  const analysisList = analyses.data?.analyses ?? [];
  const latestAnalysis = analysisList[0];
  const analyzable = docList.filter(
    (d) => d.kind === "resume" && d.includeInResume && d.extractedChars > 40,
  );
  const goals = goalsQuery.data?.goals;
  const goalsSet = Boolean(goals && [
    goals.targetRoles, goals.seniority, goals.locations, goals.targetCompanies,
    goals.avoidCompanies, goals.visaStatus, goals.salaryExpectation, goals.industries,
    goals.mustHaves, goals.dealBreakers, goals.notes,
  ].some((v) => v.trim().length > 0));

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-5">
      <SectionTitle hint="Upload your resumes and anything else that shows your work — cover letters, project write-ups, performance reviews. Add context to each document so Jarvis knows what it is and what to emphasize, analyze your resume against your goals, then he builds one powerful resume from them.">
        Documents
      </SectionTitle>

      <div className="mb-3 flex items-center gap-2" role="group" aria-label="Document Type">
        <span className="text-sm font-medium text-[var(--text)]">Uploading As</span>
        {(["resume", "other"] as const).map((k) => (
          <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}
            className={`rounded-lg border px-4 py-2 text-sm font-medium capitalize ${
              kind === k
                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
            }`}>
            {k}
          </button>
        ))}
      </div>

      <div className="mb-3">
        <label htmlFor="upload-context" className="mb-1 block text-sm font-medium text-[var(--text)]">
          Document Context
        </label>
        <textarea {...FIELDS.uploadDocument.context} id="upload-context" rows={3}
          value={uploadContext} onChange={(e) => setUploadContext(e.target.value)}
          placeholder="Optional — e.g. “My 2024 resume. The Acme role ended in March; emphasize the payments work and play down the contract role.”"
          className={`${inputCls} resize-y text-sm`} />
        <p className="mt-1 text-xs text-[var(--dim)]">
          Jarvis uses this when building your resume. It applies to each file in this upload,
          and you can edit it on each document afterwards.
        </p>
      </div>

      <div
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
        className={`rounded-[var(--radius)] border border-dashed px-4 py-8 text-center ${
          dragOver ? "border-[var(--accent)] bg-[var(--accent-soft)]" : "border-[var(--border)] bg-[var(--surface)]"
        }`}>
        <Upload size={24} aria-hidden="true" className="mx-auto text-[var(--dim)]" />
        <p className="mt-2 text-sm text-[var(--text)]">Drag files here, or</p>
        <button type="button" className={`${primaryBtn} mt-2`} onClick={() => fileRef.current?.click()}>
          Choose files
        </button>
        <input ref={fileRef} type="file" multiple className="hidden" aria-label="Choose document files"
          accept=".pdf,.docx,.xlsx,.xlsm,.txt,.md,.markdown,.csv,.rtf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
          onChange={onPick} />
        <p className="mt-2 text-xs text-[var(--dim)]">PDF, Word, Excel, text, Markdown, or a photo of a document · up to 10 MB each</p>
        <p className="mt-1 text-xs text-[var(--dim)]">
          Adding a list of job portals? Upload it as Other (Excel, CSV, or text with a Name and URL
          per row) and note “Job Boards” in the context — role search will include those portals
          on top of its defaults.
        </p>
        {uploading.map((name) => (
          <p key={name} role="status" className="mt-2 text-sm text-[var(--dim)]">Uploading {name}…</p>
        ))}
      </div>

      {notice ? <p role="status" className="mt-3 text-sm text-[var(--text)]">{notice}</p> : null}

      <div className="mt-6">
        {docs.isPending ? <Loading label="Loading documents…" /> : null}
        {docs.isError ? <LoadError message={docs.error.message} onRetry={() => void docs.refetch()} /> : null}
        {docs.isSuccess && docList.length === 0 ? (
          <EmptyNote>No documents yet. Your current resume is the best first upload.</EmptyNote>
        ) : null}
        <div className="flex flex-col gap-3">
          {docList.map((doc) => (
            <DocumentCard key={doc.id} doc={doc} onChanged={invalidate}
              analyzing={analyze.isPending && analyze.variables === doc.id}
              analyzeBusy={analyze.isPending}
              onAnalyze={() => analyze.mutate(doc.id)} />
          ))}
        </div>
      </div>

      <div id="resume-analysis" className="mt-8 scroll-mt-4 border-t border-[var(--border)] pt-6">
        <SectionTitle hint="A direct read of your resume as it stands — scores, strengths, weaknesses, ATS risks, and the fixes that matter most. It keeps your Goals & Preferences in mind, so it judges the resume against the roles you actually want.">
          Resume Analysis
        </SectionTitle>
        <button type="button" className={primaryBtn}
          disabled={analyze.isPending || analyzable.length === 0}
          onClick={() => analyze.mutate(undefined)}>
          <ScanSearch size={16} aria-hidden="true" />
          {analyze.isPending && analyze.variables === undefined
            ? "Analyzing Your Resume…"
            : latestAnalysis ? "Analyze Resume Again" : "Analyze Resume"}
        </button>
        {analyzable.length === 0 ? (
          <p className="mt-2 text-sm text-[var(--dim)]">
            Upload a document as Resume with readable text, ticked “Use In Resume”, to enable this.
            You can also analyze one resume at a time from its card above.
          </p>
        ) : (
          <p className="mt-2 text-sm text-[var(--dim)]">
            Analyzing {analyzable.map((d) => d.name).join(", ")}
            {goalsSet
              ? <> against your Goals &amp; Preferences{goals?.targetRoles.trim() ? <> — Target Roles: {goals.targetRoles.trim()}</> : null}.</>
              : <>. Your Goals &amp; Preferences are not set yet, so goal fit cannot be judged — add your target roles there for a sharper analysis.</>}
          </p>
        )}
        {analyze.isPending ? (
          <p role="status" className="mt-2 text-sm text-[var(--dim)]">
            Reading your resume against your goals — this can take a minute.
          </p>
        ) : null}
        {analysisError ? (
          <p role="alert" className="mt-2 text-sm text-[var(--danger)]">{analysisError}</p>
        ) : null}

        {analyses.isPending ? <Loading label="Loading Resume Analysis…" /> : null}
        {analyses.isError ? (
          <LoadError message={analyses.error.message} onRetry={() => void analyses.refetch()} />
        ) : null}
        {analyses.isSuccess && !latestAnalysis && !analyze.isPending ? (
          <div className="mt-4">
            <EmptyNote>No analysis yet. Run Analyze Resume and Jarvis will score it and tell you what to fix first.</EmptyNote>
          </div>
        ) : null}
        {latestAnalysis ? <AnalysisView analysis={latestAnalysis} onChanged={invalidate} /> : null}
        {analysisList.length > 1 ? (
          <div className="mt-4">
            <h3 className="mb-2 text-sm font-semibold text-[var(--text)]">Earlier Analyses</h3>
            <div className="flex flex-col gap-2">
              {analysisList.slice(1).map((a) => (
                <AnalysisRow key={a.id} analysis={a} onChanged={invalidate} />
              ))}
            </div>
          </div>
        ) : null}
      </div>

      <div className="mt-8 border-t border-[var(--border)] pt-6">
        <SectionTitle hint="Built only from facts in your documents and Online Presence, tailored to your goals — your profile links go on the contact line, and it applies the priority fixes from your latest resume analysis wherever your sources support them.">
          Powerful Resume
        </SectionTitle>
        <button type="button" className={primaryBtn}
          disabled={generate.isPending || (usable.length === 0 && usablePresence.length === 0)}
          onClick={() => generate.mutate()}>
          <Sparkles size={16} aria-hidden="true" />
          {generate.isPending ? "Building your resume…" : active ? "Rebuild my powerful resume" : "Build my powerful resume"}
        </button>
        {usable.length === 0 && usablePresence.length === 0 ? (
          <p className="mt-2 text-sm text-[var(--dim)]">
            Add at least one document with readable text, ticked “Use In Resume”, or a profile
            link in Online Presence, to enable this.
          </p>
        ) : (
          <p className="mt-2 text-sm text-[var(--dim)]">
            Using {usable.length} {usable.length === 1 ? "document" : "documents"}
            {usable.length ? `: ${usable.map((d) => d.name).join(", ")}` : ""}
            {includedPresence.length
              ? <>. Online Presence: {includedPresence.map((l) => presenceLabels[l.kind] ?? "Other").join(", ")}</>
              : <>. No Online Presence links yet — add LinkedIn, GitHub, or a portfolio in that tab and they will be used here too.</>}
          </p>
        )}

        {resumes.isPending ? <Loading label="Loading resumes…" /> : null}
        {active ? <ResumeView resume={active} onChanged={invalidate} /> : null}
        {resumeList.length > 1 ? (
          <div className="mt-4">
            <h3 className="mb-2 text-sm font-semibold text-[var(--text)]">Earlier Versions</h3>
            <div className="flex flex-col gap-2">
              {resumeList.filter((r) => r.id !== active?.id).map((r) => (
                <ResumeRow key={r.id} resume={r} onChanged={invalidate} />
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function DocumentCard({ doc, onChanged, analyzing, analyzeBusy, onAnalyze }: {
  doc: Doc; onChanged: () => void;
  analyzing: boolean; analyzeBusy: boolean; onAnalyze: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [savedText, setSavedText] = useState<string | null>(null);
  const [contextDraft, setContextDraft] = useState<string | null>(null);
  const [contextSaved, setContextSaved] = useState(false);
  const context = contextDraft ?? doc.context;
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");
  const [replaceFile, setReplaceFile] = useState<File | null>(null);
  const [replaced, setReplaced] = useState(false);
  const replaceRef = useRef<HTMLInputElement>(null);

  const update = useMutation({
    mutationFn: (args: Parameters<typeof api.updateDocument>[0]) => api.updateDocument(args),
    onSuccess: onChanged,
    onError: (e) => setError(e.message),
  });
  const remove = useMutation({
    mutationFn: () => api.deleteDocument({ id: doc.id }),
    onSuccess: onChanged,
    onError: (e) => setError(e.message),
  });
  const replace = useMutation({
    mutationFn: async (file: File) => {
      const [extractedText, encoded] = await Promise.all([
        extractText(file),
        fileToBase64(file),
      ]);
      return api.replaceDocument({
        id: doc.id, name: file.name, mime: file.type, size: file.size,
        dataBase64: encoded.dataBase64, extractedText,
      });
    },
    onSuccess: (res) => {
      setReplaceFile(null);
      setText(null);
      setSavedText(null);
      setFileUrl(null);
      setReplaced(true);
      setTimeout(() => setReplaced(false), 3000);
      if (res.extractedChars < 40) {
        setError("Replaced, but little text could be read from the new file. Open it and paste the text so Jarvis can use it.");
      } else {
        setError("");
      }
      onChanged();
    },
    onError: (e) => setError(e.message),
  });
  const saveContext = useMutation({
    mutationFn: () => api.updateDocument({ id: doc.id, context }),
    onSuccess: () => {
      setContextDraft(null);
      setContextSaved(true);
      setTimeout(() => setContextSaved(false), 2000);
      onChanged();
    },
    onError: (e) => setError(e.message),
  });

  const toggleOpen = async () => {
    const next = !open;
    setOpen(next);
    if (!next) return;
    // Full text and the file link load on open, not with the list.
    if (text === null) {
      const res = await api.getDocumentText({ id: doc.id }).catch(() => null);
      setText(res?.extractedText ?? "");
      setSavedText(res?.extractedText ?? "");
    }
    if (doc.hasFile && !fileUrl) {
      const res = await api.getDocumentFile({ id: doc.id }).catch(() => null);
      if (res?.url) setFileUrl(res.url);
    }
  };

  const chars = doc.extractedChars;
  return (
    <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
      <div className="flex items-start gap-3">
        <FileText size={20} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--dim)]" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-base font-medium text-[var(--text)]">{doc.name}</p>
          <p className="text-xs text-[var(--dim)]">
            {doc.kind === "resume" ? "Resume" : "Other"} · {fmtSize(doc.size)} · {fmtDate(doc.createdAt)}
            {chars > 40 ? ` · ${chars.toLocaleString()} characters read` : " · no text read yet"}
          </p>
          {doc.isSearchSource ? (
            <p className="mt-1 text-xs font-medium text-[var(--accent)]">
              {doc.needsSourceRead
                ? "Job-portal list — reading it now so role search can use these portals…"
                : `Used In Role Search · ${doc.portalCount} ${doc.portalCount === 1 ? "portal" : "portals"} read from this list`}
            </p>
          ) : null}
        </div>
        <button type="button" className={ghostBtn} onClick={() => void toggleOpen()}
          aria-expanded={open}>
          {open ? "Close" : "Open"}
        </button>
      </div>

      <label className="mt-2 flex cursor-pointer items-center gap-2 text-sm text-[var(--text)]">
        <input type="checkbox" checked={doc.includeInResume}
          onChange={(e) => update.mutate({ id: doc.id, includeInResume: e.target.checked })}
          className="h-4 w-4 accent-[var(--accent)]" />
        Use In Resume
      </label>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className={ghostBtn}
          aria-label={`Replace Document ${doc.name}`}
          disabled={replace.isPending}
          onClick={() => replaceRef.current?.click()}>
          <RefreshCw size={16} aria-hidden="true" />
          {replace.isPending ? "Replacing…" : "Replace"}
        </button>
        <input ref={replaceRef} type="file" className="hidden"
          aria-label={`Choose Replacement File For ${doc.name}`}
          accept=".pdf,.docx,.xlsx,.xlsm,.txt,.md,.markdown,.csv,.rtf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
          onChange={(e) => {
            const file = e.target.files?.[0] ?? null;
            e.target.value = "";
            if (!file) return;
            if (file.size > MAX_BYTES) {
              setError(`${file.name} is over 10 MB and cannot replace this document.`);
              return;
            }
            setError("");
            setReplaceFile(file);
          }} />
        {confirmDelete ? (
          <span className="inline-flex flex-wrap items-center gap-2 text-sm">
            <span className="text-[var(--dim)]">Delete {doc.name}?</span>
            <button type="button" className="font-medium text-[var(--danger)]"
              aria-label={`Confirm Delete Document ${doc.name}`}
              disabled={remove.isPending}
              onClick={() => remove.mutate()}>
              {remove.isPending ? "Deleting…" : "Yes, Delete"}
            </button>
            <button type="button" className="text-[var(--dim)]"
              onClick={() => setConfirmDelete(false)}>Keep</button>
          </span>
        ) : (
          <button type="button" className={ghostBtn}
            aria-label={`Delete Document ${doc.name}`}
            onClick={() => setConfirmDelete(true)}>
            <Trash2 size={16} aria-hidden="true" /> Delete
          </button>
        )}
        {replaced ? (
          <span role="status" className="text-sm text-[var(--accent)]">Replaced</span>
        ) : null}
      </div>
      {replaceFile ? (
        <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-[var(--surface-alt)] px-3 py-2 text-sm">
          <span className="min-w-0 text-[var(--text)]">
            Replace {doc.name} with {replaceFile.name}? Its type, context, and
            “Use In Resume” choice stay; the new file is re-read.
          </span>
          <button type="button" className={primaryBtn}
            aria-label={`Confirm Replace Document ${doc.name}`}
            disabled={replace.isPending}
            onClick={() => replace.mutate(replaceFile)}>
            {replace.isPending ? "Replacing…" : "Yes, Replace"}
          </button>
          <button type="button" className={ghostBtn}
            disabled={replace.isPending}
            onClick={() => setReplaceFile(null)}>
            Cancel
          </button>
        </div>
      ) : null}

      <div className="mt-3">
        <label htmlFor={`doc-context-${doc.id}`} className="mb-1 block text-sm font-medium text-[var(--text)]">
          Your Context For This Document
        </label>
        <textarea {...FIELDS.updateDocument.context} id={`doc-context-${doc.id}`} rows={3}
          aria-label={`Your Context For ${doc.name}`}
          value={context}
          onChange={(e) => { setContextDraft(e.target.value); setContextSaved(false); }}
          placeholder="What should Jarvis know about this document? e.g. what it is, how recent it is, what to emphasize or correct."
          className={`${inputCls} resize-y text-sm`} />
        <div className="mt-2 flex items-center gap-3">
          <button type="button" className={primaryBtn}
            aria-label={`Save Context For ${doc.name}`}
            disabled={saveContext.isPending || context === doc.context}
            onClick={() => saveContext.mutate()}>
            {saveContext.isPending ? "Saving…" : "Save Context"}
          </button>
          {contextSaved ? (
            <span role="status" className="text-sm text-[var(--accent)]">Saved</span>
          ) : null}
          {doc.kind === "resume" ? (
            <button type="button" className={ghostBtn}
              aria-label={`Analyze Resume ${doc.name}`}
              disabled={analyzeBusy || chars <= 40}
              onClick={onAnalyze}>
              <ScanSearch size={16} aria-hidden="true" />
              {analyzing ? "Analyzing…" : "Analyze Resume"}
            </button>
          ) : null}
        </div>
        {doc.kind === "resume" && chars <= 40 ? (
          <p className="mt-1 text-xs text-[var(--dim)]">
            Add readable text to this resume to analyze it.
          </p>
        ) : null}
        {error ? <p role="alert" className="mt-2 text-sm text-[var(--danger)]">{error}</p> : null}
      </div>

      {open ? (
        <div className="mt-3 flex flex-col gap-3">
          {doc.hasFile && fileUrl && !doc.mime.startsWith("image/") ? (
            <a href={fileUrl} target="_blank" rel="noreferrer" download={doc.name}
              className={`${ghostBtn} self-start`}>
              <Download size={16} aria-hidden="true" /> Open Original File
            </a>
          ) : null}
          {fileUrl && doc.mime.startsWith("image/") ? (
            <img src={fileUrl} alt={`Uploaded document ${doc.name}`} className="max-h-[480px] w-full rounded-lg border border-[var(--border)] object-contain" />
          ) : null}
          <div>
            <label htmlFor={`doc-text-${doc.id}`} className="mb-1 block text-sm font-medium text-[var(--text)]">
              Text Jarvis Reads From This Document
            </label>
            <textarea {...FIELDS.updateDocument.extractedText} id={`doc-text-${doc.id}`} rows={8} value={text ?? ""}
              disabled={text === null}
              onChange={(e) => setText(e.target.value)}
              placeholder="Paste the document text here if nothing was read automatically."
              className={`${inputCls} resize-y text-sm`} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={primaryBtn}
              disabled={update.isPending || text === null || text === savedText}
              onClick={() => {
                if (text === null) return;
                update.mutate({ id: doc.id, extractedText: text });
                setSavedText(text);
              }}>
              Save Text
            </button>
            <button type="button" className={ghostBtn}
              onClick={() => update.mutate({ id: doc.id, kind: doc.kind === "resume" ? "other" : "resume" })}>
              Mark as {doc.kind === "resume" ? "Other" : "Resume"}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function scoreTone(score: number): string {
  if (score >= 75) return "var(--accent)";
  if (score >= 55) return "var(--warn)";
  return "var(--danger)";
}

function ScoreBar({ label, score }: { label: string; score: number | null }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-medium text-[var(--text)]">{label}</span>
        <span className="text-sm font-semibold text-[var(--text)]">
          {score === null ? "Not Scored" : `${score}/100`}
        </span>
      </div>
      <div className="mt-1 h-2 overflow-hidden rounded-full bg-[var(--surface-alt)]"
        role="img" aria-label={score === null ? `${label}: not scored` : `${label}: ${score} out of 100`}>
        {score !== null ? (
          <div className="h-full rounded-full"
            style={{ width: `${Math.max(2, Math.min(100, score))}%`, backgroundColor: scoreTone(score) }} />
        ) : null}
      </div>
      {score === null ? (
        <p className="mt-1 text-xs text-[var(--dim)]">Set your Goals &amp; Preferences to score this.</p>
      ) : null}
    </div>
  );
}

function AnalysisSection({ title, md, soft = false }: {
  title: string; md: string; soft?: boolean;
}) {
  if (!md.trim()) return null;
  return (
    <div className={`rounded-[var(--radius)] px-4 py-3 ${soft ? "bg-[var(--accent-soft)]" : "border border-[var(--border)] bg-[var(--surface)]"}`}>
      <h3 className="text-sm font-semibold text-[var(--text)]">{title}</h3>
      <Markdown text={md} className="text-sm text-[var(--text)]" />
    </div>
  );
}

function AnalysisView({ analysis, onChanged }: { analysis: Analysis; onChanged: () => void }) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const remove = useMutation({
    mutationFn: () => api.deleteResumeAnalysis({ id: analysis.id }),
    onSuccess: onChanged,
    onError: () => {},
  });
  return (
    <div className="mt-4">
      <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-4">
        <div className="flex flex-wrap items-start gap-4">
          <div className="shrink-0 text-center">
            <p className="text-4xl font-bold leading-none" style={{ color: scoreTone(analysis.overallScore) }}>
              {analysis.overallScore}
            </p>
            <p className="mt-1 text-xs font-medium text-[var(--dim)]">Overall Score</p>
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-[var(--text)]">{analysis.sourceLabel}</p>
            <p className="text-xs text-[var(--dim)]">
              Analyzed {fmtDate(analysis.createdAt)}
              {analysis.goalsSnapshot ? " · Against Your Goals & Preferences" : " · Goals & Preferences Not Set"}
            </p>
            <p className="mt-2 text-sm leading-relaxed text-[var(--text)]">{analysis.summary}</p>
          </div>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <ScoreBar label="Goal Fit" score={analysis.goalFitScore} />
          <ScoreBar label="ATS Readiness" score={analysis.atsScore} />
          <ScoreBar label="Impact" score={analysis.impactScore} />
          <ScoreBar label="Clarity" score={analysis.clarityScore} />
        </div>
      </div>

      <div className="mt-3 flex flex-col gap-3">
        <AnalysisSection title="Priority Fixes" md={analysis.priorityFixesMd} soft />
        <AnalysisSection title="Alignment With Your Goals" md={analysis.goalAlignmentMd} />
        <div className="grid gap-3 sm:grid-cols-2">
          <AnalysisSection title="Strengths" md={analysis.strengthsMd} />
          <AnalysisSection title="Areas To Improve" md={analysis.improvementsMd} />
        </div>
        <AnalysisSection title="ATS Risks" md={analysis.atsMd} />
        {analysis.missingKeywords.length ? (
          <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
            <h3 className="text-sm font-semibold text-[var(--text)]">Missing Keywords For Your Target Roles</h3>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {analysis.missingKeywords.map((k) => (
                <span key={k} className="rounded-md bg-[var(--surface-alt)] px-2 py-1 text-xs font-medium text-[var(--text)]">
                  {k}
                </span>
              ))}
            </div>
            <p className="mt-2 text-xs text-[var(--dim)]">
              Add only the ones your experience genuinely supports.
            </p>
          </div>
        ) : null}
      </div>

      <div className="mt-2">
        {confirmDelete ? (
          <span className="inline-flex items-center gap-2 text-sm">
            <button type="button" className="font-medium text-[var(--danger)]"
              onClick={() => remove.mutate()}>Yes, delete</button>
            <button type="button" className="text-[var(--dim)]"
              onClick={() => setConfirmDelete(false)}>Keep</button>
          </span>
        ) : (
          <button type="button" className="text-sm text-[var(--dim)] underline"
            onClick={() => setConfirmDelete(true)}>
            Delete Analysis
          </button>
        )}
      </div>
    </div>
  );
}

function AnalysisRow({ analysis, onChanged }: { analysis: Analysis; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold" style={{ color: scoreTone(analysis.overallScore) }}>
          {analysis.overallScore}/100
        </span>
        <span className="min-w-0 truncate text-sm font-medium text-[var(--text)]">{analysis.sourceLabel}</span>
        <span className="text-xs text-[var(--dim)]">{fmtDate(analysis.createdAt)}</span>
        <span className="flex-1" />
        <button type="button" className={ghostBtn} aria-expanded={open}
          onClick={() => setOpen((o) => !o)}>
          {open ? "Hide" : "View"}
        </button>
      </div>
      {open ? <AnalysisView analysis={analysis} onChanged={onChanged} /> : null}
    </div>
  );
}

function ResumeView({ resume, onChanged }: { resume: Resume; onChanged: () => void }) {
  const [copied, setCopied] = useState(false);
  const download = () => {
    const blob = new Blob([resume.contentMd], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "resume.md";
    a.click();
    URL.revokeObjectURL(url);
  };
  const copy = async () => {
    await navigator.clipboard.writeText(resume.contentMd).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-[var(--text)]">{resume.title}</span>
        <span className="rounded-md bg-[var(--accent-soft)] px-2 py-0.5 text-xs font-medium text-[var(--accent)]">
          Active
        </span>
        <span className="text-xs text-[var(--dim)]">{fmtDate(resume.createdAt)}</span>
        <span className="flex-1" />
        <button type="button" className={ghostBtn} onClick={() => void copy()}>
          {copied ? "Copied" : "Copy"}
        </button>
        <button type="button" className={ghostBtn} onClick={download}>
          <Download size={16} aria-hidden="true" /> Download
        </button>
      </div>
      <div className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-5 py-5">
        <Markdown text={resume.contentMd} className="font-serif-display text-[15px] text-[var(--text)]" />
      </div>
      {resume.improvementsMd ? (
        <div className="mt-4 rounded-[var(--radius)] bg-[var(--accent-soft)] px-4 py-3">
          <h3 className="text-sm font-semibold text-[var(--text)]">Ways to make it stronger</h3>
          <Markdown text={resume.improvementsMd} className="text-sm text-[var(--text)]" />
        </div>
      ) : null}
      {resume.gapsMd ? (
        <div className="mt-3 rounded-[var(--radius)] bg-[var(--warn-soft)] px-4 py-3">
          <h3 className="text-sm font-semibold text-[var(--text)]">Gaps &amp; questions for you</h3>
          <Markdown text={resume.gapsMd} className="text-sm text-[var(--text)]" />
        </div>
      ) : null}
      <ResumeRowActions resume={resume} onChanged={onChanged} hideActivate />
    </div>
  );
}

function ResumeRow({ resume, onChanged }: { resume: Resume; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-[var(--text)]">{resume.title}</span>
        <span className="text-xs text-[var(--dim)]">{fmtDate(resume.createdAt)}</span>
        <span className="flex-1" />
        <button type="button" className={ghostBtn} aria-expanded={open}
          onClick={() => setOpen((o) => !o)}>
          {open ? "Hide" : "View"}
        </button>
      </div>
      {open ? (
        <div className="mt-3 border-t border-[var(--border)] pt-3">
          <Markdown text={resume.contentMd} className="font-serif-display text-[15px] text-[var(--text)]" />
        </div>
      ) : null}
      <ResumeRowActions resume={resume} onChanged={onChanged} />
    </div>
  );
}

function ResumeRowActions({ resume, onChanged, hideActivate = false }: {
  resume: Resume; onChanged: () => void; hideActivate?: boolean;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const activate = useMutation({
    mutationFn: () => api.setActiveResume({ id: resume.id }),
    onSuccess: onChanged,
    onError: () => {},
  });
  const remove = useMutation({
    mutationFn: () => api.deleteResume({ id: resume.id }),
    onSuccess: onChanged,
    onError: () => {},
  });
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      {!hideActivate && !resume.isActive ? (
        <button type="button" className={ghostBtn} onClick={() => activate.mutate()}>
          Make active
        </button>
      ) : null}
      {confirmDelete ? (
        <span className="inline-flex items-center gap-2 text-sm">
          <button type="button" className="font-medium text-[var(--danger)]"
            onClick={() => remove.mutate()}>Yes, delete</button>
          <button type="button" className="text-[var(--dim)]"
            onClick={() => setConfirmDelete(false)}>Keep</button>
        </span>
      ) : (
        <button type="button" className="text-sm text-[var(--dim)] underline"
          onClick={() => setConfirmDelete(true)}>
          Delete version
        </button>
      )}
    </div>
  );
}
