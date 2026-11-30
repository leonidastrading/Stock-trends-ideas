"use client";

import { useState } from "react";

async function post(body: unknown): Promise<string | null> {
  const res = await fetch("/api/book", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await res.json().catch(() => ({ errors: [`HTTP ${res.status}`] }));
  return res.ok && j.ok ? null : (j.errors ?? ["failed"]).join("; ");
}

export function AccountForm() {
  const [name, setName] = useState(""), [broker, setBroker] = useState("");
  const [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  return (
    <form className="inline" onSubmit={async (e) => { e.preventDefault(); setBusy(true); const p = await post({ action: "account", name, broker: broker || undefined }); setBusy(false); if (p) setErr(p); else location.reload(); }}>
      <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="live account name" />
      <input value={broker} onChange={(e) => setBroker(e.target.value)} placeholder="broker (optional)" />
      <button type="submit" disabled={busy}>Add live account</button>
      {err && <span className="small neg">{err}</span>}
    </form>
  );
}

const nowLocal = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };

export function FillForm({ accounts }: { accounts: Array<{ id: number; name: string }> }) {
  const [f, setF] = useState({ accountId: accounts[0]?.id ?? 0, cardId: "", symbol: "", side: "buy", qty: "", price: "", fees: "0", orderAt: nowLocal(), filledAt: nowLocal(), borrow: "", accountValue: "", note: "" });
  const [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <form className="toolbar" style={{ flexWrap: "wrap", gap: 6, margin: "8px 0" }} onSubmit={async (e) => {
      e.preventDefault(); setBusy(true);
      const p = await post({ action: "fill", accountId: Number(f.accountId), cardId: f.cardId ? Number(f.cardId) : null, symbol: f.symbol, side: f.side, qty: Number(f.qty), price: Number(f.price), fees: Number(f.fees || 0),
        orderAt: new Date(f.orderAt).toISOString(), filledAt: new Date(f.filledAt).toISOString(), borrow: f.borrow || null, accountValue: f.accountValue ? Number(f.accountValue) : null, note: f.note || null });
      setBusy(false); if (p) setErr(p); else location.reload();
    }}>
      <select value={f.accountId} onChange={set("accountId")}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
      <input value={f.cardId} onChange={set("cardId")} placeholder="card # (optional)" style={{ width: 110 }} />
      <input required value={f.symbol} onChange={(e) => setF({ ...f, symbol: e.target.value.toUpperCase() })} placeholder="symbol" style={{ width: 80 }} />
      <select value={f.side} onChange={set("side")}><option value="buy">buy</option><option value="sell">sell</option><option value="short">short</option><option value="cover">cover</option></select>
      <input required value={f.qty} onChange={set("qty")} placeholder="shares" style={{ width: 80 }} />
      <input required value={f.price} onChange={set("price")} placeholder="fill price" style={{ width: 90 }} />
      <input value={f.fees} onChange={set("fees")} placeholder="fees" style={{ width: 70 }} />
      <label className="small">ordered <input type="datetime-local" required value={f.orderAt} onChange={set("orderAt")} /></label>
      <label className="small">filled <input type="datetime-local" required value={f.filledAt} onChange={set("filledAt")} /></label>
      {f.side === "short" && <select required value={f.borrow} onChange={set("borrow")}><option value="">borrow?</option><option value="easy">easy to borrow</option><option value="hard">hard to borrow</option><option value="not_shortable">not shortable</option></select>}
      <input value={f.accountValue} onChange={set("accountValue")} placeholder="account value at order" style={{ width: 160 }} />
      <input value={f.note} onChange={set("note")} placeholder="note" />
      <button className="primary" type="submit" disabled={busy}>Record fill</button>
      {err && <span className="small neg">{err}</span>}
    </form>
  );
}
