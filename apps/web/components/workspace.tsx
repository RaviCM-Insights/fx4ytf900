"use client";

import type { ChangeEvent, FormEvent, KeyboardEvent, ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { ApiError, api, streamMessage } from "@/lib/api";
import { useTheme } from "@/lib/use-theme";
import { clearVoiceStorage } from "@/lib/voice-history";
import type { AssistantSettings, Conversation, DocumentFile, Message, Source, User } from "@/types";
import { DocumentsPanel } from "@/components/documents-panel";
import { Icon, type IconName } from "@/components/icon";
import { MemoryPanel } from "@/components/memory-panel";
import { SettingsPanel } from "@/components/settings-panel";

type Section = "chat" | "voice" | "calls" | "memories" | "documents" | "settings";

const VoiceAssistant = dynamic(() => import("@/components/voice-assistant").then((module) => module.VoiceAssistant), {
  loading: () => <p role="status">Opening Voice Assistant…</p>,
});
const CallSessions = dynamic(() => import("@/components/call-sessions").then((module) => module.CallSessions), {
  loading: () => <p role="status">Opening call sessions…</p>,
});
const DocumentGenerator = dynamic(() => import("@/components/document-generation").then((module) => module.DocumentGenerator), {
  loading: () => <p role="status">Opening document generator…</p>,
});
const MAX_BATCH_UPLOAD_FILES = 12;

const navItems: { id: Section; label: string; icon: IconName }[] = [
  { id: "chat", label: "Conversations", icon: "chat" },
  { id: "voice", label: "Voice Assistant", icon: "mic" },
  { id: "calls", label: "Call Sessions", icon: "phone" },
  { id: "documents", label: "Knowledge Base", icon: "library" },
  { id: "memories", label: "Memories", icon: "bookmark" },
];

const suggestions = [
  { icon: "pen", title: "Write & create", copy: "Shape a draft, plan, or idea", prompt: "Help me develop an idea into a clear, polished piece of writing." },
  { icon: "code", title: "Code & debug", copy: "Solve a technical problem", prompt: "Help me debug a coding problem. Ask for the relevant code and error if needed." },
  { icon: "chart", title: "Analyze data", copy: "Find patterns in your data", prompt: "Help me analyze a dataset. Tell me what format or information you need." },
  { icon: "book", title: "Learn something new", copy: "Explore a topic step by step", prompt: "Teach me a topic clearly, starting with a simple explanation and a practical example." },
] as const;

function formatDate(value: string) {
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date(value));
}

function displayNameFromEmail(email: string): string {
  const localPart = email.split("@", 1)[0]?.split("+", 1)[0] ?? "";
  const words = localPart.replace(/[._-]+/gu, " ").replace(/[^\p{L}\p{N}\s]/gu, " ").trim().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return "there";
  return words.slice(0, 3).map((word) => `${word.slice(0, 1).toLocaleUpperCase()}${word.slice(1)}`).join(" ");
}

const codeKeywords: Record<string, string[]> = {
  bash: ["if", "then", "else", "fi", "for", "do", "done", "function", "export", "case", "esac"],
  c: ["auto", "break", "case", "char", "const", "continue", "default", "do", "double", "else", "enum", "extern", "float", "for", "goto", "if", "int", "long", "return", "short", "signed", "sizeof", "static", "struct", "switch", "typedef", "union", "unsigned", "void", "volatile", "while"],
  cpp: ["auto", "bool", "break", "case", "char", "class", "const", "continue", "default", "delete", "do", "double", "else", "enum", "float", "for", "if", "int", "namespace", "new", "nullptr", "private", "protected", "public", "return", "static", "struct", "switch", "template", "this", "using", "virtual", "void", "while"],
  css: ["@media", "@import", "important", "initial", "inherit", "unset"],
  go: ["break", "case", "chan", "const", "continue", "default", "defer", "else", "fallthrough", "for", "func", "go", "goto", "if", "import", "interface", "map", "package", "range", "return", "select", "struct", "switch", "type", "var"],
  java: ["abstract", "boolean", "break", "byte", "case", "catch", "char", "class", "const", "continue", "default", "do", "double", "else", "enum", "extends", "final", "finally", "float", "for", "if", "implements", "import", "instanceof", "int", "interface", "long", "new", "package", "private", "protected", "public", "return", "static", "super", "switch", "this", "throw", "try", "void", "while"],
  javascript: ["async", "await", "break", "case", "catch", "class", "const", "continue", "default", "delete", "do", "else", "export", "extends", "false", "finally", "for", "function", "if", "import", "in", "instanceof", "let", "new", "null", "of", "return", "static", "super", "switch", "this", "throw", "true", "try", "typeof", "undefined", "var", "void", "while", "yield"],
  json: ["false", "null", "true"],
  python: ["and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif", "else", "except", "False", "finally", "for", "from", "global", "if", "import", "in", "is", "lambda", "None", "nonlocal", "not", "or", "pass", "raise", "return", "True", "try", "while", "with", "yield"],
  rust: ["as", "async", "await", "break", "const", "continue", "crate", "else", "enum", "extern", "false", "fn", "for", "if", "impl", "in", "let", "loop", "match", "mod", "move", "mut", "pub", "ref", "return", "self", "Self", "static", "struct", "super", "trait", "true", "type", "unsafe", "use", "where", "while"],
  sql: ["and", "as", "asc", "between", "by", "case", "create", "delete", "desc", "distinct", "drop", "else", "end", "from", "group", "having", "in", "insert", "into", "is", "join", "like", "limit", "not", "null", "on", "or", "order", "select", "set", "table", "then", "update", "values", "when", "where"],
  typescript: ["any", "as", "async", "await", "boolean", "break", "case", "catch", "class", "const", "continue", "default", "delete", "do", "else", "enum", "export", "extends", "false", "finally", "for", "from", "function", "if", "implements", "import", "in", "instanceof", "interface", "let", "new", "null", "of", "private", "protected", "public", "readonly", "return", "static", "string", "super", "switch", "this", "throw", "true", "try", "type", "typeof", "undefined", "var", "void", "while", "yield"],
  yaml: ["false", "no", "null", "true", "yes"],
};

const codeLanguageAliases: Record<string, string> = {
  cjs: "javascript", h: "c", hpp: "cpp", js: "javascript", jsx: "javascript", mjs: "javascript", py: "python", sh: "bash", shell: "bash", ts: "typescript", tsx: "typescript", yml: "yaml",
};

function highlightCode(source: string, language: string): ReactNode[] {
  const normalizedLanguage = codeLanguageAliases[language.toLowerCase()] || language.toLowerCase();
  const keywords = codeKeywords[normalizedLanguage];
  if (!keywords) return [source];
  const keywordPattern = `\\b(?:${keywords.map((keyword) => keyword.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("|")})\\b`;
  const commentPattern = ["python", "bash", "yaml"].includes(normalizedLanguage)
    ? "#[^\\n]*"
    : normalizedLanguage === "sql"
      ? "--[^\\n]*|/\\*[\\s\\S]*?\\*/"
      : "//[^\\n]*|/\\*[\\s\\S]*?\\*/";
  const stringPattern = "\"(?:\\\\.|[^\"\\\\])*\"|'(?:\\\\.|[^'\\\\])*'";
  const pattern = new RegExp(`(${commentPattern}|${stringPattern}|${keywordPattern}|\\b\\d+(?:\\.\\d+)?\\b)`, "gu");
  const highlighted: ReactNode[] = [];
  let cursor = 0;
  let tokenIndex = 0;
  for (const match of source.matchAll(pattern)) {
    const token = match[0];
    const start = match.index ?? cursor;
    if (start > cursor) highlighted.push(source.slice(cursor, start));
    const className = token.startsWith("//") || token.startsWith("/*") || token.startsWith("#") || token.startsWith("--")
      ? "syntax-comment"
      : token.startsWith("\"") || token.startsWith("'")
        ? "syntax-string"
        : /^\d/u.test(token) ? "syntax-number" : "syntax-keyword";
    highlighted.push(<span className={className} key={`${start}-${tokenIndex}`}>{token}</span>);
    cursor = start + token.length;
    tokenIndex += 1;
  }
  if (cursor < source.length) highlighted.push(source.slice(cursor));
  return highlighted;
}

function AuthScreen({ onAuth }: { onAuth: (user: User) => void }) {
  const [mode, setMode] = useState<"login" | "register" | "forgot">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      if (mode === "forgot") {
        const result = await api.requestPasswordReset(email);
        setMessage(result.message);
      } else {
        const result = mode === "login" ? await api.login(email, password) : await api.register(email, password);
        onAuth(result.user);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not sign in. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-page">
      <div className="auth-ambient ambient-one" />
      <div className="auth-ambient ambient-two" />
      <section className="auth-card">
        <div className="auth-brand"><span className="brand-mark"><Icon name="spark" size={25} /></span>Personal AI</div>
        <h1>{mode === "login" ? "Welcome back." : mode === "register" ? "Create your account" : "Reset your password"}</h1>
        <p className="auth-copy">{mode === "forgot" ? "Enter your account email and we’ll send a one-time reset link if it matches an account." : mode === "login" ? "Sign in to your conversations, files, and saved memories." : "Create a private workspace for your conversations, files, and memories."}</p>
        <form className="auth-form" onSubmit={submit}>
          <label htmlFor="email">Email address</label>
          <input id="email" autoComplete="email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} required maxLength={320} />
          {mode !== "forgot" && <>
            <label htmlFor="password">Password</label>
            <input id="password" autoComplete={mode === "login" ? "current-password" : "new-password"} type="password" value={password} onChange={(event) => setPassword(event.target.value)} required minLength={12} maxLength={256} />
            <p className="field-hint">Use at least 12 characters.</p>
          </>}
          {mode === "login" && <p className="auth-forgot"><button className="text-button" type="button" onClick={() => { setMode("forgot"); setPassword(""); setError(""); setMessage(""); }}>Forgot your password?</button></p>}
          {error && <div className="notice notice-error" role="alert">{error}</div>}
          {message && <div className="notice notice-success" role="status">{message}</div>}
          <button className="button button-primary auth-submit" type="submit" disabled={busy}>
            {busy ? "One moment…" : mode === "login" ? "Sign in" : mode === "register" ? "Create account" : "Send reset link"}
            <Icon name="arrowRight" />
          </button>
        </form>
        <p className="auth-switch">
          {mode === "register" ? "Already have an account?" : mode === "forgot" ? "Remember your password?" : "New here?"}{" "}
          <button className="text-button" type="button" onClick={() => { setMode(mode === "login" ? "register" : "login"); setError(""); setMessage(""); }}>
            {mode === "login" ? "Create an account" : "Sign in"}
          </button>
        </p>
        <p className="auth-footnote"><Icon name="shield" size={15} />You choose which memories to save.</p>
      </section>
    </main>
  );
}

export function Workspace() {
  const [user, setUser] = useState<User | null>(null);
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState("");
  const pathname = usePathname();
  const standalone = pathname === "/voice" ? "voice" : pathname === "/call-sessions" ? "calls" : null;
  const [workspaceSection, setWorkspaceSection] = useState<Exclude<Section, "voice" | "calls">>("chat");
  const section = standalone ?? workspaceSection;

  function setSection(target: Section) {
    if (target !== "voice" && target !== "calls") setWorkspaceSection(target);
    const url = target === "voice" ? "/voice" : target === "calls" ? "/call-sessions" : "/";
    if (url !== pathname) window.history.pushState(null, "", url);
  }
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [chatAttachments, setChatAttachments] = useState<DocumentFile[]>([]);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const [convertingDocumentId, setConvertingDocumentId] = useState("");
  const [attachmentError, setAttachmentError] = useState("");
  const [busy, setBusy] = useState(false);
  const [streamError, setStreamError] = useState("");
  const [retryAvailable, setRetryAvailable] = useState(false);
  const [lastPrompt, setLastPrompt] = useState("");
  const { theme, toggleTheme } = useTheme();
  const [assistantSettings, setAssistantSettings] = useState<AssistantSettings | null>(null);
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [modelError, setModelError] = useState("");
  const [modelSaving, setModelSaving] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [mobileViewport, setMobileViewport] = useState(false);
  const sidebarButtonRef = useRef<HTMLButtonElement>(null);
  const [conversationSearch, setConversationSearch] = useState("");
  const [deletingConversationId, setDeletingConversationId] = useState<string | null>(null);
  const [imageGenerationOpen, setImageGenerationOpen] = useState(false);
  const imageDialogRef = useRef<HTMLDialogElement>(null);
  const imagePromptRef = useRef<HTMLTextAreaElement>(null);
  const [imageGenerationPrompt, setImageGenerationPrompt] = useState("");
  const [imageGenerationLoading, setImageGenerationLoading] = useState(false);
  const [imageGenerationError, setImageGenerationError] = useState("");
  const [generatedImageUrl, setGeneratedImageUrl] = useState("");
  const [generatedImageType, setGeneratedImageType] = useState("image/jpeg");
  const [documentGeneratorFormat, setDocumentGeneratorFormat] = useState<"pdf" | "word" | "sheets" | null>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const generatedImageUrlRef = useRef<string | null>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const skipNextMessagesLoadRef = useRef<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const tailRef = useRef<HTMLDivElement>(null);
  const sessionGenerationRef = useRef(0);

  const loadConversations = useCallback(async () => {
    const generation = sessionGenerationRef.current;
    const rows = await api.conversations();
    if (generation === sessionGenerationRef.current) setConversations(rows);
    return rows;
  }, []);

  useEffect(() => {
    api.me().then(setUser).catch((reason: unknown) => {
      if (!(reason instanceof ApiError) || reason.status !== 401) setBootError(reason instanceof Error ? reason.message : "The API could not be reached.");
    }).finally(() => setBooting(false));
  }, []);

  useEffect(() => () => {
    if (generatedImageUrlRef.current) URL.revokeObjectURL(generatedImageUrlRef.current);
  }, []);

  useEffect(() => {
    const dialog = imageDialogRef.current;
    if (!imageGenerationOpen || !dialog) return;
    const trigger = document.activeElement;
    dialog.showModal();
    imagePromptRef.current?.focus();
    return () => {
      dialog.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, [imageGenerationOpen]);

  useEffect(() => {
    if (!user || standalone) return;
    const generation = sessionGenerationRef.current;
    loadConversations().then((rows) => {
      if (generation === sessionGenerationRef.current && !activeId && rows.length > 0) setActiveId(rows[0].id);
    }).catch((reason: unknown) => {
      if (generation === sessionGenerationRef.current) setBootError(reason instanceof Error ? reason.message : "Could not load conversations.");
    });
  }, [user, loadConversations, activeId, standalone]);

  useEffect(() => {
    if (!user) {
      setAssistantSettings(null);
      setAvailableModels([]);
      setModelError("");
      return;
    }
    if (standalone) return;
    let cancelled = false;
    Promise.all([api.settings(), api.models()]).then(async ([settings, { models }]) => {
      if (cancelled) return;
      setAvailableModels(models);
      setModelError("");
      if (models.length && !models.includes(settings.model_id || "")) {
        try {
          settings = await api.saveSettings({ ...settings, model_id: models[0] });
        } catch (reason) {
          if (!cancelled) setModelError(reason instanceof Error ? `Could not auto-select an available model: ${reason.message}` : "Could not auto-select an available model.");
        }
      }
      if (!cancelled) setAssistantSettings(settings);
    }).catch((reason: unknown) => {
      if (!cancelled) setModelError(reason instanceof Error ? reason.message : "Could not load available models.");
    });
    return () => { cancelled = true; };
  }, [user, standalone]);

  useEffect(() => {
    const viewport = window.matchMedia("(max-width: 900px)");
    const syncViewport = () => {
      setMobileViewport(viewport.matches);
      if (!viewport.matches) setMobileNavOpen(false);
    };
    syncViewport();
    viewport.addEventListener("change", syncViewport);
    return () => viewport.removeEventListener("change", syncViewport);
  }, []);

  useEffect(() => {
    if (!mobileNavOpen) return;
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setMobileNavOpen(false);
        sidebarButtonRef.current?.focus();
      }
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [mobileNavOpen]);

  useEffect(() => {
    if (!activeId) return;
    if (skipNextMessagesLoadRef.current === activeId) {
      skipNextMessagesLoadRef.current = null;
      return;
    }
    let cancelled = false;
    setMessages([]);
    setStreamError("");
    setRetryAvailable(false);
    api.messages(activeId).then((rows) => {
      if (!cancelled) setMessages(rows);
    }).catch((reason: unknown) => {
      if (!cancelled) setStreamError(reason instanceof Error ? reason.message : "Could not load this conversation.");
    });
    return () => { cancelled = true; };
  }, [activeId]);

  useEffect(() => {
    if (!messages.length && !busy) return;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    tailRef.current?.scrollIntoView({ behavior: reducedMotion ? "instant" : "smooth", block: "end" });
  }, [messages, busy]);

  useEffect(() => {
    if (renamingId) renameInputRef.current?.focus();
  }, [renamingId]);

  function handleAuth(authenticatedUser: User) {
    sessionGenerationRef.current += 1;
    setUser(authenticatedUser);
    setBootError("");
  }

  async function signOut() {
    sessionGenerationRef.current += 1;
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    setBooting(true);
    setUser(null);
    setConversations([]);
    setMessages([]);
    setActiveId(null);
    setBusy(false);
    try { await api.logout(); } catch { /* Expired sessions are cleared locally as well. */ }
    finally { setBooting(false); }
  }

  function handleAccountDeleted() {
    if (user) clearVoiceStorage(user.id);
    sessionGenerationRef.current += 1;
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    setUser(null);
    setBootError("");
    setConversations([]);
    setMessages([]);
    setActiveId(null);
    setBusy(false);
    setBooting(false);
  }

  async function startNewConversation() {
    const generation = sessionGenerationRef.current;
    try {
      const conversation = await api.createConversation();
      if (generation !== sessionGenerationRef.current) return;
      setConversations((current) => [conversation, ...current]);
      setActiveId(conversation.id);
      setMessages([]);
      setSection("chat");
      setMobileNavOpen(false);
      setStreamError("");
      setRetryAvailable(false);
    } catch (reason) {
      if (generation !== sessionGenerationRef.current) return;
      setStreamError(reason instanceof Error ? reason.message : "Could not create a conversation.");
      setRetryAvailable(false);
      setSection("chat");
      setMobileNavOpen(false);
    }
  }

  function streamHandlers(generation: number, assistantMessageId: string) {
    return {
      onDelta: (text: string) => {
        if (generation === sessionGenerationRef.current) setMessages((current) => current.map((item) => item.id === assistantMessageId ? { ...item, content: item.content + text } : item));
      },
      onSources: (sources: Source[]) => {
        if (generation === sessionGenerationRef.current) setMessages((current) => current.map((item) => item.id === assistantMessageId ? { ...item, sources } : item));
      },
      onError: (message: string) => {
        if (generation !== sessionGenerationRef.current) return;
        setStreamError(message);
        setRetryAvailable(true);
        setMessages((current) => current.filter((item) => item.id !== assistantMessageId));
      },
    };
  }

  function stopGeneration() {
    streamAbortRef.current?.abort();
  }

  async function submitMessage(content = draft) {
    const messageText = content.trim();
    const clean = chatAttachments.length
      ? [messageText, `Please use these uploaded workspace documents as context: ${chatAttachments.map((file) => file.filename).join(", ")}.`].filter(Boolean).join("\n\n")
      : messageText;
    if (!clean || busy) return;
    setDraft("");
    if (composerRef.current) composerRef.current.style.height = "auto";
    setBusy(true);
    setStreamError("");
    setRetryAvailable(false);
    setLastPrompt(clean);
    setChatAttachments([]);
    const generation = sessionGenerationRef.current;
    const controller = new AbortController();
    streamAbortRef.current = controller;
    let conversationId = activeId;
    let assistantMessageId: string | null = null;
    try {
      if (!conversationId) {
        const created = await api.createConversation();
        if (generation !== sessionGenerationRef.current) return;
        conversationId = created.id;
        skipNextMessagesLoadRef.current = created.id;
        setActiveId(created.id);
        setConversations((current) => [created, ...current]);
      }
      const now = new Date().toISOString();
      const userMessage: Message = { id: crypto.randomUUID(), role: "user", content: clean, sources: [], created_at: now };
      assistantMessageId = crypto.randomUUID();
      const assistantMessage: Message = { id: assistantMessageId, role: "assistant", content: "", sources: [], created_at: now };
      setMessages((current) => [...current, userMessage, assistantMessage]);
      await streamMessage(conversationId, clean, streamHandlers(generation, assistantMessageId), { signal: controller.signal, documentIds: chatAttachments.map((file) => file.id) });
      if (generation !== sessionGenerationRef.current) return;
      try {
        await loadConversations();
      } catch (reason) {
        setStreamError(reason instanceof Error ? reason.message : "Could not refresh conversations.");
        setRetryAvailable(false);
      }
    } catch (reason) {
      if (generation !== sessionGenerationRef.current) return;
      setStreamError(controller.signal.aborted ? "Generation stopped. You can regenerate the response." : reason instanceof Error ? reason.message : "Could not send this message.");
      setRetryAvailable(true);
      if (assistantMessageId) {
        setMessages((current) => current.filter((item) => item.id !== assistantMessageId));
      }
    } finally {
      if (streamAbortRef.current === controller) streamAbortRef.current = null;
      if (generation === sessionGenerationRef.current) setBusy(false);
    }
  }

  async function uploadChatAttachment(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (files.length === 0) return;
    setAttachmentError("");
    const availableSlots = MAX_BATCH_UPLOAD_FILES - chatAttachments.length;
    if (files.length > availableSlots) {
      setAttachmentError(`You can attach up to ${MAX_BATCH_UPLOAD_FILES} files to one message. Remove an attachment before adding more.`);
      return;
    }
    const unsupported = files.find((file) => !/\.(txt|md|csv|pdf|docx|xlsx|pptx|png|jpe?g|webp|tiff?|bmp)$/iu.test(file.name));
    if (unsupported) {
      setAttachmentError("Supported formats: TXT, Markdown, CSV, PDF, DOCX, XLSX, PPTX, PNG, JPG, WEBP, TIFF, and BMP.");
      return;
    }
    setUploadingAttachment(true);
    const uploaded: DocumentFile[] = [];
    try {
      for (const file of files) {
        try {
          uploaded.push(await api.uploadDocument(file));
        } catch (reason) {
          const detail = reason instanceof Error ? reason.message : "Upload failed.";
          setAttachmentError(uploaded.length
            ? `Uploaded ${uploaded.length} of ${files.length} files. ${file.name} failed: ${detail} You can retry the remaining files.`
            : `${file.name}: ${detail}`);
          break;
        }
      }
      if (uploaded.length) setChatAttachments((current) => [...current, ...uploaded]);
    } finally {
      setUploadingAttachment(false);
    }
  }

  async function downloadConvertedDocument(file: DocumentFile) {
    setConvertingDocumentId(file.id);
    setAttachmentError("");
    try {
      const blob = await api.convertDocumentToDocx(file.id);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${file.filename.replace(/\.[^.]+$/u, "")}-formatted.docx`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
    } catch (reason) {
      setAttachmentError(reason instanceof Error ? reason.message : "Could not convert this document.");
    } finally {
      setConvertingDocumentId("");
    }
  }

  async function regenerateLastResponse(sourceMessages: Message[] = messages) {
    if (busy || !activeId) return;
    const latest = sourceMessages.at(-1);
    const lastUserMessage = [...sourceMessages].reverse().find((message) => message.role === "user");
    if (!lastUserMessage || (latest?.role !== "assistant" && latest?.role !== "user")) return;
    const conversationId = activeId;
    const prompt = lastUserMessage.content;
    const generation = sessionGenerationRef.current;
    const controller = new AbortController();
    const assistantMessageId = crypto.randomUUID();
    const optimisticAssistant: Message = { id: assistantMessageId, role: "assistant", content: "", sources: [], created_at: new Date().toISOString() };
    const baseMessages = latest.role === "assistant" ? sourceMessages.slice(0, -1) : sourceMessages;
    setMessages([...baseMessages, optimisticAssistant]);
    setLastPrompt(prompt);
    setBusy(true);
    setStreamError("");
    setRetryAvailable(false);
    streamAbortRef.current = controller;
    try {
      await streamMessage(conversationId, prompt, streamHandlers(generation, assistantMessageId), { signal: controller.signal, regenerate: true, documentIds: lastUserMessage.sources.map((source) => source.document_id) });
      if (generation === sessionGenerationRef.current) await loadConversations();
    } catch (reason) {
      if (generation !== sessionGenerationRef.current) return;
      setStreamError(controller.signal.aborted ? "Generation stopped. You can regenerate the response." : reason instanceof Error ? reason.message : "Could not regenerate this response.");
      setRetryAvailable(true);
      setMessages((current) => current.filter((item) => item.id !== assistantMessageId));
    } finally {
      if (streamAbortRef.current === controller) streamAbortRef.current = null;
      if (generation === sessionGenerationRef.current) setBusy(false);
    }
  }

  async function retryLastResponse() {
    if (busy || !lastPrompt.trim()) return;
    if (!activeId) {
      await submitMessage(lastPrompt);
      return;
    }
    try {
      const currentMessages = await api.messages(activeId);
      const latestUser = [...currentMessages].reverse().find((message) => message.role === "user");
      setMessages(currentMessages);
      if (latestUser?.content === lastPrompt) {
        await regenerateLastResponse(currentMessages);
      } else {
        await submitMessage(lastPrompt);
      }
    } catch (reason) {
      setStreamError(reason instanceof Error ? reason.message : "Could not load the conversation to retry.");
      setRetryAvailable(false);
    }
  }

  async function changeModel(modelId: string) {
    if (!assistantSettings || modelSaving) return;
    setModelSaving(true);
    setModelError("");
    try {
      const updated = await api.saveSettings({ ...assistantSettings, model_id: modelId || null });
      setAssistantSettings(updated);
    } catch (reason) {
      setModelError(reason instanceof Error ? reason.message : "Could not change the assistant model.");
    } finally {
      setModelSaving(false);
    }
  }

  function onComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void submitMessage();
    }
  }

  function updateDraft(value: string, textarea: HTMLTextAreaElement) {
    setDraft(value);
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 176)}px`;
  }

  async function saveRename(id: string) {
    const generation = sessionGenerationRef.current;
    const title = renameValue.trim();
    if (!title) return;
    try {
      const updated = await api.renameConversation(id, title);
      if (generation !== sessionGenerationRef.current) return;
      setConversations((rows) => rows.map((row) => row.id === id ? updated : row));
      setRenamingId(null);
    } catch (reason) {
      if (generation !== sessionGenerationRef.current) return;
      setStreamError(reason instanceof Error ? reason.message : "Could not rename conversation.");
      setRetryAvailable(false);
    }
  }

  async function deleteConversation(id: string) {
    if (deletingConversationId) return;
    if (!window.confirm("Delete this conversation and its messages?")) return;
    const generation = sessionGenerationRef.current;
    setDeletingConversationId(id);
    try {
      await api.deleteConversation(id);
      if (generation !== sessionGenerationRef.current) return;
      const remaining = conversations.filter((row) => row.id !== id);
      setConversations(remaining);
      if (activeId === id) {
        setActiveId(remaining[0]?.id ?? null);
        setMessages([]);
      }
    } catch (reason) {
      if (generation !== sessionGenerationRef.current) return;
      setStreamError(reason instanceof Error ? reason.message : "Could not delete conversation.");
      setRetryAvailable(false);
    } finally {
      setDeletingConversationId(null);
    }
  }

  function clearGeneratedImage() {
    if (generatedImageUrlRef.current) URL.revokeObjectURL(generatedImageUrlRef.current);
    generatedImageUrlRef.current = null;
    setGeneratedImageUrl("");
  }

  async function submitImageGeneration(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const prompt = imageGenerationPrompt.trim();
    if (!prompt || imageGenerationLoading) return;
    setImageGenerationLoading(true);
    setImageGenerationError("");
    clearGeneratedImage();
    try {
      const image = await api.generateImage(prompt);
      const imageUrl = URL.createObjectURL(image);
      generatedImageUrlRef.current = imageUrl;
      setGeneratedImageType(image.type);
      setGeneratedImageUrl(imageUrl);
    } catch (reason) {
      setImageGenerationError(reason instanceof Error ? reason.message : "Image generation failed. Retry the request.");
    } finally {
      setImageGenerationLoading(false);
    }
  }

  if (booting) return <div className="full-screen-state" aria-busy="true"><div className="workspace-skeleton" aria-hidden="true"><span /><span /><span /></div><span>Opening your workspace…</span></div>;
  if (!user) {
    return <>
      {bootError && <div className="api-banner" role="alert"><strong>API connection issue:</strong> {bootError} <button type="button" className="text-button" onClick={() => location.reload()}>Retry</button></div>}
      <AuthScreen onAuth={handleAuth} />
    </>;
  }

  const activeConversation = conversations.find((row) => row.id === activeId);
  const filteredConversations = conversations.filter((conversation) => conversation.title.toLocaleLowerCase().includes(conversationSearch.trim().toLocaleLowerCase()));
  const modelChoices = [...new Set([...availableModels, assistantSettings?.model_id].filter((model): model is string => Boolean(model)))];
  const navigateSidebar = (target: Section) => {
    setSection(target);
    setMobileNavOpen(false);
  };

  function openImageGeneration() {
    setImageGenerationError("");
    setImageGenerationOpen(true);
  }

  function openDocumentGenerator(format: "pdf" | "word" | "sheets") {
    setDocumentGeneratorFormat(format);
  }

  const toggleSidebar = () => {
    if (mobileViewport) {
      setMobileNavOpen((open) => !open);
      return;
    }
    setSidebarCollapsed((collapsed) => !collapsed);
  };

  return (
    <div className={`workspace ${section === "chat" ? "with-rail" : ""} ${sidebarCollapsed ? "sidebar-collapsed" : ""} ${mobileNavOpen ? "mobile-nav-open" : ""}`} data-theme={theme}>
      {mobileNavOpen && <button type="button" className="sidebar-backdrop" aria-label="Close navigation" onClick={() => setMobileNavOpen(false)} />}
      <aside className={`sidebar ${mobileNavOpen ? "is-open" : ""}`} id="workspace-sidebar" aria-label="Main navigation">
        <div className="sidebar-topline">
          <div className="sidebar-brand">
            <span className="brand-mark"><Icon name="spark" size={24} /></span>
            <div><strong>Personal AI</strong><small>Private workspace</small></div>
          </div>
        </div>
        {!standalone && <>
          <button type="button" className="button button-new" onClick={() => void startNewConversation()} disabled={busy}><Icon name="plus" /><span className="button-new-label">New chat</span></button>
          <label className="conversation-search"><Icon name="search" size={16} /><input value={conversationSearch} onChange={(event) => setConversationSearch(event.target.value)} placeholder="Search conversations" aria-label="Search conversations" /></label>
        </>}
        <nav className="side-nav" aria-label="Workspace">
          <p className="side-label">WORKSPACE</p>
          {navItems.map(({ id, label, icon }) => (
            <button key={id} type="button" className={`nav-item ${section === id ? "active" : ""}`}
              aria-current={section === id ? "page" : undefined} onClick={() => navigateSidebar(id)}>
              <Icon name={icon} className="nav-icon" /><span className="nav-label">{label}</span>
            </button>
          ))}
        </nav>
        {!standalone && <div className="conversation-list">
          <div className="recent-heading"><p className="side-label">RECENT CHATS</p><span>{filteredConversations.length}</span></div>
          {conversations.length === 0 && <p className="empty-sidebar">Your conversations will appear here.</p>}
          {conversations.length > 0 && filteredConversations.length === 0 && <p className="empty-sidebar">No chats match that search.</p>}
          {filteredConversations.map((conversation) => (
            <div key={conversation.id} className={`conversation-row ${activeId === conversation.id ? "selected" : ""}`}>
              {renamingId === conversation.id ? (
                <form className="rename-form" onSubmit={(event) => { event.preventDefault(); void saveRename(conversation.id); }}>
                  <input ref={renameInputRef} aria-label="Conversation title" value={renameValue} maxLength={160} onChange={(event) => setRenameValue(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") setRenamingId(null); }} />
                </form>
              ) : <button type="button" className="conversation-select" disabled={busy} onClick={() => { setActiveId(conversation.id); setSection("chat"); setMobileNavOpen(false); }}>
                <span className="conversation-title">{conversation.title}</span><span className="conversation-date">{formatDate(conversation.updated_at)}</span>
              </button>}
              <div className="row-actions">
                <button type="button" title="Rename conversation" aria-label={`Rename ${conversation.title}`} disabled={busy} onClick={() => { setRenameValue(conversation.title); setRenamingId(conversation.id); }}><Icon name="pen" size={15} /></button>
                <button type="button" className="delete-conversation-button" title="Delete conversation" aria-label={`Delete ${conversation.title}`} disabled={busy || deletingConversationId !== null} onClick={() => void deleteConversation(conversation.id)}>{deletingConversationId === conversation.id ? <span className="spinner" aria-hidden="true" /> : <Icon name="trash" size={15} />}</button>
              </div>
            </div>
          ))}
        </div>}
        <div className="sidebar-bottom">
          <button type="button" className={`nav-item sidebar-settings ${section === "settings" ? "active" : ""}`} onClick={() => { setSection("settings"); setMobileNavOpen(false); }} aria-current={section === "settings" ? "page" : undefined} aria-label="Settings and tools">
            <Icon name="sliders" className="nav-icon" /><span className="nav-label">Settings &amp; tools</span>
          </button>
          <div className="user-card"><div className="avatar">{user.email.slice(0, 1).toUpperCase()}</div><div className="user-email" title={user.email}>{user.email}</div><button type="button" className="icon-button" aria-label="Sign out" title="Sign out" onClick={() => void signOut()}><Icon name="logout" size={17} /></button></div>
        </div>
      </aside>

      <main className="main-column">
        <header className="topbar">
          <div className="topbar-leading">
            <button ref={sidebarButtonRef} type="button" className="sidebar-menu-button" onClick={toggleSidebar} aria-label="Toggle sidebar" aria-controls="workspace-sidebar" aria-expanded={mobileViewport ? mobileNavOpen : !sidebarCollapsed}><Icon name="sidebar" /></button>
            <div className="breadcrumb"><span>Personal AI</span><Icon name="chevronRight" size={13} /><strong>{navItems.find((item) => item.id === section)?.label ?? "Settings & tools"}</strong></div>
          </div>
          <div className="header-controls">
            <span className={`connection-status ${busy && section === "chat" ? "is-generating" : ""}`} title={busy && section === "chat" ? "The assistant is generating a response" : "Your authenticated API session is ready"}><i /> <span>{busy && section === "chat" ? "Generating" : "API ready"}</span></span>
            <button type="button" className="theme-button" onClick={toggleTheme} aria-label={`Switch to ${theme === "light" ? "dark" : "light"} theme`} title={`Switch to ${theme === "light" ? "dark" : "light"} theme`}><Icon name={theme === "light" ? "moon" : "sun"} /></button>
          </div>
        </header>

        {section === "chat" && <section className="chat-page" aria-label="Conversation">
          <div className="chat-heading"><div><p className="eyebrow">{messages.length === 0 ? `Welcome back, ${displayNameFromEmail(user.email)}` : "Conversations"}</p><h1>{messages.length === 0 ? "How can I help you today?" : activeConversation?.title || "Your conversation"}</h1></div></div>
          <div className={`message-scroller ${messages.length === 0 ? "empty" : ""}`} role="log" aria-live="polite" aria-label="Conversation messages">
            {messages.length === 0 ? <div className="welcome-panel">
              <div className="welcome-orbit"><Icon name="spark" size={34} /></div>
              <h2>Start with a prompt</h2>
              <p>Choose a suggestion to send it, or write your own message below.</p>
              <div className="suggestion-grid">
                {suggestions.map((suggestion) => (
                  <button type="button" key={suggestion.title} onClick={() => void submitMessage(suggestion.prompt)}>
                    <span className="suggestion-icon" data-icon={suggestion.icon}><Icon name={suggestion.icon} size={20} /></span>
                    <strong>{suggestion.title}</strong><small>{suggestion.copy}</small>
                    <Icon name="arrowUpRight" className="suggestion-arrow" size={15} />
                  </button>
                ))}
              </div>
            </div> : messages.map((message, index) => <MessageBubble
              key={message.id}
              message={message}
              canRegenerate={!busy && message.role === "assistant" && index === messages.length - 1 && messages[index - 1]?.role === "user"}
              onRegenerate={() => void regenerateLastResponse()}
            />)}
            {busy && messages[messages.length - 1]?.content === "" && <div className="typing-row"><div className="assistant-avatar"><Icon name="spark" size={17} /></div><span className="typing-dots"><i /><i /><i /></span><span>Thinking</span></div>}
            <div ref={tailRef} />
          </div>
          <div className="composer-wrap">
            {streamError && <div className="notice notice-error chat-error" role="alert"><span>{streamError}</span>{retryAvailable && <button type="button" className="button button-retry" onClick={() => void retryLastResponse()}>Retry</button>}</div>}
            {attachmentError && <div className="notice notice-error attachment-error" role="alert">{attachmentError}</div>}
            <form className="composer" onSubmit={(event) => { event.preventDefault(); void submitMessage(); }}>
              {chatAttachments.length > 0 && <fieldset className="chat-attachments">
                <legend className="visually-hidden">Documents attached to next message</legend>
                {chatAttachments.map((file) => (
                  <span className="chat-attachment" key={file.id}>
                    <Icon name="file" size={15} /><span className="attachment-name" title={file.filename}>{file.filename}</span>
                    <button type="button" className="convert-document-button" disabled={busy || uploadingAttachment || convertingDocumentId === file.id} onClick={() => void downloadConvertedDocument(file)}>
                      {convertingDocumentId === file.id ? "Preparing…" : "Download Word"}
                    </button>
                    <button type="button" aria-label={`Remove ${file.filename} from next message`} onClick={() => setChatAttachments((current) => current.filter((item) => item.id !== file.id))}><Icon name="close" size={14} /></button>
                  </span>
                ))}
                <button type="button" className="analyze-documents-button" disabled={busy || uploadingAttachment} onClick={() => void submitMessage(`Analyze the uploaded document${chatAttachments.length > 1 ? "s" : ""}. Summarize the key points, explain important details, and cite the document sources. ${draft.trim() ? `Also address this request: ${draft.trim()}` : ""}`)}>
                  Analyze {chatAttachments.length > 1 ? "documents" : "document"}
                </button>
              </fieldset>}
              <textarea ref={composerRef} value={draft} onChange={(event) => updateDraft(event.target.value, event.currentTarget)} onKeyDown={onComposerKeyDown} placeholder="Message your assistant…" aria-label="Message your assistant" rows={1} maxLength={20_000} disabled={busy} />
              <div className="composer-footer">
                <span className="composer-hints">
                  <label className={`attach-button ${uploadingAttachment || busy || chatAttachments.length >= MAX_BATCH_UPLOAD_FILES ? "disabled" : ""}`} title={`Attach up to ${MAX_BATCH_UPLOAD_FILES} documents or images at once`}>
                    <Icon name="clip" size={16} />
                    {uploadingAttachment ? "Uploading…" : `Add documents (${chatAttachments.length}/${MAX_BATCH_UPLOAD_FILES})`}
                    <input type="file" multiple accept=".txt,.md,.csv,.pdf,.docx,.xlsx,.pptx,.png,.jpg,.jpeg,.webp,.tif,.tiff,.bmp,text/plain,text/markdown,text/csv,application/pdf,image/png,image/jpeg,image/webp,image/tiff,image/bmp,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation"
                      onChange={(event) => void uploadChatAttachment(event)} disabled={uploadingAttachment || busy || chatAttachments.length >= MAX_BATCH_UPLOAD_FILES}
                      aria-label={`Add up to ${MAX_BATCH_UPLOAD_FILES} documents or images`} />
                  </label>
                  <span className="keyboard-hints"><kbd>Enter</kbd> to send <span className="muted">·</span> <kbd>Shift + Enter</kbd> for a new line</span>
                </span>
                {busy
                  ? <button className="send-button stop-button" type="button" aria-label="Stop generation" title="Stop generation" onClick={stopGeneration}><Icon name="stop" size={17} /></button>
                  : <button className="send-button" type="submit" aria-label="Send message" disabled={uploadingAttachment || (!draft.trim() && chatAttachments.length === 0)}><Icon name="arrowUp" size={20} /></button>}
              </div>
            </form>
            <p className="composer-note">AI can make mistakes. Check important information.</p>
          </div>
        </section>}
        {section === "voice" && <VoiceAssistant key={user.id} userId={user.id} />}
        {section === "calls" && <CallSessions key={user.id} />}
        {section === "memories" && <MemoryPanel />}
        {section === "documents" && <DocumentsPanel />}
        {section === "settings" && <SettingsPanel user={user} onSignOut={() => void signOut()} onAccountDeleted={handleAccountDeleted} onOpenImageGeneration={openImageGeneration} />}
      </main>
      {section === "chat" && <aside className="workspace-rail" aria-label="Assistant shortcuts">
        <section className="rail-card rail-model-card">
          <div className="rail-card-title"><span className="rail-icon"><Icon name="cube" /></span><strong>AI Model</strong></div>
          <select value={assistantSettings?.model_id ?? ""} disabled={!assistantSettings || modelSaving || modelChoices.length === 0} onChange={(event) => void changeModel(event.target.value)} aria-label="Choose AI model">
            {modelChoices.length === 0 && <option value="">{modelError ? "Models unavailable" : "Loading models…"}</option>}
            {modelChoices.map((model) => <option value={model} key={model}>{model}</option>)}
          </select>
        </section>
        <section className="rail-card">
          <div className="rail-card-title"><span className="rail-icon"><Icon name="grid" /></span><strong>Quick Tools</strong></div>
          <div className="rail-tool-grid">
            <button type="button" aria-haspopup="dialog" onClick={openImageGeneration}><span className="tool-icon" data-icon="wand"><Icon name="wand" size={20} /></span>Image Generation</button>
            <button type="button" aria-haspopup="dialog" onClick={() => openDocumentGenerator("pdf")}><span className="tool-icon" data-icon="file"><Icon name="file" size={20} /></span>PDF Generation</button>
            <button type="button" aria-haspopup="dialog" onClick={() => openDocumentGenerator("word")}><span className="tool-icon" data-icon="file"><Icon name="book" size={20} /></span>Word Generation</button>
            <button type="button" aria-haspopup="dialog" onClick={() => openDocumentGenerator("sheets")}><span className="tool-icon" data-icon="chart"><Icon name="chart" size={20} /></span>Google Sheets</button>
            <button type="button" onClick={() => navigateSidebar("documents")}><span className="tool-icon" data-icon="file"><Icon name="file" size={20} /></span>File Analysis</button>
            <button type="button" onClick={() => navigateSidebar("documents")}><span className="tool-icon" data-icon="image"><Icon name="image" size={20} /></span>Image &amp; Vision</button>
            <button type="button" onClick={() => navigateSidebar("settings")}><span className="tool-icon" data-icon="chart"><Icon name="chart" size={20} /></span>Data Tools</button>
          </div>
        </section>
        <section className="rail-card rail-recent-card">
          <div className="rail-card-title"><span className="rail-icon"><Icon name="history" /></span><strong>Recent Chats</strong><span className="rail-count">{conversations.length}</span></div>
          <div className="rail-recent-list">
            {conversations.slice(0, 4).map((conversation) => <button type="button" key={conversation.id} disabled={busy} className={activeId === conversation.id ? "selected" : ""} onClick={() => { setActiveId(conversation.id); setSection("chat"); }}>
              <Icon name="chat" size={16} className="rail-chat-icon" /><span className="rail-chat-copy"><strong>{conversation.title}</strong><small>{formatDate(conversation.updated_at)}</small></span>
            </button>)}
            {conversations.length === 0 && <p className="rail-empty">Your recent chats will appear here.</p>}
          </div>
        </section>
      </aside>}
      {documentGeneratorFormat && <DocumentGenerator key={documentGeneratorFormat} initialFormat={documentGeneratorFormat} onClose={() => setDocumentGeneratorFormat(null)} />}
      {imageGenerationOpen && <dialog ref={imageDialogRef} className="image-generation-overlay" aria-labelledby="image-generation-title" onCancel={(event) => { event.preventDefault(); setImageGenerationOpen(false); }}>
        <button type="button" className="image-generation-scrim" aria-label="Dismiss image generation" tabIndex={-1} onClick={() => setImageGenerationOpen(false)} />
        <div className="image-generation-dialog">
          <header className="image-generation-header">
            <div><span className="dialog-mark"><Icon name="wand" size={22} /></span><h2 id="image-generation-title">Image generation</h2><p>Describe the image you want. NVIDIA FLUX will create a 1024 × 1024 image.</p></div>
            <button type="button" className="image-generation-close" aria-label="Close image generation" onClick={() => setImageGenerationOpen(false)}><Icon name="close" /></button>
          </header>
          <form className="image-generation-form" onSubmit={(event) => void submitImageGeneration(event)}>
            <label htmlFor="image-generation-prompt">Image prompt</label>
            <textarea ref={imagePromptRef} id="image-generation-prompt" value={imageGenerationPrompt} onChange={(event) => setImageGenerationPrompt(event.target.value)} placeholder="A quiet mountain lake at sunrise, soft mist, cinematic natural light…" maxLength={10_000} required rows={4} />
            <div className="image-generation-form-footer"><span>{imageGenerationPrompt.length.toLocaleString()} / 10,000</span><button type="submit" className="button image-generation-submit" disabled={imageGenerationLoading || !imageGenerationPrompt.trim()}>{imageGenerationLoading ? "Creating image…" : generatedImageUrl ? "Generate again" : "Generate image"}</button></div>
          </form>
          {imageGenerationError && <div className="notice notice-error image-generation-error" role="alert">{imageGenerationError}</div>}
          {imageGenerationLoading && <div className="image-generation-loading" role="status" aria-live="polite"><span className="spinner" />Generating your image. This can take a little while.</div>}
          {generatedImageUrl && <div className="image-generation-result"><Image src={generatedImageUrl} width={1024} height={1024} unoptimized alt={`Generated image: ${imageGenerationPrompt}`} /><a className="button image-generation-download" href={generatedImageUrl} download={`personal-ai-generated-image.${generatedImageType === "image/png" ? "png" : generatedImageType === "image/webp" ? "webp" : "jpg"}`}><Icon name="download" size={16} />Download image</a></div>}
        </div>
      </dialog>}
    </div>
  );
}

function MessageBubble({ message, canRegenerate, onRegenerate }: { message: Message; canRegenerate: boolean; onRegenerate: () => void }) {
  const [copyStatus, setCopyStatus] = useState("");
  const [exportStatus, setExportStatus] = useState("");
  const [exporting, setExporting] = useState(false);
  const isAssistant = message.role === "assistant";
  if (isAssistant && !message.content && !message.sources.length) return null;
  async function copyResponse() {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopyStatus("Copied");
      window.setTimeout(() => setCopyStatus(""), 1_500);
    } catch {
      setCopyStatus("Copy unavailable");
      window.setTimeout(() => setCopyStatus(""), 2_500);
    }
  }
  async function exportAsWord() {
    setExporting(true);
    setExportStatus("");
    try {
      const blob = await api.exportAnalysisDocx("Image and document analysis", message.content);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "image-document-analysis.docx";
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
      setExportStatus("Downloaded");
    } catch (reason) {
      setExportStatus(reason instanceof Error ? reason.message : "Could not export this document.");
    } finally {
      setExporting(false);
      window.setTimeout(() => setExportStatus(""), 4_000);
    }
  }
  return (
    <article className={`message-row ${isAssistant ? "assistant-message" : "user-message"}`}>
      {isAssistant && <div className="assistant-avatar"><Icon name="spark" size={17} /></div>}
      <div className="message-content-wrap">
        <div className="message-meta"><strong>{isAssistant ? "Assistant" : "You"}</strong><time dateTime={message.created_at}>{new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(new Date(message.created_at))}</time></div>
        <div className="message-content">{isAssistant ? <div className="markdown-body"><ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            code({ className, children }) {
              const language = className?.match(/language-([\w+-]+)/u)?.[1];
              if (!language) return <code className={className}>{children}</code>;
              const source = String(children).replace(/\n$/u, "");
              return <code className={className}>{highlightCode(source, language)}</code>;
            },
          }}
        >{message.content}</ReactMarkdown></div> : <p>{message.content}</p>}</div>
        {isAssistant && message.content.trim() && <div className="response-actions">
          <button type="button" className="response-action" onClick={copyResponse} aria-label="Copy assistant response" title={copyStatus || "Copy response"}><Icon name={copyStatus === "Copied" ? "check" : "copy"} size={15} />{copyStatus || "Copy"}</button>
          <button type="button" className="response-action" onClick={() => void exportAsWord()} disabled={exporting} aria-label="Download professional Word document" title={exportStatus || "Download formatted Word document"}><Icon name={exportStatus === "Downloaded" ? "check" : "download"} size={15} />{exporting ? "Preparing…" : exportStatus || "Download Word"}</button>
          {canRegenerate && <button type="button" className="response-action" onClick={onRegenerate} aria-label="Regenerate assistant response"><Icon name="refresh" size={15} />Regenerate</button>}
        </div>}
        {isAssistant && message.sources.length > 0 && <details className="source-list"><summary>Sources from your knowledge base <span>{message.sources.length}</span></summary><div className="source-cards">{message.sources.map((source) => <article key={`${source.document_id}-${source.excerpt.slice(0, 20)}`}><strong><Icon name="file" size={15} /> {source.filename}</strong><p>{source.excerpt}</p></article>)}</div></details>}
      </div>
    </article>
  );
}

