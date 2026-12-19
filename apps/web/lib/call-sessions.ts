import { request } from "@/lib/api";

export type CallMode = "interview" | "regular" | "mock";
export type CallAction = "answer" | "chat" | "mock" | "screenshot";
export type AudioSource = "microphone" | "tab";
export type CallEntry = { id: string; kind: CallAction | AudioSource; text: string; reply: string | null; created_at: string };
export type CallSummary = {
  id: string; title: string; company: string; mode: CallMode; state: "ready" | "live" | "ended";
  save_transcript: boolean; created_at: string; started_at: string | null; ended_at: string | null;
};
export type CallDetail = CallSummary & { brief: string; entries: CallEntry[] };
export type CallSetup = Pick<CallDetail, "title" | "company" | "mode" | "brief" | "save_transcript">;
export type CallQuestion = {
  id: string; action: CallAction; text: string; image?: string; context?: { text: string; reply: string }[];
};

const path = (id: string) => `/call-sessions/${encodeURIComponent(id)}`;
export const callApi = {
  list: (signal?: AbortSignal) => request<CallSummary[]>("/call-sessions", { signal }),
  create: (id: string, setup: CallSetup) => request<CallSummary>("/call-sessions", { method: "POST", body: JSON.stringify({ id, ...setup }) }),
  detail: (id: string, signal?: AbortSignal) => request<CallDetail>(path(id), { signal }),
  change: (id: string, action: "start" | "end") => request<CallSummary>(`${path(id)}/${action}`, { method: "POST" }),
  addSpeech: (id: string, entry: CallEntry, signal?: AbortSignal) => request<CallEntry>(`${path(id)}/entries`, {
    method: "POST", body: JSON.stringify({ id: entry.id, kind: entry.kind, text: entry.text }), signal,
  }),
  assist: (id: string, question: CallQuestion, signal: AbortSignal) => request<CallEntry>(`${path(id)}/assist`, {
    method: "POST", body: JSON.stringify(question), signal,
  }),
};

export const modeLabels: Record<CallMode, string> = { interview: "Interview", regular: "Regular", mock: "Mock" };
export const entryLabels: Record<CallEntry["kind"], string> = {
  microphone: "Microphone", tab: "Call audio", answer: "Question", chat: "Follow-up",
  screenshot: "Screenshot", mock: "Mock interviewer",
};
export function callDuration(session: CallSummary, now: number) {
  if (!session.started_at) return "—";
  const end = session.ended_at ? Date.parse(session.ended_at) : now;
  const seconds = Math.max(0, Math.floor((end - Date.parse(session.started_at)) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function downloadTranscript(session: CallSummary, entries: CallEntry[]) {
  const lines = [session.title, [session.company, modeLabels[session.mode]].filter(Boolean).join(" · "), ""];
  for (const entry of entries) {
    lines.push(`[${new Date(entry.created_at).toLocaleTimeString()}] ${entryLabels[entry.kind]}`, entry.text);
    if (entry.reply) lines.push("", "Assistant", entry.reply);
    lines.push("");
  }
  const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${session.title.replace(/[^\p{L}\p{N}._-]+/gu, "-").slice(0, 80) || "call"}-transcript.txt`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
