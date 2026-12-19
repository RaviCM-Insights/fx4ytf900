"use client";

import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { CallDialog, CallRoom } from "@/components/call-room";
import { Icon, type IconName } from "@/components/icon";
import { captureError } from "@/lib/call-capture";
import { type CallDetail, type CallMode, type CallSetup, type CallSummary, callApi, callDuration, modeLabels } from "@/lib/call-sessions";
import "./call-sessions.css";

const modes: CallMode[] = ["interview", "regular", "mock"];
const icons: Record<CallMode, IconName> = { interview: "user", regular: "phone", mock: "book" };
const stateLabels = { ready: "Ready to start", live: "Live", ended: "Ended" };

function SessionForm({ onClose, onCreated }: { onClose: () => void; onCreated: (row: CallSummary) => void }) {
  const [setup, setSetup] = useState<CallSetup>({ title: "", company: "", mode: "interview", brief: "", save_transcript: true });
  const requestId = useRef("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const update = <K extends keyof CallSetup>(key: K, value: CallSetup[K]) => {
    requestId.current = "";
    setSetup((previous) => ({ ...previous, [key]: value }));
  };

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !setup.title.trim()) return;
    setSaving(true);
    setError("");
    try {
      requestId.current ||= crypto.randomUUID();
      const row = await callApi.create(requestId.current, { ...setup, title: setup.title.trim(), company: setup.company.trim(), brief: setup.brief.trim() });
      onCreated(row);
    } catch (reason) { setError(captureError(reason)); setSaving(false); }
  }

  return <CallDialog label="Create session" compact onDismiss={() => { if (!saving) onClose(); }}>
    <header className="call-dialog-heading"><span className="call-emblem"><Icon name="phone" size={23} /></span><h2>Create session</h2>
      <button type="button" className="icon-button call-close" aria-label="Close session setup" disabled={saving} onClick={onClose}><Icon name="close" /></button></header>
    <form onSubmit={create} className="call-setup">
      <label>Role or topic<input required maxLength={160} placeholder="e.g. Software developer interview" value={setup.title} onChange={(event) => update("title", event.target.value)} /></label>
      <label>Company or team <span>(optional)</span><input maxLength={120} value={setup.company} onChange={(event) => update("company", event.target.value)} /></label>
      <fieldset><legend>Session mode</legend><div className="call-mode-options">{modes.map((mode) => <label key={mode}>
        <input type="radio" name="call-mode" checked={setup.mode === mode} onChange={() => update("mode", mode)} /><Icon name={icons[mode]} size={16} />{modeLabels[mode]}</label>)}</div></fieldset>
      <label>Preparation notes <span>(optional)</span><textarea rows={3} maxLength={4000} placeholder="Add context for the assistant" value={setup.brief} onChange={(event) => update("brief", event.target.value)} /></label>
      <label className="call-checkbox"><input type="checkbox" checked={setup.save_transcript} onChange={(event) => update("save_transcript", event.target.checked)} />
        <span><strong>Save transcript</strong><small>{setup.save_transcript ? "Reopen the transcript and replies after the call." : "Speech and replies disappear when you leave the session."}</small></span></label>
      {error && <p role="alert" className="call-alert">{error}</p>}
      <div className="call-form-actions"><button type="button" className="call-button" disabled={saving} onClick={onClose}>Cancel</button>
        <button className="button button-primary" type="submit" disabled={!setup.title.trim() || saving}>{saving ? "Creating…" : "Create session"}</button></div>
    </form>
  </CallDialog>;
}

function SessionRow({ row, busy, onOpen }: { row: CallSummary; busy: boolean; onOpen: () => void }) {
  const openLabel = row.state === "ready" ? "Start session" : row.state === "live" ? "Join session" : row.save_transcript ? "View transcript" : "Session details";
  return <li className="call-row">
    <div className="call-row-name"><span className={`call-mode-icon ${row.mode}`}><Icon name={icons[row.mode]} size={18} /></span>
      <div><strong>{row.title}</strong>{row.company && <small>{row.company}</small>}</div></div>
    <span className="call-row-mode">{modeLabels[row.mode]}</span>
    <time className="call-row-date" dateTime={row.created_at}>{new Date(row.created_at).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}</time>
    <span className="call-row-duration">{callDuration(row, Date.now())}</span>
    <span className={`call-badge ${row.state}`}>{stateLabels[row.state]}</span>
    <button type="button" className="call-button call-row-action" disabled={busy} onClick={onOpen}>{openLabel}<Icon name="chevronRight" size={14} /></button>
  </li>;
}

export function CallSessions() {
  const [rows, setRows] = useState<CallSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const listing = useRef<AbortController | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<CallMode | "all">("all");
  const [view, setView] = useState<"list" | "grid">("list");
  const [creating, setCreating] = useState(false);
  const [room, setRoom] = useState<CallDetail | null>(null);
  const [opening, setOpening] = useState(false);

  const reload = useCallback(() => {
    listing.current?.abort();
    const controller = new AbortController();
    listing.current = controller;
    setLoading(true);
    setError("");
    void callApi.list(controller.signal).then((items) => { if (!controller.signal.aborted) setRows(items); })
      .catch((reason: unknown) => { if (!controller.signal.aborted) setError(captureError(reason)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
  }, []);
  useEffect(() => { reload(); return () => listing.current?.abort(); }, [reload]);

  function upsert(row: CallSummary) {
    setRows((items) => items.some((item) => item.id === row.id) ? items.map((item) => item.id === row.id ? row : item) : [row, ...items]);
  }

  async function open(row: CallSummary) {
    if (opening) return;
    setOpening(true);
    setError("");
    try {
      if (row.state === "ready") upsert(await callApi.change(row.id, "start"));
      const detail = await callApi.detail(row.id);
      upsert(detail);
      setRoom(detail);
    } catch (reason) { setError(captureError(reason)); }
    finally { setOpening(false); }
  }

  const term = query.toLocaleLowerCase().trim();
  const results = rows.filter((row) => (filter === "all" || row.mode === filter) &&
    `${row.title} ${row.company}`.toLocaleLowerCase().includes(term));
  const groups = [{ title: "Active sessions", rows: results.filter((row) => row.state !== "ended") },
    { title: "Past sessions", rows: results.filter((row) => row.state === "ended") }];
  return <section className="content-page call-page" aria-labelledby="call-title">
    <header className="call-page-header"><div><h1 id="call-title">Call Sessions</h1><p>Prepare for calls and review past sessions.</p></div>
      <button type="button" className="button button-primary" disabled={loading} onClick={() => setCreating(true)}><Icon name="plus" size={17} />Create session</button></header>
    <div className="call-panel">
      <div className="call-filters"><fieldset className="call-filter-buttons" aria-label="Filter by session mode">
        {(["all", ...modes] as const).map((mode) => <button key={mode} type="button" aria-pressed={filter === mode} onClick={() => setFilter(mode)}>
          {mode !== "all" && <Icon name={icons[mode]} size={15} />}{mode === "all" ? "All" : modeLabels[mode]}</button>)}</fieldset>
        <span className="call-total">{rows.length} {rows.length === 1 ? "session" : "sessions"}</span></div>
      <div className="call-searchbar"><label className="call-search"><Icon name="search" size={17} /><input type="search" aria-label="Search sessions" placeholder="Search by role, topic, or company" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        <div className="call-view-switch">{(["list", "grid"] as const).map((style) => <button type="button" key={style} aria-label={`${style === "list" ? "List" : "Grid"} view`} aria-pressed={view === style} onClick={() => setView(style)}><Icon name={style} size={17} /></button>)}</div></div>
      {error && <div className="call-alert" role="alert">{error} <button type="button" className="call-link" onClick={reload}>Reload sessions</button></div>}
      {loading ? <p className="call-empty" role="status">Loading sessions…</p> : results.length === 0 ? <div className="call-empty">
        <span className="call-empty-icon"><Icon name={rows.length ? "search" : "phone"} size={26} /></span>
        <h2>{rows.length ? "No matching sessions" : "No call sessions yet"}</h2>
        <p>{rows.length ? "Try another search or session mode." : "Create a session for an interview, a call, or a practice round."}</p></div> :
        <div className={`call-results ${view}`}>
          {groups.filter((group) => group.rows.length > 0).map((group) => <section key={group.title} className="call-group"><h2>{group.title}<span>{group.rows.length}</span></h2>
            {view === "list" && <div className="call-columns" aria-hidden="true"><span>Session</span><span>Mode</span><span>Created</span><span>Duration</span><span>Status</span><span /></div>}
            <ul>{group.rows.map((row) => <SessionRow key={row.id} row={row} busy={opening} onOpen={() => void open(row)} />)}</ul></section>)}
        </div>}
    </div>
    {creating && <SessionForm onClose={() => setCreating(false)} onCreated={(row) => { upsert(row); setQuery(""); setFilter("all"); setCreating(false); }} />}
    {room && <CallRoom key={room.id} session={room} onExit={() => setRoom(null)} onEnd={(ended) => { upsert(ended); setRoom(null); }} />}
  </section>;
}
