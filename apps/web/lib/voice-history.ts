export type VoiceEntry = { id: string; text: string; createdAt: string; reply?: string };
type Preferences = { mode: "dictation" | "conversation"; language: string; voice: string; rate: number; draft: string };
export const speeds = [0.85, 1, 1.15, 1.3];

export const voiceHistoryKey = (userId: string) => `assistant-voice-history:${userId}`;
export const voiceSessionKey = (userId: string) => `assistant-voice-session:${userId}`;

export function clearVoiceStorage(userId: string) {
  try { localStorage.removeItem(voiceHistoryKey(userId)); } catch { /* Storage may be disabled. */ }
  try { sessionStorage.removeItem(voiceSessionKey(userId)); } catch { /* Storage may be disabled. */ }
}

export function readHistory(key: string): VoiceEntry[] {
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(key) || "[]");
    if (!Array.isArray(rows)) return [];
    return rows.filter((row): row is VoiceEntry =>
      row && typeof row.id === "string" && typeof row.text === "string" &&
      typeof row.createdAt === "string" && Number.isFinite(Date.parse(row.createdAt)) &&
      (row.reply === undefined || typeof row.reply === "string")
    ).slice(0, 50);
  } catch { return []; }
}

export function readPreferences(key: string): Preferences {
  const defaults: Preferences = { mode: "dictation", language: "en-US", voice: "", rate: 1, draft: "" };
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || "{}");
    return {
      mode: saved.mode === "conversation" ? "conversation" : "dictation",
      language: typeof saved.language === "string" ? saved.language : defaults.language,
      voice: typeof saved.voice === "string" ? saved.voice : "",
      rate: speeds.includes(saved.rate) ? saved.rate : 1,
      draft: typeof saved.draft === "string" ? saved.draft : "",
    };
  } catch { return defaults; }
}
