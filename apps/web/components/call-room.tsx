"use client";

import Image from "next/image";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Icon } from "@/components/icon";
import { type CallCapture, captureError, captureFrame, openCallCapture, uploadedFrame } from "@/lib/call-capture";
import { type AudioSource, type CallAction, type CallDetail, type CallEntry, type CallSummary,
  callApi, callDuration, downloadTranscript, entryLabels, modeLabels } from "@/lib/call-sessions";

export function CallDialog({ children, onDismiss, label, compact = false }: {
  children: ReactNode; onDismiss: () => void; label: string; compact?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return <dialog ref={ref} aria-label={label} className={`call-dialog ${compact ? "call-compact" : ""}`}
    onCancel={(event) => { event.preventDefault(); onDismiss(); }}>{children}</dialog>;
}

export function CallRoom({ session, onExit, onEnd }: {
  session: CallDetail; onExit: () => void; onEnd: (row: CallSummary) => void;
}) {
  const [entries, setEntries] = useState(session.entries);
  const entryRef = useRef(session.entries);
  const unsaved = useRef(new Map<string, CallEntry>());
  const life = useRef<AbortController | null>(null);
  const sources = useRef<Partial<Record<AudioSource, CallCapture>>>({});
  const [devices, setDevices] = useState({ microphone: false, tab: false });
  const [connecting, setConnecting] = useState<AudioSource | null>(null);
  const [audioHint, setAudioHint] = useState("");
  const [question, setQuestion] = useState("");
  const [image, setImage] = useState("");
  const [working, setWorking] = useState("");
  const [followUp, setFollowUp] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const pendingAction = useRef(false);
  const retry = useRef<{ id: string; action: CallAction; text: string; image: string } | null>(null);
  const questionBox = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const feed = useRef<HTMLElement>(null);
  const live = session.state === "live";

  useEffect(() => {
    const controller = new AbortController();
    life.current = controller;
    return () => { controller.abort(); life.current = null; };
  }, []);
  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);
  const lastEntry = entries.at(-1)?.id;
  useEffect(() => { if (lastEntry && feed.current) feed.current.scrollTop = feed.current.scrollHeight; }, [lastEntry]);

  function append(entry: CallEntry) {
    if (entryRef.current.some((item) => item.id === entry.id)) return;
    entryRef.current = [...entryRef.current, entry];
    setEntries(entryRef.current);
  }

  async function saveSpeech(entry: CallEntry, signal: AbortSignal) {
    if (!session.save_transcript) return;
    unsaved.current.set(entry.id, entry);
    await callApi.addSpeech(session.id, entry, signal);
    unsaved.current.delete(entry.id);
  }

  async function retrySpeech(signal: AbortSignal) {
    for (const entry of Array.from(unsaved.current.values())) await saveSpeech(entry, signal);
  }

  async function toggleSource(source: AudioSource) {
    const signal = life.current?.signal;
    if (!signal || connecting || pendingAction.current) return;
    setConnecting(source);
    setError("");
    const stopped = () => {
      if (signal.aborted) return;
      delete sources.current[source];
      setDevices((current) => ({ ...current, [source]: false }));
      if (source === "tab") setAudioHint("");
    };
    try {
      const current = sources.current[source];
      if (current) { await current.finish(); stopped(); return; }
      const capture = await openCallCapture(source, signal, async (text) => {
        const entry = { id: crypto.randomUUID(), kind: source, text, reply: null, created_at: new Date().toISOString() };
        append(entry);
        await saveSpeech(entry, signal);
      }, setError, stopped);
      if (signal.aborted) return;
      sources.current[source] = capture;
      setDevices((current) => ({ ...current, [source]: true }));
      if (source === "tab") setAudioHint(capture.hasAudio ? "" : "The shared surface has video only. To transcribe a call, select a browser tab and enable Share tab audio.");
    } catch (reason) {
      if (!signal.aborted) setError(captureError(reason));
    } finally { if (!signal.aborted) setConnecting(null); }
  }

  async function attach(file?: File) {
    const signal = life.current?.signal;
    if (!signal || pendingAction.current) return;
    pendingAction.current = true;
    setWorking("Preparing screenshot…");
    setError("");
    try {
      const value = file ? await uploadedFrame(file) : await captureFrame(sources.current.tab?.stream, signal);
      if (!signal.aborted) { setImage(value); questionBox.current?.focus(); }
    } catch (reason) {
      if (!signal.aborted) setError(captureError(reason));
    } finally {
      pendingAction.current = false;
      if (!signal.aborted) setWorking("");
    }
  }

  async function ask(action: CallAction) {
    const signal = life.current?.signal;
    if (!signal || pendingAction.current || !live) return;
    pendingAction.current = true;
    setWorking(action === "mock" ? "Preparing a practice question…" : "Preparing an answer…");
    setError("");
    try {
      let text = question.trim();
      if (action === "mock") text = "Ask me the next practice question.";
      else if (image) { action = "screenshot"; text ||= "Explain the question or content in this screenshot."; }
      else if (!text && action === "answer") {
        await Promise.all(Object.values(sources.current).map((source) => source.flush()));
        const last = entryRef.current.findLastIndex((entry) => Boolean(entry.reply));
        text = entryRef.current.slice(last + 1).filter((entry) => entry.kind === "microphone" || entry.kind === "tab")
          .map((entry) => entry.text).join(" ").slice(-12_000);
      }
      if (!text) throw new Error("Type a question or capture new speech before requesting an answer.");
      await retrySpeech(signal);
      const prior = retry.current;
      const frame = action === "screenshot" ? image : "";
      const id = prior && prior.action === action && prior.text === text && prior.image === frame ? prior.id : crypto.randomUUID();
      retry.current = { id, action, text, image: frame };
      const context = session.save_transcript ? undefined : entryRef.current.slice(-12).map((entry) => ({ text: entry.text.slice(0, 3000), reply: (entry.reply ?? "").slice(0, 4000) }));
      const answer = await callApi.assist(session.id, { id, action, text, image: frame || undefined, context }, signal);
      if (signal.aborted) return;
      append(answer);
      retry.current = null;
      if (action !== "mock") { setQuestion(""); setImage(""); }
    } catch (reason) {
      if (!signal.aborted) setError(captureError(reason));
    } finally { pendingAction.current = false; if (!signal.aborted) setWorking(""); }
  }

  async function leave(end: boolean) {
    if (!live) { onExit(); return; }
    const signal = life.current?.signal;
    if (!signal || pendingAction.current) return;
    pendingAction.current = true;
    setWorking(end ? "Ending session…" : "Leaving session…");
    setError("");
    try {
      await Promise.all(Object.values(sources.current).map((source) => source.finish()));
      sources.current = {};
      setDevices({ microphone: false, tab: false });
      setAudioHint("");
      await retrySpeech(signal);
      if (end) onEnd(await callApi.change(session.id, "end"));
      else onExit();
    } catch (reason) {
      if (!signal.aborted) setError(captureError(reason));
    } finally { pendingAction.current = false; if (!signal.aborted) setWorking(""); }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void ask(followUp ? "chat" : "answer");
  }

  async function copy(entry: CallEntry) {
    try { await navigator.clipboard.writeText(entry.reply ?? entry.text); setCopied(entry.id); }
    catch { setError("Clipboard access was declined. Select the transcript text to copy it."); }
  }

  return <CallDialog label={live ? "Live call assistant" : "Session transcript"} onDismiss={() => void leave(false)}>
    <header className="call-dialog-heading">
      <span className="call-emblem"><Icon name={live ? "waveform" : "history"} size={23} /></span>
      <div><div className="call-meta">{modeLabels[session.mode]}{session.company && ` · ${session.company}`}</div><h2>{session.title}</h2></div>
      <button type="button" className="icon-button call-close" aria-label={live ? "Leave session" : "Close transcript"} disabled={!!working} onClick={() => void leave(false)}><Icon name="close" /></button>
    </header>
    <div className="call-room-state"><span className={`call-badge ${session.state}`}>{live ? "Live session" : "Ended"}</span>
      <span className="call-time">{callDuration(session, now)}</span>
      <span className="call-retention"><Icon name={session.save_transcript ? "file" : "shield"} size={14} />{session.save_transcript ? "Transcript saving on" : "Transcript saving off"}</span></div>
    {live && <div className="call-controls">
      <button type="button" className="call-button" aria-pressed={devices.microphone} disabled={!!connecting || !!working}
        onClick={() => void toggleSource("microphone")}><Icon name="mic" />{devices.microphone ? "Stop mic" : "Microphone"}</button>
      <button type="button" className="call-button" aria-pressed={devices.tab} disabled={!!connecting || !!working}
        onClick={() => void toggleSource("tab")}><Icon name="display" />{devices.tab ? "Stop sharing" : "Share tab"}</button>
      <button type="button" className="call-button" disabled={!!working} onClick={() => void attach()}><Icon name="image" />Screenshot</button>
      {session.mode === "mock" && <button type="button" className="call-button" disabled={!!working} onClick={() => void ask("mock")}><Icon name="book" />Practice question</button>}
    </div>}
    {live && <p className="call-help" role="status">{connecting ? "Updating audio source…" : audioHint || (devices.microphone || devices.tab ? "Listening in short segments. Answer uses the latest captured speech." : "Choose a source to transcribe, or type a question below.")}</p>}
    <section className="call-feed" ref={feed} aria-label="Session transcript">
      {!entries.length && <div className="call-feed-empty"><Icon name={live ? "waveform" : "file"} size={27} />
        <strong>{live ? "Your live transcript" : session.save_transcript ? "No entries were recorded" : "Transcript saving was off"}</strong>
        <span>{live ? "Captured speech and assistant replies appear here." : "This session has ended."}</span></div>}
      {entries.map((entry) => <article className="call-entry" key={entry.id}>
        <div className="call-entry-meta"><strong>{entryLabels[entry.kind]}</strong><time dateTime={entry.created_at}>{new Date(entry.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
          <button type="button" className="icon-button" aria-label="Copy entry" title={copied === entry.id ? "Copied" : "Copy entry"} onClick={() => void copy(entry)}><Icon name={copied === entry.id ? "check" : "copy"} size={15} /></button></div>
        <p>{entry.text}</p>
        {entry.reply && <div className="call-reply"><strong><Icon name="spark" size={15} /> Assistant</strong><div className="markdown-body"><ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={["img"]}>{entry.reply}</ReactMarkdown></div></div>}
      </article>)}
    </section>
    {error && <p role="alert" className="call-alert">{error}</p>}
    {live && <form className="call-compose" onSubmit={submit}>
      <div className="call-compose-tabs"><button className="call-button" type="button" aria-pressed={!followUp} onClick={() => { setFollowUp(false); questionBox.current?.focus(); }}><Icon name="spark" size={16} />Answer</button>
        <button className="call-button" type="button" aria-pressed={followUp} onClick={() => { setFollowUp(true); questionBox.current?.focus(); }}><Icon name="chat" size={16} />Chat</button>
        <button type="button" className="call-link push-end" disabled={!!working || (!question && !image)} onClick={() => { setImage(""); setQuestion(""); setError(""); }}>Clear draft</button></div>
      {image && <div className="call-attachment"><Image unoptimized src={`data:image/jpeg;base64,${image}`} alt="Screenshot selected for analysis" width={60} height={38} />
        Screenshot attached<button type="button" className="icon-button" aria-label="Remove screenshot" disabled={!!working} onClick={() => setImage("")}><Icon name="close" size={15} /></button></div>}
      <textarea ref={questionBox} aria-label="Call question" maxLength={12000} value={question} disabled={!!working}
        onChange={(event) => setQuestion(event.target.value)} placeholder={followUp ? "Ask a follow-up about this session…" : "Type a question or use the latest transcript…"} rows={2} />
      <div className="call-form-actions"><input type="file" ref={fileInput} accept="image/png,image/jpeg,image/webp" hidden onChange={(event) => {
        const file = event.target.files?.[0]; event.target.value = ""; if (file) void attach(file);
      }} /><button type="button" className="call-link" disabled={!!working} onClick={() => fileInput.current?.click()}><Icon name="clip" size={16} />Attach screenshot</button>
        <span className="call-progress" role="status">{working}</span>
        <button type="submit" className="button button-primary" disabled={!!working || !!connecting}><Icon name="arrowUp" size={16} />{image ? "Analyze screenshot" : followUp ? "Send follow-up" : "Get answer"}</button></div>
    </form>}
    <footer className="call-footer"><button type="button" className="call-button" disabled={!entries.length || !!working} onClick={() => downloadTranscript(session, entries)}><Icon name="download" size={16} />Download transcript</button>
      {live ? <button type="button" className="call-button call-end" disabled={!!working} onClick={() => void leave(true)}><Icon name="stop" size={14} />End session</button> :
        <button type="button" className="call-button" onClick={onExit}>Done</button>}</footer>
  </CallDialog>;
}
