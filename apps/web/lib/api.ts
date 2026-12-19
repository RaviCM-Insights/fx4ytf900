import type { AssistantSettings, AuthResponse, Conversation, DocumentFile, Memory, Message, Source, SpeechVoiceOptions, ToolInfo, User } from "@/types";

// Use the Next.js same-origin proxy by default so browser cookies are not split
// between localhost/127.0.0.1 and direct API calls do not depend on CORS.
const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL || "/api";

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

function csrfToken(): string {
  if (typeof document === "undefined") return "";
  for (const name of ["__Host-assistant_csrf", "assistant_csrf"]) {
    const prefix = `${name}=`;
    const entry = document.cookie.split(";").map((part) => part.trim()).find((part) => part.startsWith(prefix));
    if (!entry) continue;
    try {
      return decodeURIComponent(entry.slice(prefix.length));
    } catch {
      return "";
    }
  }
  return "";
}

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (!(init.body instanceof FormData) && init.body !== undefined) headers.set("Content-Type", "application/json");
  if (init.method && !["GET", "HEAD", "OPTIONS"].includes(init.method.toUpperCase())) {
    const token = csrfToken();
    if (token) headers.set("X-CSRF-Token", token);
  }
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, { ...init, headers, credentials: "include" });
  } catch {
    throw new ApiError("Cannot reach the API server. Start the API and web servers, then retry.", 0);
  }
  if (response.status === 204) return undefined as T;
  const contentType = response.headers.get("content-type") || "";
  const body = contentType.includes("application/json") ? await response.json() : await response.text();
  if (!response.ok) {
    const detail = typeof body === "object" && body !== null ? body.detail : undefined;
    const message = typeof detail === "string" ? detail : detail?.message || (response.status >= 500 ? "The API server could not complete this request. Check that it is running, then retry." : `Request failed (${response.status})`);
    const code = typeof detail === "object" && detail !== null ? detail.code : undefined;
    throw new ApiError(message, response.status, code);
  }
  return body as T;
}

export async function requestFile(path: string, body: unknown): Promise<Blob> {
  const headers = new Headers({ "Content-Type": "application/json" });
  const token = csrfToken();
  if (token) headers.set("X-CSRF-Token", token);
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method: "POST",
      headers,
      credentials: "include",
      body: JSON.stringify(body),
    });
  } catch {
    throw new ApiError("Cannot reach the API server. Start the API and retry.", 0);
  }
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    const detail = typeof payload === "object" && payload !== null ? payload.detail : undefined;
    const message = typeof detail === "string" ? detail
      : typeof detail === "object" && detail !== null && "message" in detail && typeof detail.message === "string" ? detail.message
      : response.status >= 500 ? "The document could not be exported. Check the API logs, then retry."
      : `Request failed (${response.status})`;
    throw new ApiError(message, response.status, typeof detail === "object" && detail !== null && "code" in detail && typeof detail.code === "string" ? detail.code : undefined);
  }
  const file = await response.blob();
  if (!file.size) throw new ApiError("The document export was empty.", response.status);
  return file;
}

export const api = {
  sendMessage: async (message: string): Promise<string> => {
    const headers = new Headers({ "Content-Type": "application/json" });
    const token = csrfToken();
    if (token) headers.set("X-CSRF-Token", token);
    let response: Response;
    try {
      response = await fetch(`${API_BASE}/chat`, {
        method: "POST",
        headers,
        credentials: "include",
        body: JSON.stringify({ message: message.trim() }),
      });
    } catch {
      throw new ApiError("Cannot reach the API server. Start it and retry.", 0);
    }
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const detail = typeof body === "object" && body !== null ? body.detail : undefined;
      const message = typeof detail === "string" ? detail : typeof detail?.message === "string" ? detail.message : typeof body?.error === "string" ? body.error : `Request failed (${response.status})`;
      throw new ApiError(message, response.status, typeof detail === "object" && detail !== null ? detail.code : undefined);
    }
    if (typeof body.reply !== "string") throw new ApiError("The API returned an invalid assistant response.", response.status);
    return body.reply;
  },
  me: () => request<User>("/auth/me"),
  login: (email: string, password: string) => request<AuthResponse>("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }),
  register: (email: string, password: string) => request<AuthResponse>("/auth/register", { method: "POST", body: JSON.stringify({ email, password }) }),
  requestPasswordReset: (email: string) => request<{ message: string }>("/auth/password-reset/request", { method: "POST", body: JSON.stringify({ email }) }),
  confirmPasswordReset: (token: string, password: string, confirmPassword: string) => request<{ message: string }>("/auth/password-reset/confirm", {
    method: "POST",
    body: JSON.stringify({ token, password, confirm_password: confirmPassword }),
  }),
  logout: () => request<void>("/auth/logout", { method: "POST" }),
  conversations: () => request<Conversation[]>("/conversations"),
  createConversation: () => request<Conversation>("/conversations", { method: "POST", body: JSON.stringify({ title: "New conversation" }) }),
  renameConversation: (id: string, title: string) => request<Conversation>(`/conversations/${id}`, { method: "PATCH", body: JSON.stringify({ title }) }),
  deleteConversation: (id: string) => request<void>(`/conversations/${id}`, { method: "DELETE" }),
  messages: (id: string) => request<Message[]>(`/conversations/${id}/messages`),
  memories: () => request<Memory[]>("/memories"),
  createMemory: (content: string, source: string | null) => request<Memory>("/memories", { method: "POST", body: JSON.stringify({ content, source }) }),
  updateMemory: (id: string, content: string) => request<Memory>(`/memories/${id}`, { method: "PATCH", body: JSON.stringify({ content }) }),
  deleteMemory: (id: string) => request<void>(`/memories/${id}`, { method: "DELETE" }),
  documents: () => request<DocumentFile[]>("/documents"),
  searchDocuments: (query: string) => request<Source[]>("/documents/search", { method: "POST", body: JSON.stringify({ query, limit: 5 }) }),
  deleteDocument: (id: string) => request<void>(`/documents/${id}`, { method: "DELETE" }),
  reindexDocument: (id: string) => request<DocumentFile>(`/documents/${id}/reindex`, { method: "POST" }),
  settings: () => request<AssistantSettings>("/settings"),
  saveSettings: (settings: AssistantSettings) => request<AssistantSettings>("/settings", { method: "PUT", body: JSON.stringify(settings) }),
  models: () => request<{ models: string[] }>("/settings/models"),
  tools: () => request<{ tools: ToolInfo[] }>("/tools"),
  runTool: (name: string, input: Record<string, unknown>) => request<Record<string, unknown>>(`/tools/${name}`, { method: "POST", body: JSON.stringify(input) }),
  generateImage: async (prompt: string, signal?: AbortSignal): Promise<Blob> => {
    const headers = new Headers({ "Content-Type": "application/json" });
    const token = csrfToken();
    if (token) headers.set("X-CSRF-Token", token);
    let response: Response;
    try {
      response = await fetch(`${API_BASE}/tools/image-generation`, {
        method: "POST",
        headers,
        credentials: "include",
        body: JSON.stringify({ prompt }),
        signal,
      });
    } catch {
      throw new ApiError("Cannot reach the image-generation service. Start the API and retry.", 0);
    }
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      const detail = typeof body === "object" && body !== null ? body.detail : undefined;
      const message = typeof detail === "string" ? detail : typeof detail?.message === "string" ? detail.message : "Image generation failed. Retry the request.";
      throw new ApiError(message, response.status, typeof detail === "object" && detail !== null ? detail.code : undefined);
    }
    const image = await response.blob();
    if (!image.size || !["image/jpeg", "image/png", "image/webp"].includes(image.type)) {
      throw new ApiError("The image service returned an unsupported image.", response.status);
    }
    return image;
  },
  exportData: () => request<Record<string, unknown>>("/account/export"),
  deleteAccount: (password: string) => request<void>("/account", { method: "DELETE", body: JSON.stringify({ password }) }),
  speechVoices: (signal?: AbortSignal) => request<SpeechVoiceOptions>("/voice/voices", { signal }),
  voiceReply: (text: string, history: { question: string; reply: string }[], signal: AbortSignal) =>
    request<{ reply: string }>("/voice/reply", { method: "POST", body: JSON.stringify({ text, history }), signal }),
  transcribeAudio: (audio: File, signal?: AbortSignal) => {
    const form = new FormData();
    form.set("file", audio);
    return request<{ text: string }>("/voice/transcribe", { method: "POST", body: form, signal });
  },
  cleanTranscript: (text: string, signal?: AbortSignal) => request<{ text: string }>("/voice/cleanup", {
    method: "POST",
    body: JSON.stringify({ text }),
    signal,
  }),
  synthesizeSpeech: async (text: string, language: string, voice: string, signal?: AbortSignal): Promise<Blob> => {
    const headers = new Headers({ "Content-Type": "application/json" });
    const token = csrfToken();
    if (token) headers.set("X-CSRF-Token", token);
    let response: Response;
    try {
      response = await fetch(`${API_BASE}/voice/synthesize`, {
        method: "POST",
        headers,
        credentials: "include",
        body: JSON.stringify({ text, language, voice }),
        signal,
      });
    } catch {
      throw new ApiError("Cannot reach the voice service. Check the API server and retry.", 0);
    }
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      const detail = typeof body === "object" && body !== null ? body.detail : undefined;
      const message = typeof detail === "string" ? detail : typeof detail?.message === "string" ? detail.message : `Voice request failed (${response.status})`;
      const code = typeof detail === "object" && detail !== null ? detail.code : undefined;
      throw new ApiError(message, response.status, code);
    }
    return response.blob();
  },
  uploadDocument: (file: File) => {
    const form = new FormData();
    form.set("file", file);
    return request<DocumentFile>("/documents", { method: "POST", body: form });
  },
  convertDocumentToDocx: async (id: string): Promise<Blob> => {
    const headers = new Headers();
    const token = csrfToken();
    if (token) headers.set("X-CSRF-Token", token);
    let response: Response;
    try {
      response = await fetch(`${API_BASE}/documents/${encodeURIComponent(id)}/convert/docx`, {
        method: "POST",
        headers,
        credentials: "include",
      });
    } catch {
      throw new ApiError("Cannot reach the API server. Restart the API and try again.", 0);
    }
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new ApiError(typeof body.detail === "string" ? body.detail : `Document conversion failed (${response.status}).`, response.status);
    }
    return response.blob();
  },
  exportAnalysisDocx: async (title: string, content: string): Promise<Blob> => {
    const headers = new Headers({ "Content-Type": "application/json" });
    const token = csrfToken();
    if (token) headers.set("X-CSRF-Token", token);
    let response: Response;
    try {
      response = await fetch(`${API_BASE}/documents/export/docx`, {
        method: "POST",
        headers,
        credentials: "include",
        body: JSON.stringify({ title, content }),
      });
    } catch {
      throw new ApiError("Cannot reach the API server. Restart the API and try again.", 0);
    }
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new ApiError(typeof body.detail === "string" ? body.detail : `Document export failed (${response.status}).`, response.status);
    }
    return response.blob();
  },
};

export async function streamMessage(
  conversationId: string,
  content: string,
  handlers: { onDelta: (text: string) => void; onSources: (sources: Source[]) => void; onError: (message: string) => void },
  options: { signal?: AbortSignal; regenerate?: boolean; documentIds?: string[] } = {},
): Promise<void> {
  const headers = new Headers({ "Content-Type": "application/json" });
  const token = csrfToken();
  if (token) headers.set("X-CSRF-Token", token);
  const path = options.regenerate ? "regenerate" : "messages";
  const response = await fetch(`${API_BASE}/conversations/${conversationId}/${path}`, {
    method: "POST",
    headers,
    credentials: "include",
    body: options.regenerate ? undefined : JSON.stringify({ content, document_ids: options.documentIds ?? [] }),
    signal: options.signal,
  });
  if (!response.ok || !response.body) {
    const body = await response.json().catch(() => ({}));
    const detail = typeof body === "object" && body !== null ? body.detail : undefined;
    const message = typeof detail === "string" ? detail : typeof detail?.message === "string" ? detail.message : `Request failed (${response.status})`;
    handlers.onError(message);
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let streamFailed = false;
  let receivedDone = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let boundary = buffer.indexOf("\n\n");
      while (boundary >= 0) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const eventName = frame.split("\n").find((line) => line.startsWith("event: "))?.slice(7) || "message";
        const dataLine = frame.split("\n").find((line) => line.startsWith("data: "))?.slice(6);
        if (dataLine) {
          let data: { text?: string; sources?: Source[]; message?: string };
          try {
            data = JSON.parse(dataLine) as { text?: string; sources?: Source[]; message?: string };
          } catch {
            handlers.onError("The response stream could not be read.");
            streamFailed = true;
            break;
          }
          if (eventName === "delta" && data.text) handlers.onDelta(data.text);
          if (eventName === "sources" && data.sources) handlers.onSources(data.sources);
          if (eventName === "error") {
            handlers.onError(data.message || "The response could not be completed.");
            streamFailed = true;
            break;
          }
          if (eventName === "done") receivedDone = true;
        }
        if (streamFailed) break;
        boundary = buffer.indexOf("\n\n");
      }
      if (streamFailed) {
        await reader.cancel();
        break;
      }
      if (done) break;
    }
  } finally {
    reader.releaseLock();
  }
  if (!streamFailed && !receivedDone) handlers.onError("The response stream ended before it was complete. Retry the message.");
}

