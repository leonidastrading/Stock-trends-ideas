import { notFound } from "next/navigation";
import { hasDatabase } from "@/lib/db";
import { fmtEtAgo } from "@/lib/time";
import { thoughtsFor, type Thought } from "@/lib/scout/thoughts";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const STEP: Record<string, string> = {
  inbox: "Reading the document and pulling out its ideas",
  image_read: "Reading the document's images",
  research: "Researching the idea and writing the card",
  rethink: "Rethinking the card after the fact check",
};

/** The reply is JSON; shown indented so it can be read. */
const pretty = (s: string) => { try { return JSON.stringify(JSON.parse(s), null, 2); } catch { return s; } };

function Step({ t }: { t: Thought }) {
  return (
    <section className="card">
      <h2>{STEP[t.purpose] ?? t.purpose.replace(/_/g, " ")}</h2>
      <p className="small muted">{fmtEtAgo(t.at)} · {t.model}</p>
      <h3>Thinking</h3>
      {t.thinking.trim() ? <div className="small" style={{ whiteSpace: "pre-wrap" }}>{t.thinking}</div> : <p className="small muted">The model returned no thinking for this step (it answered straight away).</p>}
      <details><summary className="small">What it concluded (its full reply)</summary><pre className="small" style={{ whiteSpace: "pre-wrap" }}>{pretty(t.reply)}</pre></details>
    </section>
  );
}

export default async function ThinkingPage({ params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0 || !hasDatabase()) notFound();
  const { reading, research } = await thoughtsFor(id);
  return (
    <main>
      <h1>How the scout thought it through</h1>
      <p className="small muted">Research request #{id} · <a href="/research">back to Research</a>. The thinking is the summary the model returns of its reasoning, step by step.</p>
      {reading.length + research.length === 0 && <p className="small muted">No thinking was kept for this request (it was asked before thinking was kept, or no model was called).</p>}
      {reading.map((t) => <Step key={t.id} t={t} />)}
      {research.map((t) => <Step key={t.id} t={t} />)}
    </main>
  );
}
