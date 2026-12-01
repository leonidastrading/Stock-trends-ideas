"use client";
/** Settings → Phone alerts: which kinds of alert are pushed to the ntfy app. Every kind is on unless switched off. */
import { useState } from "react";
import { PUSH_CATEGORIES, type PushCategory } from "@/lib/push-categories";

export default function PushSettings({ initialOff, configured }: { initialOff: PushCategory[]; configured: boolean }) {
  const [off, setOff] = useState<Set<PushCategory>>(new Set(initialOff));
  const [saved, setSaved] = useState<Set<PushCategory>>(new Set(initialOff));
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const changed = off.size !== saved.size || [...off].some((x) => !saved.has(x));
  const toggle = (id: PushCategory) => setOff((o) => { const n = new Set(o); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  async function save(test: boolean) {
    setBusy(true); setMsg(null);
    const res = await fetch("/api/settings/push", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ off: [...off], test }) });
    const j = await res.json().catch(() => ({ errors: [`HTTP ${res.status}`] }));
    setBusy(false);
    if (res.ok && j.ok) { setSaved(new Set(off)); setMsg(j.note ?? (test ? (j.tested ? "Saved. A test alert is on its way to your phone." : "Saved.") : "Saved. Takes effect within a minute.")); }
    else setMsg((j.errors ?? ["failed"]).join("; "));
  }
  return (
    <>
      <p className="small secondary" style={{ marginTop: 0 }}>
        What is pushed to the ntfy app on your phone. Switching a kind off stops new alerts of that kind; nothing else about the scout changes.
        {configured ? "" : " Alerts are not being sent at all: NTFY_TOPIC is not set in Vercel."}
      </p>
      <div className="toolbar">
        <span className="filter-links small">
          <button type="button" className="chip" onClick={() => setOff(new Set())}>All on</button>
          <button type="button" className="chip" onClick={() => setOff(new Set(PUSH_CATEGORIES.map((c) => c.id)))}>All off</button>
          <span className="muted">{PUSH_CATEGORIES.length - off.size} of {PUSH_CATEGORIES.length} on</span>
        </span>
      </div>
      <div className="fields">
        {PUSH_CATEGORIES.map((c) => (
          <label className="field" key={c.id}>
            <span className="field-label">{c.label}</span>
            <span className="inline"><input type="checkbox" checked={!off.has(c.id)} onChange={() => toggle(c.id)} /> {c.about}</span>
          </label>
        ))}
      </div>
      <div className="actions">
        <button className="primary" type="button" disabled={busy || !changed} onClick={() => save(false)}>Save</button>
        <button type="button" disabled={busy || !configured} onClick={() => save(true)}>Save and send a test</button>
        {msg && <span className="small secondary">{msg}</span>}
      </div>
    </>
  );
}
