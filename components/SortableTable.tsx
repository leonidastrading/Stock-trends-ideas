"use client";

import { useState, type CSSProperties, type ReactNode } from "react";

export interface SortCell { node: ReactNode; sort?: number | string | null; className?: string; title?: string; style?: CSSProperties }
export interface SortHeader { label: string; num?: boolean; title?: string }

/**
 * A table whose columns sort on a click of the header (again to reverse; a third time back to the page's own order).
 * Cells are rendered on the server and passed in with the value they sort by; a cell with no value sorts last.
 */
export default function SortableTable({ headers, rows }: { headers: SortHeader[]; rows: Array<{ key: string; cells: SortCell[] }> }) {
  const [by, setBy] = useState<{ col: number; dir: 1 | -1 } | null>(null);
  const click = (col: number) => setBy((b) => (!b || b.col !== col ? { col, dir: headers[col].num ? -1 : 1 } : b.dir === (headers[col].num ? -1 : 1) ? { col, dir: b.dir === 1 ? -1 : 1 } : null));
  const shown = by === null ? rows : rows.slice().sort((a, b) => {
    const x = a.cells[by.col]?.sort ?? null, y = b.cells[by.col]?.sort ?? null;
    if (x === null || y === null) return x === null ? (y === null ? 0 : 1) : -1;
    return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y))) * by.dir;
  });
  return (
    <div className="table-wrap"><table>
      <thead><tr>{headers.map((h, i) => (
        <th key={h.label} className={h.num ? "num" : undefined} title={h.title ?? "Click to sort"} onClick={() => click(i)} style={{ cursor: "pointer", whiteSpace: "nowrap", userSelect: "none" }}>
          {h.label}{by?.col === i ? (by.dir === 1 ? " ▲" : " ▼") : ""}
        </th>
      ))}</tr></thead>
      <tbody>{shown.map((r) => (
        <tr key={r.key}>{r.cells.map((c, i) => <td key={i} className={c.className} title={c.title} style={c.style}>{c.node}</td>)}</tr>
      ))}</tbody>
    </table></div>
  );
}
