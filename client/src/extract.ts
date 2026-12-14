// Client-side text extraction for uploaded documents.
// PDF: minimal stream parser (FlateDecode + Tj/TJ text operators + ToUnicode
// maps) — enough for typical generated resumes; the UI offers paste fallback.
// DOCX/XLSX: manual unzip. Plain text direct. Images return "" — server
// transcribes. A spreadsheet (e.g. a job-portal list) comes out as
// tab-separated rows with the header first, so the server can read the
// Name/URL/category columns back.

export function isSpreadsheet(name: string, mime: string): boolean {
  return /\.(xlsx|xlsm|csv)$/i.test(name)
    || mime.includes("spreadsheetml") || mime === "text/csv";
}

export async function extractText(file: File): Promise<string> {
  const name = file.name.toLowerCase();
  try {
    if (name.endsWith(".pdf") || file.type === "application/pdf") return await extractPdf(file);
    if (name.endsWith(".docx")) return await extractDocx(file);
    if (/\.(xlsx|xlsm)$/.test(name) || file.type.includes("spreadsheetml")) {
      return await extractXlsx(new Uint8Array(await file.arrayBuffer()));
    }
    if (/\.(txt|md|markdown|csv|json|rtf|log)$/.test(name) || file.type.startsWith("text/")) {
      const raw = await file.text();
      return name.endsWith(".rtf") ? stripRtf(raw) : raw;
    }
  } catch {
    return "";
  }
  return "";
}

// Same extraction for a stored file fetched back from the space — used to
// read a spreadsheet that was uploaded before spreadsheets were readable.
export async function extractTextFromBuffer(
  buffer: ArrayBuffer, name: string, mime: string,
): Promise<string> {
  const lower = name.toLowerCase();
  try {
    if (/\.(xlsx|xlsm)$/.test(lower) || mime.includes("spreadsheetml")) {
      return await extractXlsx(new Uint8Array(buffer));
    }
    if (lower.endsWith(".csv") || mime === "text/csv") {
      return new TextDecoder().decode(buffer);
    }
    if (lower.endsWith(".docx")) {
      const xml = await unzipEntry(new Uint8Array(buffer), "word/document.xml");
      return xml ? docxXmlToText(xml) : "";
    }
  } catch {
    return "";
  }
  return "";
}

function stripRtf(raw: string): string {
  return raw
    .replace(/\\par[d]?\b/g, "\n")
    .replace(/\{\\[^{}]*\}/g, " ")
    .replace(/\\[a-z]+-?\d*\s?/g, "")
    .replace(/[{}]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// --------------------------------------------------------------------- PDF

async function inflate(data: Uint8Array, format: "deflate" | "deflate-raw"): Promise<Uint8Array | null> {
  try {
    const stream = new Blob([data.slice().buffer as ArrayBuffer])
      .stream()
      .pipeThrough(new DecompressionStream(format));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

function latin1(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 1) {
    parts.push(String.fromCharCode(bytes[i] ?? 0));
  }
  return parts.join("");
}

async function extractPdf(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const raw = latin1(bytes);
  const streams: string[] = [];
  const streamRe = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = streamRe.exec(raw)) !== null) {
    const start = m.index + m[0].length;
    const end = raw.indexOf("endstream", start);
    if (end < 0) break;
    let dataEnd = end;
    if (raw[dataEnd - 1] === "\n") dataEnd -= 1;
    if (raw[dataEnd - 1] === "\r") dataEnd -= 1;
    const data = bytes.subarray(start, dataEnd);
    const inflated = (await inflate(data, "deflate")) ?? (await inflate(data, "deflate-raw"));
    streams.push(inflated ? latin1(inflated) : latin1(data));
    streamRe.lastIndex = end + 9;
  }

  // ToUnicode CMaps: glyph code (hex) -> unicode string.
  const cmap = new Map<number, string>();
  for (const s of streams) {
    if (!s.includes("beginbf")) continue;
    for (const bf of s.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const code = parseInt(bf[1] ?? "", 16);
      const uni = bf[2] ?? "";
      if (uni.length % 4 === 0 && uni.length >= 4) {
        let str = "";
        for (let i = 0; i < uni.length; i += 4) {
          str += String.fromCharCode(parseInt(uni.slice(i, i + 4), 16));
        }
        if (!cmap.has(code)) cmap.set(code, str);
      }
    }
    for (const range of s.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const from = parseInt(range[1] ?? "", 16);
      const to = parseInt(range[2] ?? "", 16);
      const base = parseInt((range[3] ?? "").slice(-4), 16);
      if (to - from >= 0 && to - from < 512) {
        for (let c = from; c <= to; c += 1) {
          if (!cmap.has(c)) cmap.set(c, String.fromCharCode(base + (c - from)));
        }
      }
    }
  }

  const decodeBytes = (data: number[]): string => {
    // UTF-16BE with BOM.
    if (data.length >= 2 && data[0] === 0xfe && data[1] === 0xff) {
      let out = "";
      for (let i = 2; i + 1 < data.length; i += 2) {
        out += String.fromCharCode(((data[i] ?? 0) << 8) | (data[i + 1] ?? 0));
      }
      return out;
    }
    // Two-byte glyph codes through the ToUnicode map, when they line up.
    if (cmap.size > 0 && data.length >= 2 && data.length % 2 === 0) {
      let hits = 0;
      let out = "";
      for (let i = 0; i + 1 < data.length; i += 2) {
        const code = ((data[i] ?? 0) << 8) | (data[i + 1] ?? 0);
        const mapped = cmap.get(code);
        if (mapped !== undefined) { hits += 1; out += mapped; }
        else out += String.fromCharCode(data[i + 1] ?? 0);
      }
      if (hits >= Math.max(1, data.length / 4)) return out;
    }
    return data.map((b) => String.fromCharCode(b)).join("");
  };

  const literalBytes = (s: string): number[] => {
    const out: number[] = [];
    for (let i = 0; i < s.length; i += 1) {
      const ch = s[i] ?? "";
      if (ch === "\\" && i + 1 < s.length) {
        const next = s[i + 1] ?? "";
        const escapes: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12, "(": 40, ")": 41, "\\": 92 };
        if (next in escapes) { out.push(escapes[next] ?? 0); i += 1; continue; }
        if (/[0-7]/.test(next)) {
          let oct = next;
          while (oct.length < 3 && /[0-7]/.test(s[i + 1 + oct.length] ?? "")) {
            oct += s[i + 1 + oct.length];
          }
          out.push(parseInt(oct, 8) & 0xff);
          i += oct.length;
          continue;
        }
        if (next === "\n" || next === "\r") { i += 1; continue; }
        out.push(next.charCodeAt(0));
        i += 1;
        continue;
      }
      out.push(ch.charCodeAt(0) & 0xff);
    }
    return out;
  };

  const hexBytes = (hex: string): number[] => {
    const clean = hex.replace(/\s+/g, "");
    const padded = clean.length % 2 ? `${clean}0` : clean;
    const out: number[] = [];
    for (let i = 0; i < padded.length; i += 2) out.push(parseInt(padded.slice(i, i + 2), 16));
    return out;
  };

  const pages: string[] = [];
  for (const s of streams) {
    if (!/\bBT\b/.test(s) || !/(Tj|TJ)/.test(s)) continue;
    let text = "";
    // Tokenize: literal strings, hex strings, arrays, numbers, operators.
    const tokenRe = /\((?:\\.|[^\\()])*\)|<([0-9A-Fa-f\s]+)>|\[((?:[^\[\]]|\((?:\\.|[^\\()])*\))*)\]|(-?\d+(?:\.\d+)?)|([A-Za-z'"*]{1,3})/g;
    let pending: string[] = [];
    let t: RegExpExecArray | null;
    while ((t = tokenRe.exec(s)) !== null) {
      const tok = t[0];
      if (tok.startsWith("(")) {
        pending.push(decodeBytes(literalBytes(tok.slice(1, -1))));
      } else if (tok.startsWith("<") && t[1] !== undefined) {
        pending.push(decodeBytes(hexBytes(t[1])));
      } else if (tok.startsWith("[")) {
        const inner = t[2] ?? "";
        let arrText = "";
        const innerRe = /\((?:\\.|[^\\()])*\)|<([0-9A-Fa-f\s]+)>|(-?\d+(?:\.\d+)?)/g;
        let im: RegExpExecArray | null;
        while ((im = innerRe.exec(inner)) !== null) {
          if (im[0].startsWith("(")) arrText += decodeBytes(literalBytes(im[0].slice(1, -1)));
          else if (im[1] !== undefined) arrText += decodeBytes(hexBytes(im[1]));
          else if (im[2] !== undefined && parseFloat(im[2]) < -120) arrText += " ";
        }
        pending.push(arrText);
      } else if (t[4] !== undefined) {
        const op = t[4];
        if (op === "Tj" || op === "TJ" || op === "'" || op === '"') {
          if (op === "'" || op === '"') text += "\n";
          text += pending.join("");
          pending = [];
        } else if (op === "Td" || op === "TD" || op === "T*") {
          text += "\n";
          pending = [];
        } else if (op === "ET") {
          text += "\n";
          pending = [];
        }
      }
    }
    const cleaned = text
      .replace(/[ \t]+/g, " ")
      .replace(/ ?\n ?/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (cleaned) pages.push(cleaned);
  }

  const result = pages.join("\n\n").trim();
  if (!result) return "";
  const printable = [...result].filter((c) => c >= " " || c === "\n" || c === "\t").length;
  return printable / result.length > 0.85 ? result : "";
}

// -------------------------------------------------------------------- DOCX

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

function docxXmlToText(xml: Uint8Array): string {
  const text = decodeXmlEntities(
    new TextDecoder().decode(xml)
      .replace(/<w:tab[^>]*\/>/g, "\t")
      .replace(/<w:br[^>]*\/>/g, "\n")
      .replace(/<\/w:p>/g, "\n")
      .replace(/<[^>]+>/g, ""),
  );
  return text.replace(/\n{3,}/g, "\n\n").trim();
}

async function extractDocx(file: File): Promise<string> {
  const buf = new Uint8Array(await file.arrayBuffer());
  const xml = await unzipEntry(buf, "word/document.xml");
  return xml ? docxXmlToText(xml) : "";
}

// -------------------------------------------------------------------- XLSX

async function extractXlsx(buf: Uint8Array): Promise<string> {
  const entries = await unzipEntries(buf, (name) =>
    name === "xl/sharedStrings.xml" || name === "xl/workbook.xml"
    || /^xl\/worksheets\/sheet\d+\.xml$/.test(name)
    || /^xl\/worksheets\/_rels\/sheet\d+\.xml\.rels$/.test(name));
  const decoder = new TextDecoder();
  const read = (name: string) => {
    const data = entries.get(name);
    return data ? decoder.decode(data) : "";
  };

  // Shared strings: each <si> is one cell value, possibly split into runs.
  const shared: string[] = [];
  for (const si of read("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)) {
    const parts = [...(si[1] ?? "").matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)]
      .map((t) => decodeXmlEntities(t[1] ?? ""));
    shared.push(parts.join(""));
  }

  const sheetNames = [...read("xl/workbook.xml").matchAll(/<sheet[^>]*\bname="([^"]*)"/g)]
    .map((m) => decodeXmlEntities(m[1] ?? ""));
  const sheetFiles = [...entries.keys()]
    .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  const out: string[] = [];
  sheetFiles.forEach((file, sheetIndex) => {
    const xml = read(file);
    const rows: string[] = [];
    for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells: string[] = [];
      for (const cell of (rowMatch[1] ?? "").matchAll(
        /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = cell[1] ?? "";
        const inner = cell[2] ?? "";
        const type = attrs.match(/\bt="([^"]*)"/)?.[1] ?? "";
        let value = "";
        if (type === "inlineStr") {
          value = [...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)]
            .map((t) => decodeXmlEntities(t[1] ?? "")).join("");
        } else {
          const v = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? "";
          value = type === "s"
            ? (shared[parseInt(v, 10)] ?? "")
            : decodeXmlEntities(v);
        }
        cells.push(value.replace(/[\t\r\n]+/g, " ").trim());
      }
      while (cells.length && !cells[cells.length - 1]) cells.pop();
      if (cells.some(Boolean)) rows.push(cells.join("\t"));
      if (rows.length >= 2000) break;
    }
    // Hyperlink targets that are not already visible as cell text.
    const relsName = file.replace("xl/worksheets/", "xl/worksheets/_rels/") + ".rels";
    const joined = rows.join("\n").replace(/\/+(\s|$)/gm, "$1");
    for (const rel of read(relsName).matchAll(/\bTarget="(https?:\/\/[^"]+)"/g)) {
      const target = decodeXmlEntities(rel[1] ?? "");
      if (target && !joined.includes(target.replace(/\/+$/, ""))) rows.push(target);
    }
    if (rows.length) {
      if (sheetFiles.length > 1 && sheetNames[sheetIndex]) {
        out.push(`## ${sheetNames[sheetIndex]}`);
      }
      out.push(...rows);
    }
  });
  return out.join("\n").trim();
}

// Minimal ZIP reader: walks the central directory and inflates the
// entries the caller wants.
async function unzipEntries(
  buf: Uint8Array, wanted: (name: string) => boolean,
): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>();
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return out;
  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder();
  for (let n = 0; n < count; n += 1) {
    if (view.getUint32(offset, true) !== 0x02014b50) return out;
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(buf.subarray(offset + 46, offset + 46 + nameLen));
    offset += 46 + nameLen + extraLen + commentLen;
    if (!wanted(name)) continue;
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compressed = buf.subarray(dataStart, dataStart + compressedSize);
    if (method === 0) out.set(name, compressed.slice());
    else if (method === 8) {
      const inflated = await inflate(compressed, "deflate-raw");
      if (inflated) out.set(name, inflated);
    }
  }
  return out;
}

async function unzipEntry(buf: Uint8Array, wanted: string): Promise<Uint8Array | null> {
  const entries = await unzipEntries(buf, (name) => name === wanted);
  return entries.get(wanted) ?? null;
}
