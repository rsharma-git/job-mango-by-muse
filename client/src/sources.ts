import { api } from "./api";
import { extractTextFromBuffer } from "./extract";

// A job-portal spreadsheet uploaded before spreadsheets could be read has
// no extracted text, so role search cannot see its portals. The stored
// file is still here: fetch it back, read it in the browser, and save the
// text onto the document. After that, scheduled runs use the portals too.
//
// This must never make opening the space feel hung: the automatic attempt
// is deferred until after the tab has painted, the file fetch times out
// instead of waiting forever, and each document is auto-attempted at most
// once per session — so a shell reload can never loop the read. A manual
// Run Now passes force to retry a document whose automatic read failed.
const inFlight = new Map<number, Promise<boolean>>();
const attempted = new Set<number>();

export type SourceDocRef = {
  id: number; name: string; mime: string; needsSourceRead: boolean;
};

function sessionAttempted(id: number): boolean {
  if (attempted.has(id)) return true;
  try {
    return window.sessionStorage.getItem(`the-search:source-read:${id}`) === "1";
  } catch {
    return false;
  }
}

function markAttempted(id: number) {
  attempted.add(id);
  try {
    window.sessionStorage.setItem(`the-search:source-read:${id}`, "1");
  } catch {
    // Storage unavailable — the in-memory set still bounds this session.
  }
}

async function readOne(doc: SourceDocRef): Promise<boolean> {
  try {
    const file = await api.getDocumentFile({ id: doc.id });
    if (!file.url) return false;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 20_000);
    let buffer: ArrayBuffer;
    try {
      const response = await fetch(file.url, { signal: controller.signal });
      if (!response.ok) return false;
      buffer = await response.arrayBuffer();
    } finally {
      window.clearTimeout(timer);
    }
    const text = await extractTextFromBuffer(buffer, doc.name, doc.mime);
    if (text.trim().length < 40) return false;
    await api.updateDocument({ id: doc.id, extractedText: text.slice(0, 190_000) });
    return true;
  } catch {
    return false;
  }
}

export async function ensureSourceDocsRead(
  docs: SourceDocRef[],
  opts: { force?: boolean } = {},
): Promise<number> {
  const pending = docs.filter(
    (d) => d.needsSourceRead && (opts.force || !sessionAttempted(d.id)),
  );
  if (!pending.length) return 0;
  if (!opts.force) {
    // Let the tab paint and settle first; this is background catch-up,
    // not something opening Documents or Search Agent should wait on.
    await new Promise((resolve) => window.setTimeout(resolve, 900));
  }
  let read = 0;
  for (const doc of pending) {
    markAttempted(doc.id);
    let job = inFlight.get(doc.id);
    if (!job) {
      job = readOne(doc).finally(() => inFlight.delete(doc.id));
      inFlight.set(doc.id, job);
    }
    if (await job) read += 1;
  }
  return read;
}
