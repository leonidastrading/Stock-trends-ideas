"use client";

import { useState, type ReactNode } from "react";
import { useStoredState } from "./useStoredState";

export interface Block { id: string; title: string; node: ReactNode }

/** Pure: the saved order with blocks that no longer exist dropped and new ones added at the end. */
export function orderOf(saved: string[], ids: string[]): string[] {
  const known = saved.filter((id, i) => ids.includes(id) && saved.indexOf(id) === i);
  return [...known, ...ids.filter((id) => !known.includes(id))];
}

/** Pure: `id` moved to where `over` is. */
export function moveTo(order: string[], id: string, over: string): string[] {
  const from = order.indexOf(id), to = order.indexOf(over);
  if (from < 0 || to < 0 || from === to) return order;
  const next = order.filter((x) => x !== id);
  next.splice(to, 0, id);
  return next;
}

/**
 * Blocks of a page that can be put in any order: the arrows move one a step, or drag it by its bar. The order is
 * remembered by this browser.
 */
export default function MovableBlocks({ blocks, storageKey }: { blocks: Block[]; storageKey: string }) {
  const ids = blocks.map((b) => b.id);
  const [saved, setSaved] = useStoredState<string[]>(`${storageKey}:order`, ids);
  const [dragging, setDragging] = useState<string | null>(null);
  const order = orderOf(saved, ids);
  const step = (id: string, by: -1 | 1) => { const to = order[order.indexOf(id) + by]; if (to) setSaved(moveTo(order, id, to)); };
  const moved = order.join() !== ids.join();
  return (
    <>
      {order.map((id, i) => {
        const b = blocks.find((x) => x.id === id)!;
        return (
          <div key={id} className={`mv-block${dragging === id ? " mv-dragging" : ""}`}
            onDragOver={(e) => { if (dragging) { e.preventDefault(); if (dragging !== id) setSaved(moveTo(order, dragging, id)); } }}
            onDrop={(e) => { e.preventDefault(); setDragging(null); }}>
            <div className="mv-bar" draggable onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", id); setDragging(id); }} onDragEnd={() => setDragging(null)} title="Drag to move this block">
              <span className="mv-grip" aria-hidden>⠿</span>
              <span className="mv-title">{b.title}</span>
              <button type="button" className="mv-btn" disabled={i === 0} onClick={() => step(id, -1)} aria-label={`Move ${b.title} up`}>▲</button>
              <button type="button" className="mv-btn" disabled={i === order.length - 1} onClick={() => step(id, 1)} aria-label={`Move ${b.title} down`}>▼</button>
            </div>
            {b.node}
          </div>
        );
      })}
      {moved && <p className="small"><button type="button" className="link-button small" onClick={() => setSaved(ids)}>Put the blocks back in the original order</button></p>}
    </>
  );
}
