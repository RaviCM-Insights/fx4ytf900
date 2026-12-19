import { api } from "@/lib/api";

export const SPEECH_INPUT_LIMIT_MS = 30_000;
const SPEECH_TEXT_CHUNK_LIMIT = 1_800;

function splitSpeechText(markdown: string): string[] {
  const plainText = markdown
    .replace(/```[\s\S]*?```/gu, " code block omitted. ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replace(/https?:\/\/\S+/gu, " link omitted. ")
    .replace(/[>*_`#~]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  const tokens = plainText.match(/\S+\s*/gu) ?? [];
  const chunks: string[] = [];
  let current = "";
  for (const token of tokens) {
    if (current.length + token.length <= SPEECH_TEXT_CHUNK_LIMIT) {
      current += token;
      continue;
    }
    if (current.trim()) chunks.push(current.trim());
    current = "";
    const remaining = Array.from(token);
    while (remaining.join("").length > SPEECH_TEXT_CHUNK_LIMIT) {
      let part = "";
      while (remaining.length && (part + remaining[0]).length <= SPEECH_TEXT_CHUNK_LIMIT) part += remaining.shift();
      if (part) chunks.push(part.trim());
    }
    current = remaining.join("");
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

export async function recordingToWav(recording: Blob): Promise<File> {
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(await recording.arrayBuffer());
    if (decoded.duration <= 0 || decoded.duration > SPEECH_INPUT_LIMIT_MS / 1000 + 1) {
      throw new Error("Recordings must be 30 seconds or shorter.");
    }
    const sampleRate = 16_000;
    const frameCount = Math.ceil(decoded.duration * sampleRate);
    const pcm = new Int16Array(frameCount);
    const channels = Array.from({ length: decoded.numberOfChannels }, (_, index) => decoded.getChannelData(index));
    for (let outputIndex = 0; outputIndex < frameCount; outputIndex += 1) {
      const sourcePosition = outputIndex * decoded.sampleRate / sampleRate;
      const sourceIndex = Math.floor(sourcePosition);
      const fraction = sourcePosition - sourceIndex;
      let sample = 0;
      for (const channel of channels) {
        const first = channel[Math.min(sourceIndex, channel.length - 1)] ?? 0;
        const second = channel[Math.min(sourceIndex + 1, channel.length - 1)] ?? first;
        sample += first + (second - first) * fraction;
      }
      sample /= Math.max(1, channels.length);
      const bounded = Math.max(-1, Math.min(1, sample));
      pcm[outputIndex] = bounded < 0 ? bounded * 0x8000 : bounded * 0x7fff;
    }
    const wav = new ArrayBuffer(44 + pcm.byteLength);
    const view = new DataView(wav);
    const writeText = (offset: number, value: string) => {
      for (let index = 0; index < value.length; index += 1) view.setUint8(offset + index, value.charCodeAt(index));
    };
    writeText(0, "RIFF");
    view.setUint32(4, 36 + pcm.byteLength, true);
    writeText(8, "WAVE");
    writeText(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeText(36, "data");
    view.setUint32(40, pcm.byteLength, true);
    new Int16Array(wav, 44).set(pcm);
    return new File([wav], "voice-recording.wav", { type: "audio/wav" });
  } finally {
    await context.close();
  }
}

export function downloadRecording(recording: File) {
  const url = URL.createObjectURL(recording);
  const link = document.createElement("a");
  link.href = url;
  link.download = "voice-recording.wav";
  link.style.display = "none";
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
export async function playVoiceText(text: string, language: string, voice: string, rate: number, signal: AbortSignal) {
  for (const chunk of splitSpeechText(text)) {
    signal.throwIfAborted();
    const wav = await api.synthesizeSpeech(chunk, language, voice, signal);
    signal.throwIfAborted();
    const url = URL.createObjectURL(wav);
    const player = new Audio(url);
    player.playbackRate = rate;
    try {
      await new Promise<void>((resolve, reject) => {
        const cancel = () => reject(signal.reason);
        const release = () => {
          signal.removeEventListener("abort", cancel);
          player.onended = null;
          player.onerror = null;
        };
        signal.addEventListener("abort", cancel, { once: true });
        player.onended = () => { release(); resolve(); };
        player.onerror = () => { release(); reject(new Error("The browser could not play the audio.")); };
        player.play().catch((reason: unknown) => { release(); reject(reason); });
      });
    } finally {
      player.onended = null;
      player.onerror = null;
      player.pause();
      URL.revokeObjectURL(url);
    }
  }
}
