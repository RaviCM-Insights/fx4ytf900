"use client";

import type { FormEvent } from "react";
import { useCallback, useEffect, useState } from "react";

import { Icon } from "@/components/icon";
import { api } from "@/lib/api";
import type { Memory } from "@/types";

export function MemoryPanel() {
  const [rows, setRows] = useState<Memory[]>([]);
  const [content, setContent] = useState("");
  const [source, setSource] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingContent, setEditingContent] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try { setRows(await api.memories()); } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not load memories."); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function addMemory(event: FormEvent) {
    event.preventDefault();
    if (!content.trim()) return;
    setBusy(true);
    setError("");
    try {
      const created = await api.createMemory(content.trim(), source.trim() || null);
      setRows((current) => [created, ...current]);
      setContent("");
      setSource("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save this memory.");
    } finally { setBusy(false); }
  }

  async function saveEdit(id: string) {
    if (!editingContent.trim()) return;
    try {
      const updated = await api.updateMemory(id, editingContent.trim());
      setRows((current) => current.map((row) => row.id === id ? updated : row));
      setEditingId(null);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not update this memory."); }
  }

  async function remove(id: string) {
    try { await api.deleteMemory(id); setRows((current) => current.filter((row) => row.id !== id)); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not delete this memory."); }
  }

  return (
    <section className="content-page">
      <div className="page-heading"><div><h1>Memories</h1><p className="page-description">Small facts and preferences your assistant can use in future conversations. Nothing is saved automatically.</p></div><div className="heading-orb"><Icon name="bookmark" size={27} /></div></div>
      {error && <div className="notice notice-error" role="alert">{error}</div>}
      <div className="content-grid memory-grid">
        <form className="panel add-memory" onSubmit={addMemory}>
          <div className="panel-heading"><div className="panel-icon lavender"><Icon name="bookmark" /></div><div><h2>Add a memory</h2><p>Keep it useful and avoid sensitive details.</p></div></div>
          <label htmlFor="memory-content">What should your assistant remember?</label>
          <textarea id="memory-content" rows={5} maxLength={2000} placeholder="For example: I prefer concise explanations with examples." value={content} onChange={(event) => setContent(event.target.value)} required />
          <label htmlFor="memory-source">Source <span className="optional">optional</span></label>
          <input id="memory-source" maxLength={160} placeholder="e.g. Added by me" value={source} onChange={(event) => setSource(event.target.value)} />
          <div className="form-bottom"><span>{content.length}/2000</span><button type="submit" className="button button-primary" disabled={busy || !content.trim()}>{busy ? "Saving…" : "Save memory"}</button></div>
        </form>
        <div className="panel memory-list-panel">
          <div className="panel-heading list-heading"><div><h2>Your saved memories</h2><p>{rows.length} {rows.length === 1 ? "memory" : "memories"}</p></div><span className="count-badge">{rows.length}</span></div>
          {rows.length === 0 ? <div className="empty-state small-empty"><div><Icon name="bookmark" size={21} /></div><strong>No saved memories</strong><p>Add a preference or fact when you want it carried into a future chat.</p></div> : <div className="memory-list">
            {rows.map((memory) => <article className="memory-card" key={memory.id}>
              <div className="memory-card-mark"><Icon name="bookmark" size={16} /></div>
              <div className="memory-card-main">
                {editingId === memory.id ? <div className="edit-memory"><textarea aria-label="Edit memory" value={editingContent} onChange={(event) => setEditingContent(event.target.value)} rows={3} /><div><button type="button" className="text-button" onClick={() => setEditingId(null)}>Cancel</button><button type="button" className="button button-small button-primary" onClick={() => void saveEdit(memory.id)}>Save</button></div></div> : <p>{memory.content}</p>}
                <div className="memory-meta"><span>{memory.source || "Added by you"}</span><span>Saved {new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(new Date(memory.created_at))}</span></div>
              </div>
              <div className="memory-actions"><button type="button" aria-label="Edit memory" title="Edit memory" onClick={() => { setEditingId(memory.id); setEditingContent(memory.content); }}><Icon name="pen" size={15} /></button><button type="button" aria-label="Delete memory" title="Delete memory" onClick={() => void remove(memory.id)}><Icon name="trash" size={15} /></button></div>
            </article>)}
          </div>}
        </div>
      </div>
      <div className="privacy-note"><Icon name="shield" /><p>You can edit or remove a saved memory at any time.</p></div>
    </section>
  );
}

