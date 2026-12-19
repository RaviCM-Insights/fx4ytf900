"use client";

import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { Icon } from "@/components/icon";
import { api } from "@/lib/api";
import { downloadRecording, playVoiceText, recordingToWav, SPEECH_INPUT_LIMIT_MS } from "@/lib/voice-audio";
import { readHistory, readPreferences, speeds, type VoiceEntry, voiceHistoryKey, voiceSessionKey } from "@/lib/voice-history";
import type { SpeechVoiceOptions } from "@/types";

type Phase = "idle" | "starting" | "live" | "recording" | "processing" | "answering" | "speaking";
type RecognitionResult = { isFinal: boolean; 0: { transcript: string } };
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<RecognitionResult> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};
type VoiceWindow = Window & { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };

function languageName(language: string) {
  try { return new Intl.DisplayNames(["en"], { type: "language" }).of(language) || language; }
  catch { return language; }
}

function microphoneError(reason: unknown): string {
  if (reason instanceof DOMException) {
    if (["NotAllowedError", "SecurityError"].includes(reason.name)) return `Allow microphone access for ${window.location.host} in your browser’s site settings, then try again.`;
    if (reason.name === "NotFoundError") return "Connect a microphone, then try again.";
    if (reason.name === "NotReadableError") return "The microphone is busy. Close the other app using it, then try again.";
  }
  return reason instanceof Error ? reason.message : "Could not start the microphone.";
}

export function VoiceAssistant({ userId }: { userId: string }) {
  const historyKey = voiceHistoryKey(userId);
  const preferencesKey = voiceSessionKey(userId);
  const [history, setHistory] = useState(() => readHistory(historyKey));
  const [preferences, setPreferences] = useState(() => readPreferences(preferencesKey));
  const { mode, language, voice, rate, draft } = preferences;
  const [catalog, setCatalog] = useState<SpeechVoiceOptions>({ languages: [], voices: [] });
  const [catalogStatus, setCatalogStatus] = useState("Loading reply voices…");
  const [languageSearch, setLanguageSearch] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [liveText, setLiveText] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [storageError, setStorageError] = useState(false);
  const operation = useRef<AbortController | null>(null);
  const catalogRequest = useRef<Promise<SpeechVoiceOptions> | null>(null);
  const finishCapture = useRef<(() => void) | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(historyKey, JSON.stringify(history));
      setStorageError(false);
    } catch { setStorageError(true); }
  }, [historyKey, history]);

  useEffect(() => {
    try { sessionStorage.setItem(preferencesKey, JSON.stringify(preferences)); }
    catch { /* The current session still works with browser storage disabled. */ }
  }, [preferencesKey, preferences]);

  useEffect(() => {
    const controller = new AbortController();
    const request = api.speechVoices(controller.signal);
    catalogRequest.current = request;
    request.then((result) => {
      if (controller.signal.aborted) return;
      setCatalog(result);
      setPreferences((current) => {
        const nextLanguage = result.languages.includes(current.language) ? current.language : result.languages[0] || current.language;
        const voices = result.voices.filter((item) => item.language === nextLanguage);
        return { ...current, language: nextLanguage, voice: voices.find((item) => item.id === current.voice)?.id || voices[0]?.id || "" };
      });
      setCatalogStatus(result.voices.length ? "" : "No reply voices are available.");
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setCatalogStatus(reason instanceof Error ? reason.message : "Reply voices could not be loaded.");
    });
    return () => {
      controller.abort();
      catalogRequest.current = null;
      operation.current?.abort();
    };
  }, []);

  function begin(nextPhase: Phase) {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setError("");
    setStatus("");
    setPhase(nextPhase);
    return controller;
  }

  function end(controller: AbortController) {
    if (operation.current !== controller) return;
    controller.abort();
    operation.current = null;
    finishCapture.current = null;
    setPhase("idle");
  }

  function handleError(reason: unknown, controller: AbortController) {
    if (controller.signal.aborted) return;
    setError(reason instanceof Error ? reason.message : "The voice request could not be completed.");
    setStatus("");
    end(controller);
  }

  function stop() {
    if (operation.current) end(operation.current);
    setLiveText("");
    setStatus("Voice assistant stopped.");
  }

  function saveTranscript(text: string) {
    const entry: VoiceEntry = { id: crypto.randomUUID(), text, createdAt: new Date().toISOString() };
    setHistory((previous) => [entry, ...previous].slice(0, 50));
    return entry.id;
  }

  async function speak(text: string, controller: AbortController) {
    const options = catalog.voices.length ? catalog : await catalogRequest.current?.catch(() => undefined);
    if (controller.signal.aborted) return;
    const selected = options?.voices.find((item) => item.id === voice && item.language === language)
      ?? options?.voices.find((item) => item.language === language)
      ?? options?.voices[0];
    if (!selected) {
      setStatus("Your response is ready. Select an available reply voice to listen.");
      return;
    }
    setPhase("speaking");
    setStatus("Playing audio…");
    await playVoiceText(text, selected.language, selected.id, rate, controller.signal);
    if (!controller.signal.aborted) setStatus("Playback finished.");
  }

  async function finishTranscript(text: string, controller: AbortController, ask: boolean) {
    if (controller.signal.aborted) return;
    const original = text.trim();
    if (!original) throw new Error("No speech was recognized. Try speaking closer to your microphone.");
    setLiveText("");
    setPreferences((current) => ({ ...current, draft: original }));
    setPhase("processing");
    setStatus("Checking grammar and punctuation…");
    let polished = original;
    let cleaned = false;
    try {
      const result = await api.cleanTranscript(original, controller.signal);
      polished = result.text.trim() || original;
      cleaned = true;
    } catch { /* Keep the recognized words when the editor is unavailable. */ }
    if (controller.signal.aborted) return;
    setPreferences((current) => ({ ...current, draft: polished }));
    const id = saveTranscript(polished);
    if (ask) {
      setPhase("answering");
      setStatus("Preparing a spoken reply…");
      const previous = history.flatMap((item) => item.reply
        ? [{ question: item.text.slice(0, 12_000), reply: item.reply.slice(0, 12_000) }] : []
      ).slice(0, 5).reverse();
      const result = await api.voiceReply(polished, previous, controller.signal);
      if (controller.signal.aborted) return;
      if (typeof result.reply !== "string" || !result.reply.trim()) throw new Error("The voice assistant returned an empty reply.");
      setHistory((items) => items.map((item) => item.id === id ? { ...item, reply: result.reply } : item));
      await speak(result.reply, controller);
    } else {
      setStatus(cleaned ? "Transcript corrected and saved." : "Transcript saved. Grammar cleanup was unavailable.");
    }
    if (!controller.signal.aborted) end(controller);
  }

  async function record(controller: AbortController, prefix = "") {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      throw new Error(window.isSecureContext ? "This browser cannot record audio. Try an updated browser with microphone support." : "Open the app with HTTPS or localhost to use the microphone.");
    }
    setPhase("starting");
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const releaseMicrophone = () => { for (const track of stream.getTracks()) track.stop(); };
    if (controller.signal.aborted) { releaseMicrophone(); return; }
    controller.signal.addEventListener("abort", releaseMicrophone, { once: true });
    const type = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"].find((mime) => MediaRecorder.isTypeSupported(mime));
    const recorder = type ? new MediaRecorder(stream, { mimeType: type }) : new MediaRecorder(stream);
    const chunks: Blob[] = [];
    const finish = () => { if (recorder.state === "recording") recorder.stop(); };
    const timer = window.setTimeout(finish, SPEECH_INPUT_LIMIT_MS);
    const detach = () => {
      window.clearTimeout(timer);
      recorder.onstop = null;
      recorder.onerror = null;
      recorder.ondataavailable = null;
      finish();
      releaseMicrophone();
      controller.signal.removeEventListener("abort", detach);
      controller.signal.removeEventListener("abort", releaseMicrophone);
    };
    controller.signal.addEventListener("abort", detach, { once: true });
    recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
    recorder.onerror = () => handleError(new Error("The microphone recording failed. Check the device and try again."), controller);
    recorder.onstop = () => {
      detach();
      finishCapture.current = null;
      if (controller.signal.aborted) return;
      setPhase("processing");
      setStatus("Transcribing the recording…");
      void (async () => {
        if (!chunks.length) throw new Error("The microphone did not capture any audio.");
        const wav = await recordingToWav(new Blob(chunks, { type: recorder.mimeType }));
        if (controller.signal.aborted) return;
        downloadRecording(wav);
        const result = await api.transcribeAudio(wav, controller.signal);
        await finishTranscript([prefix, result.text].filter(Boolean).join(" "), controller, mode === "conversation");
      })().catch((reason: unknown) => handleError(reason, controller));
    };
    finishCapture.current = finish;
    recorder.start(250);
    setPhase("recording");
    setStatus("Recording for up to 30 seconds. Stop recording to transcribe.");
  }

  function startRecording(controller: AbortController, prefix = "") {
    void record(controller, prefix).catch((reason: unknown) => handleError(new Error(microphoneError(reason)), controller));
  }

  function startCapture(live: boolean) {
    const controller = begin("starting");
    if (!controller) return;
    setLiveText("");
    const browser = window as VoiceWindow;
    const Engine = browser.SpeechRecognition || browser.webkitSpeechRecognition;
    if (!live || !Engine) { startRecording(controller); return; }
    let captured = "";
    try {
      const recognition = new Engine();
      recognition.lang = language;
      recognition.continuous = true;
      recognition.interimResults = true;
      const detach = () => {
        recognition.onresult = null;
        recognition.onend = null;
        recognition.onerror = null;
        try { recognition.abort(); } catch { /* Some engines have already released the device. */ }
        controller.signal.removeEventListener("abort", detach);
      };
      controller.signal.addEventListener("abort", detach, { once: true });
      recognition.onresult = (event) => {
        if (controller.signal.aborted) return;
        captured = Array.from(event.results, (row) => row[0].transcript.trim()).filter(Boolean).join(" ");
        setLiveText(captured);
      };
      recognition.onend = () => {
        detach();
        finishCapture.current = null;
        if (!controller.signal.aborted) void finishTranscript(captured, controller, mode === "conversation").catch((reason: unknown) => handleError(reason, controller));
      };
      recognition.onerror = ({ error: code }) => {
        detach();
        if (controller.signal.aborted) return;
        if (code === "network" || code === "service-not-allowed") {
          setStatus("Live recognition is unavailable. Switching to recorded transcription…");
          startRecording(controller, captured);
        } else {
          const message = code === "not-allowed" ? microphoneError(new DOMException("", "NotAllowedError")) : `Live recognition stopped (${code}). Try Record, then transcribe.`;
          handleError(new Error(message), controller);
        }
      };
      finishCapture.current = () => recognition.stop();
      recognition.start();
      setPhase("live");
      setStatus("Listening…");
    } catch (reason) { handleError(new Error(microphoneError(reason)), controller); }
  }

  function listen(text: string) {
    const controller = begin("speaking");
    if (controller) void speak(text, controller).then(() => {
      if (!controller.signal.aborted) end(controller);
    }).catch((reason: unknown) => handleError(reason, controller));
  }

  function cleanTranscript() {
    const controller = begin("processing");
    if (controller) void finishTranscript(draft, controller, false).catch((reason: unknown) => handleError(reason, controller));
  }

  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); setStatus("Copied."); }
    catch { setError("Clipboard access is unavailable. Select and copy the text manually."); }
  }

  const idle = phase === "idle";
  const capturing = phase === "live" || phase === "recording";
  const replies = history.filter((entry) => entry.reply).slice(0, 4).reverse();
  const availableVoices = catalog.voices.filter((item) => item.language === language);
  const matchingLanguages = catalog.languages.filter((item) =>
    `${languageName(item)} ${item}`.toLowerCase().includes(languageSearch.trim().toLowerCase())
  );

  return (
    <section className="content-page voice-assistant-page" aria-label="Voice assistant">
      <div className="page-heading">
        <div><h1>Voice assistant</h1><p className="page-description">Dictate a transcript or ask a question aloud.</p></div>
        <div className="heading-orb"><Icon name="mic" size={27} /></div>
      </div>
      <div className="voice-live-layout">
        <section className="panel voice-assistant-panel voice-assistant-live-left" aria-label="Spoken conversation">
          <h2>Spoken conversation</h2>
          <div className="voice-assistant-live-messages" aria-live="polite">
            {replies.length === 0 && <p className="search-empty">Choose Conversation and ask aloud to see your first reply.</p>}
            {replies.map((entry) => (
              <article key={entry.id}>
                <div className="message-meta"><strong>You</strong><time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time></div>
                <p>{entry.text}</p>
                <div className="message-meta"><strong>Voice assistant</strong></div>
                <div className="markdown-body"><ReactMarkdown remarkPlugins={[remarkGfm]}>{entry.reply}</ReactMarkdown></div>
                <button type="button" className="text-button" disabled={!idle || !voice} onClick={() => listen(entry.reply || "")}><Icon name="play" size={14} />Listen to reply</button>
              </article>
            ))}
          </div>
        </section>
        <div className={`panel voice-assistant-panel voice-assistant-live-right ${capturing ? "is-listening" : ""}`}>
          <fieldset className="voice-mode-tabs">
            <legend className="visually-hidden">Choose voice mode</legend>
            {(["dictation", "conversation"] as const).map((option) => (
              <button key={option} type="button" aria-pressed={mode === option} className={mode === option ? "active" : ""} disabled={!idle}
                onClick={() => setPreferences((current) => ({ ...current, mode: option }))}>{option === "dictation" ? "Dictation" : "Conversation"}</button>
            ))}
          </fieldset>
          <p className="voice-mode-description">{mode === "dictation" ? "Speak, then review and edit your transcript here." : "Speak your question, then finish listening to get a reply."}</p>
          <div className="voice-listening-indicator"><Icon name="waveform" size={44} /></div>
          <button type="button" className={`button voice-record-button voice-primary-action ${phase === "live" ? "recording" : ""}`}
            disabled={!idle && phase !== "live"} onClick={() => phase === "live" ? finishCapture.current?.() : startCapture(true)}>
            <Icon name={phase === "live" ? "stop" : "mic"} size={18} />{phase === "live" ? "Finish listening" : "Start live listening"}
          </button>
          <button type="button" className="button voice-record-button" disabled={!idle && phase !== "recording"}
            onClick={() => phase === "recording" ? finishCapture.current?.() : startCapture(false)}>
            {phase === "recording" ? "Stop recording and transcribe" : "Record, then transcribe"}
          </button>
          {!idle && <button type="button" className="button voice-stop-button" onClick={stop}><Icon name="stop" size={15} />Stop voice assistant</button>}
          {error ? <p className="notice notice-error" role="alert">{error}</p> : status && <p className="voice-live-status" role="status">{status}</p>}
          <section className="live-transcript" aria-labelledby="transcript-title">
            <strong id="transcript-title">Live transcription</strong>
            {capturing
              ? <p aria-live="polite">{liveText || (phase === "recording" ? "Recording. Your transcript will appear when you finish." : "Listening…")}</p>
              : <textarea className="voice-draft" aria-label="Voice transcript" placeholder="Your words will appear here." value={draft} readOnly={!idle} maxLength={12_000}
                  onChange={(event) => { const text = event.target.value; setPreferences((current) => ({ ...current, draft: text })); }} />}
            {draft.trim() && !capturing && <div className="voice-transcript-actions">
              <button type="button" className="text-button" disabled={!idle} onClick={cleanTranscript}>Clean up</button>
              <button type="button" className="text-button" onClick={() => void copy(draft)}><Icon name="copy" size={14} />Copy</button>
              <button type="button" className="text-button" disabled={!idle || !voice} onClick={() => listen(draft)}><Icon name="play" size={14} />Listen</button>
              <button type="button" className="text-button" disabled={!idle} onClick={() => { if (history[0]?.text !== draft.trim()) saveTranscript(draft.trim()); setStatus("Transcript saved."); }}><Icon name="bookmark" size={14} />Save</button>
            </div>}
          </section>
          <section className="voice-history" aria-label="Voice history">
            <div className="voice-history-heading"><strong>Voice history</strong>
              <button type="button" className="text-button" disabled={!idle || !history.length} onClick={() => {
                setHistory([]); setPreferences((current) => ({ ...current, draft: "" })); setStatus("Voice history cleared.");
              }}>Clear history</button>
            </div>
            {storageError && <p className="notice notice-neutral">Browser storage is unavailable. Voice history is available during this visit.</p>}
            {history.length ? history.map((entry) => <article key={entry.id}>
              <time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</time>
              <p>{entry.text}</p>
              {entry.reply && <details><summary>Spoken reply</summary><p>{entry.reply}</p></details>}
              <div className="voice-transcript-actions">
                <button type="button" className="text-button" onClick={() => void copy(entry.text)}><Icon name="copy" size={14} />Copy</button>
                <button type="button" className="text-button" disabled={!idle || !voice} onClick={() => listen(entry.text)}><Icon name="play" size={14} />Listen</button>
              </div>
            </article>) : <p className="search-empty">Saved transcripts will appear here.</p>}
          </section>
          <details className="voice-language-settings">
            <summary>Reply language and voice</summary>
            <label className="voice-language-search">Search languages
              <input type="search" value={languageSearch} onChange={(event) => setLanguageSearch(event.target.value)} placeholder="Search languages" />
            </label>
            <fieldset className="voice-language-list">
              <legend className="visually-hidden">Available reply languages</legend>
              {matchingLanguages.map((item) => <button type="button" key={item} aria-pressed={item === language} disabled={!idle} onClick={() =>
                setPreferences((current) => ({ ...current, language: item, voice: catalog.voices.find((candidate) => candidate.language === item)?.id || "" }))}>
                {languageName(item)} ({item}){item === language && <Icon name="check" size={15} />}
              </button>)}
            </fieldset>
            {catalogStatus && <p className="voice-mode-description">{catalogStatus}</p>}
            <fieldset className="voice-toolbar" disabled={!idle}>
              <legend className="visually-hidden">Playback settings</legend>
              <label htmlFor="reply-voice">Reply voice</label>
              <select id="reply-voice" value={voice} disabled={!availableVoices.length} onChange={(event) => {
                const id = event.target.value; setPreferences((current) => ({ ...current, voice: id }));
              }}>
                {!availableVoices.length && <option value="">No voices available</option>}
                {availableVoices.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
              <label htmlFor="reply-speed">Playback speed</label>
              <select id="reply-speed" value={rate} onChange={(event) => {
                const speed = Number(event.target.value); setPreferences((current) => ({ ...current, rate: speed }));
              }}>
                {speeds.map((speed) => <option key={speed} value={speed}>{speed}×</option>)}
              </select>
            </fieldset>
            <p className="voice-privacy-note">Live transcription uses your browser’s speech service. Recorded transcription sends audio to NVIDIA and downloads a WAV copy on this device.</p>
          </details>
        </div>
      </div>
    </section>
  );
}
