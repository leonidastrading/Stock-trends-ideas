"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ACCEPT, readFiles, type Step } from "@/lib/files/read-files";

/** What an investigation can take in at most (the API's limit is 300,000 characters). */
const MAX_CHARS = 280_000;

/** A follow-up investigation: a new question and/or documents, starting from this report's findings, with fresh record lookups. */
export default function DigDeeper({ id, previous, suggestions }: { id: number; previous: string; suggestions: string[] }) {
  const [q, setQ] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [steps, setSteps] = useState<Step[]>([]);
  const [state, setState] = useState<"idle" | "busy" | "started" | string>("idle");
  const router = useRouter();
  const add = (list: FileList | File[] | null) => { if (list?.length) setFiles((old) => [...old, ...Array.from(list)]); };
  async function go(e?: React.FormEvent) {
    e?.preventDefault();
    if (!q.trim() && !files.length) return;
    setState("busy"); setSteps([]);
    try {
      // Files are read in the browser (images and scanned PDFs by the model), then sent as text with the question.
      const parts = files.length ? await readFiles(files, setSteps) : [];
      const docs = parts.filter((p) => p.text.trim()).map((p) => `=== Uploaded file: ${p.name} ===\n${p.text.trim()}`).join("\n\n");
      if (files.length && !docs && !q.trim()) throw new Error("nothing readable in the files");
      const ask = q.trim() || "What do the uploaded documents add to or change in these findings?";
      // The earlier findings go before the documents, so a cut for length falls on the end of the documents.
      let text = `Follow-up to investigation #${id}. New question: ${ask}\n\nWhat the earlier investigation found (build on it; do not repeat lookups that already came back empty unless the question needs them):\n${previous}${docs ? `\n\nDocuments Vadim uploaded for this follow-up:\n${docs}` : ""}`;
      if (text.length > MAX_CHARS) text = `${text.slice(0, MAX_CHARS)}\n\n[cut: ${text.length.toLocaleString("en-US")} characters; the first ${MAX_CHARS.toLocaleString("en-US")} were sent]`;
      const res = await fetch("/api/investigate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
      const j = await res.json().catch(() => ({ errors: [`HTTP ${res.status}`] }));
      if (!res.ok || !j.ok) throw new Error((j.errors ?? ["failed"]).join("; "));
      setState("started"); setQ(""); setFiles([]); router.refresh(); window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      setState(err instanceof Error ? err.message : String(err));
    }
  }
  const busy = state === "busy";
  return (
    <form onSubmit={go} className="dig-deeper" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); add(e.dataTransfer.files); }}>
      <div className="small"><b>Dig deeper</b> <span className="muted">a new investigation from a follow-up question or documents; it starts from these findings and pulls fresh records</span></div>
      {suggestions.length > 0 && (
        <div className="chips small">{suggestions.slice(0, 4).map((s) => <button key={s} type="button" className="chip" onClick={() => setQ(s)}>{s.length > 90 ? `${s.slice(0, 88)}…` : s}</button>)}</div>
      )}
      <div className="toolbar" style={{ margin: "6px 0 0" }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} onPaste={(e) => { const pasted = [...e.clipboardData.files]; if (pasted.length) { e.preventDefault(); add(pasted); } }} placeholder="e.g. Ares Capital (NASDAQ: ARCC), not Arabian Cement: what does the record show?" style={{ flex: 1, minWidth: 260 }} disabled={busy} />
        <input type="file" multiple accept={ACCEPT} onChange={(e) => { add(e.target.files); e.target.value = ""; }} disabled={busy} aria-label="Upload documents" />
        <button className="primary" type="submit" disabled={busy || (!q.trim() && !files.length)}>{busy ? (steps.some((s) => s.state === "reading") ? "Reading files…" : "Starting…") : "Investigate"}</button>
      </div>
      {files.length > 0 && (
        <div className="small" style={{ margin: "6px 0" }}>
          {files.map((f, i) => (
            <span key={`${f.name}-${i}`} className="tag" style={{ marginRight: 6 }}>
              {f.name}
              {!busy && <button type="button" className="link-button" aria-label={`remove ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}> ✕</button>}
            </span>
          ))}
        </div>
      )}
      {steps.some((s) => s.state === "failed" || s.state === "skipped") && (
        <ul className="small" style={{ margin: "6px 0 0", paddingLeft: 18 }}>
          {steps.filter((s) => s.state === "failed" || s.state === "skipped").map((s, i) => <li key={i} className={s.state === "failed" ? "neg" : "muted"}>{s.name}{s.note ? ` · ${s.note}` : ""}</li>)}
        </ul>
      )}
      {state === "started" && <p className="small">Started: the new investigation is at the top of this page (2-5 minutes).</p>}
      {state !== "idle" && !busy && state !== "started" && <p className="small neg">{state}</p>}
    </form>
  );
}
