import { api } from "@/lib/api";
import type { AudioSource } from "@/lib/call-sessions";
import { recordingToWav } from "@/lib/voice-audio";

export type CallCapture = {
  stream: MediaStream;
  hasAudio: boolean;
  flush: () => Promise<void>;
  finish: () => Promise<void>;
};

function release(stream: MediaStream) {
  for (const track of stream.getTracks()) track.stop();
}

function checkPermissionResult(stream: MediaStream, signal: AbortSignal) {
  if (signal.aborted) {
    release(stream);
    signal.throwIfAborted();
  }
}

export function captureError(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError") return "Access was declined. Allow the microphone or choose a tab in the share dialog to try again.";
    if (error.name === "NotFoundError") return "No capture device was found. Connect a microphone or type your question.";
    if (error.name === "NotReadableError") return "The device could not be opened. Check whether another app is using it.";
  }
  return error instanceof Error ? error.message : "The call assistant could not complete that action.";
}

async function shareDisplay(audio: boolean, signal: AbortSignal) {
  if (!navigator.mediaDevices?.getDisplayMedia) throw new Error("Screen sharing is unavailable in this browser. Attach a screenshot file instead.");
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio });
  checkPermissionResult(stream, signal);
  return stream;
}

export async function openCallCapture(source: AudioSource, signal: AbortSignal, onText: (text: string) => Promise<void>,
  onProblem: (message: string) => void, onStopped: () => void): Promise<CallCapture> {
  signal.throwIfAborted();
  if (source === "microphone" && !navigator.mediaDevices?.getUserMedia) throw new Error("Microphone capture needs a supported browser on HTTPS or localhost.");
  const stream = source === "tab" ? await shareDisplay(true, signal) :
    await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  checkPermissionResult(stream, signal);
  const tracks = stream.getAudioTracks();
  let stopping = false;
  let outstanding = 0;
  let pending = Promise.resolve();
  let segment: { recorder: MediaRecorder; done: Promise<void> } | undefined;
  let timer: number | undefined;

  function flush() {
    const current = segment;
    if (current?.recorder.state === "recording") current.recorder.stop();
    return current?.done ?? pending;
  }

  function finish() {
    stopping = true;
    clearTimeout(timer);
    const done = flush();
    release(stream);
    signal.removeEventListener("abort", abort);
    return done;
  }

  function abort() { void finish(); }

  function fail(message: string) {
    if (signal.aborted || stopping) return;
    onProblem(message);
    void finish().then(onStopped);
  }

  async function transcribe(clip: Blob) {
    if (!clip.size || signal.aborted) return;
    const wav = await recordingToWav(clip);
    const samples = new Int16Array(await wav.arrayBuffer(), 44);
    if (!samples.some((sample) => Math.abs(sample) > 80)) return;
    signal.throwIfAborted();
    const { text } = await api.transcribeAudio(wav, signal);
    if (text.trim() && !signal.aborted) await onText(text.trim());
  }

  function record() {
    if (stopping || signal.aborted || tracks.length === 0) return;
    const recorder = new MediaRecorder(new MediaStream(tracks));
    const chunks: BlobPart[] = [];
    const began = performance.now();
    let complete = () => {};
    const done = new Promise<void>((resolve) => { complete = resolve; });
    segment = { recorder, done };
    recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
    recorder.onerror = () => fail("Audio capture stopped. Reconnect the audio source to try again.");
    recorder.onstop = () => {
      clearTimeout(timer);
      segment = undefined;
      if (chunks.length && performance.now() - began >= 300 && !signal.aborted) {
        outstanding++;
        const clip = new Blob(chunks, { type: recorder.mimeType });
        pending = pending.then(() => transcribe(clip)).catch((reason: unknown) => {
          if (!signal.aborted) {
            onProblem(captureError(reason));
            if (!stopping) void finish().then(onStopped);
          }
        }).finally(() => { outstanding--; });
      }
      void pending.then(complete);
      if (outstanding >= 4 && !stopping) fail("Transcription is catching up. Reconnect the audio source after the remaining segments arrive.");
      try { record(); } catch (reason) { fail(captureError(reason)); }
    };
    recorder.start();
    timer = window.setTimeout(() => { void flush(); }, 10_000);
  }

  try {
    if (tracks.length && typeof MediaRecorder === "undefined") throw new Error("This browser cannot record audio. Type your question or use a browser with audio recording.");
    signal.addEventListener("abort", abort, { once: true });
    for (const track of stream.getTracks()) {
      track.addEventListener("ended", () => { if (!stopping) void finish().then(onStopped); }, { once: true });
    }
    record();
    return { stream, hasAudio: tracks.length > 0, flush, finish };
  } catch (reason) {
    release(stream);
    signal.removeEventListener("abort", abort);
    throw reason;
  }
}

function encodeFrame(source: CanvasImageSource, width: number, height: number): string {
  if (!width || !height) throw new Error("The selected source has no visible image.");
  const ratio = Math.min(1, 1440 / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * ratio));
  canvas.height = Math.max(1, Math.round(height * ratio));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("The browser could not prepare this screenshot.");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.9, 0.72, 0.5]) {
    const base64 = canvas.toDataURL("image/jpeg", quality).split(",")[1];
    if (base64 && base64.length <= 790_000) return base64;
  }
  throw new Error("Try a smaller screenshot or crop it to the question.");
}

export async function uploadedFrame(file: File) {
  if (file.size > 12 * 1024 * 1024 || !["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error("Choose a PNG, JPEG, or WebP screenshot up to 12 MB.");
  }
  const bitmap = await createImageBitmap(file);
  try { return encodeFrame(bitmap, bitmap.width, bitmap.height); } finally { bitmap.close(); }
}

export async function captureFrame(shared: MediaStream | undefined, signal: AbortSignal) {
  const stream = shared ?? await shareDisplay(false, signal);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  let timer: number | undefined;
  let cancel = () => {};
  try {
    signal.throwIfAborted();
    video.srcObject = stream;
    const timeout = new Promise<never>((_, reject) => {
      cancel = () => reject(new Error("Screen capture was cancelled."));
      signal.addEventListener("abort", cancel, { once: true });
      timer = window.setTimeout(() => reject(new Error("The shared surface has not produced a frame. Try attaching a screenshot.")), 5_000);
    });
    await Promise.race([video.play(), timeout]);
    return encodeFrame(video, video.videoWidth, video.videoHeight);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    video.pause();
    video.srcObject = null;
    if (!shared) release(stream);
  }
}
