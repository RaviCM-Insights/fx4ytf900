"use client";

import type { FormEvent } from "react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Icon } from "@/components/icon";
import { api } from "@/lib/api";
import type { DocumentFile, Source } from "@/types";

const MAX_BATCH_UPLOAD_FILES = 12;

export function DocumentsPanel() {
  const [rows, setRows] = useState<DocumentFile[]>([]);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Source[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try { setRows(await api.documents()); } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not load documents."); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const files = Array.from(fileRef.current?.files ?? []);
    if (files.length === 0) return;
    if (files.length > MAX_BATCH_UPLOAD_FILES) {
      setError(`Select no more than ${MAX_BATCH_UPLOAD_FILES} files per upload.`);
      return;
    }
    setBusy(true);
    setError("");
    const uploaded: DocumentFile[] = [];
    try {
      for (const file of files) {
        try {
          uploaded.push(await api.uploadDocument(file));
        } catch (reason) {
          const detail = reason instanceof Error ? reason.message : "Upload failed.";
          setError(uploaded.length
            ? `Uploaded ${uploaded.length} of ${files.length} files. ${file.name} failed: ${detail} You can retry the remaining files.`
            : `${file.name}: ${detail}`);
          break;
        }
      }
      if (uploaded.length) setRows((current) => [...uploaded.reverse(), ...current]);
      if (fileRef.current) fileRef.current.value = "";
      if (uploaded.length) setResults([]);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not upload these files."); }
    finally { setBusy(false); }
  }

  async function search(event: FormEvent) {
    event.preventDefault();
    if (!query.trim()) return;
    setBusy(true);
    setError("");
    try { setResults(await api.searchDocuments(query.trim())); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Search failed."); }
    finally { setBusy(false); }
  }

  async function remove(id: string) {
    try { await api.deleteDocument(id); setRows((current) => current.filter((row) => row.id !== id)); setResults((current) => current.filter((item) => item.document_id !== id)); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not delete this document."); }
  }

  async function reindex(id: string) {
    try { await api.reindexDocument(id); setError(""); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not reindex this document."); }
  }

  return (
    <section className="content-page">
      <div className="page-heading"><div><h1>Knowledge base</h1><p className="page-description">Upload files to search their contents and use them in chat.</p></div><div className="heading-orb doc-orb"><Icon name="library" size={27} /></div></div>
      {error && <div className="notice notice-error" role="alert">{error}</div>}
      <div className="content-grid docs-grid">
        <form className="panel upload-panel" onSubmit={upload}>
          <div className="panel-heading"><div className="panel-icon peach"><Icon name="upload" /></div><div><h2>Add documents or images</h2><p>PDF, Word, Excel, PowerPoint, TXT, Markdown, CSV, and images</p></div></div>
          <label className="file-drop" htmlFor="document-file"><span className="upload-icon"><Icon name="upload" size={23} /></span><strong>Choose up to {MAX_BATCH_UPLOAD_FILES} files</strong><span>Up to 1 MiB per file by default</span><input ref={fileRef} id="document-file" type="file" multiple accept=".txt,.md,.csv,.pdf,.docx,.xlsx,.pptx,.png,.jpg,.jpeg,.webp,.tif,.tiff,.bmp" required /></label>
          <button type="submit" className="button button-primary full-button" disabled={busy}>{busy ? "Uploading…" : "Upload and index"}</button>
          <p className="form-caption">Files are stored as text in your account and can be deleted below.</p>
        </form>
        <form className="panel search-panel" onSubmit={search}>
          <div className="panel-heading"><div className="panel-icon blue"><Icon name="search" /></div><div><h2>Search your documents</h2><p>Exact and related word matching</p></div></div>
          <label htmlFor="knowledge-query">Search terms</label>
          <div className="search-input-row"><input id="knowledge-query" value={query} onChange={(event) => setQuery(event.target.value)} maxLength={500} placeholder="e.g. project goals for Q4" /><button type="submit" className="button button-dark" disabled={busy || !query.trim()}>Search <Icon name="arrowRight" size={15} /></button></div>
          {results.length > 0 ? <div className="search-results" aria-live="polite">{results.map((result) => <article key={`${result.document_id}-${result.excerpt}`}><strong><Icon name="file" size={15} /> {result.filename}</strong><p>{result.excerpt}</p></article>)}</div> : <p className="search-empty">Enter a word or phrase to find matching passages.</p>}
        </form>
      </div>
      <section className="panel document-list-panel">
        <div className="panel-heading list-heading"><div><h2>Your documents</h2><p>Content is isolated to your account</p></div><span className="count-badge">{rows.length}</span></div>
        {rows.length === 0 ? <div className="empty-state small-empty"><div><Icon name="library" size={21} /></div><strong>No documents yet</strong><p>Upload a document or image to add it to your library.</p></div> : <div className="document-list">{rows.map((document) => <article key={document.id} className="document-row"><div className="file-icon"><Icon name="file" size={21} /></div><div className="document-main"><strong>{document.filename}</strong><span>Added {new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(new Date(document.created_at))}</span></div><button type="button" className="text-button reindex-button" onClick={() => void reindex(document.id)}>Reindex</button><button type="button" className="icon-button remove-doc" aria-label={`Delete ${document.filename}`} onClick={() => void remove(document.id)}><Icon name="trash" size={16} /></button></article>)}</div>}
      </section>
      <div className="privacy-note"><Icon name="shield" /><p>Only documents in your account appear in these search results.</p></div>
    </section>
  );
}

