"use client";

import { useState } from "react";

type Whose = "own" | "passed_on";
const LABEL: Record<Whose, string> = { own: "my own", passed_on: "passed on" };

/** Two buttons beside a note card: whose idea it was. Saved at once; the other button changes the answer. */
export default function WhoseTag({ cardId, whose }: { cardId: number; whose: Whose | null }) {
  const [now, setNow] = useState<Whose | null>(whose);
  const [error, setError] = useState("");
  async function pick(w: Whose) {
    setError("");
    const res = await fetch("/api/notice", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ cardId, whose: w }) });
    if (res.ok) setNow(w); else setError(`not saved (HTTP ${res.status})`);
  }
  return (
    <span className="small">
      {(Object.keys(LABEL) as Whose[]).map((w) => <button key={w} type="button" className="link-button small" style={{ marginRight: 8, fontWeight: now === w ? 700 : 400, textDecoration: now === w ? "none" : undefined }} onClick={() => pick(w)}>{now === w ? "✓ " : ""}{LABEL[w]}</button>)}
      {error && <span className="neg">{error}</span>}
    </span>
  );
}
