"use client";

// iOS Safari blocks audio that isn't initiated by a user gesture, and blocks
// fresh Audio() elements created outside one. Fix: ONE persistent element,
// "unlocked" by playing silence inside a real tap, then reused for every clip -
// so the auto-played spoken reply (which fires from a poll, not a tap) is allowed.

let el: HTMLAudioElement | null = null;
let curUrl: string | null = null;

// minimal valid silent WAV
const SILENT =
  "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAESsAACJWAAACABAAZGF0YQAAAAA=";

function get(): HTMLAudioElement | null {
  if (typeof window === "undefined") return null;
  if (!el) {
    el = new Audio();
    el.preload = "auto";
  }
  return el;
}

/** Call INSIDE a user gesture (a tap) to satisfy iOS autoplay for later clips. */
export function unlockAudio() {
  const a = get();
  if (!a) return;
  try {
    a.src = SILENT;
    const p = a.play();
    if (p && typeof p.then === "function") p.catch(() => {});
  } catch {
    /* ignore */
  }
}

/** Play an audio blob on the shared (unlocked) element. Returns it for onended chaining. */
export async function playBlob(blob: Blob): Promise<HTMLAudioElement | null> {
  const a = get();
  if (!a) return null;
  if (curUrl) URL.revokeObjectURL(curUrl);
  curUrl = URL.createObjectURL(blob);
  a.src = curUrl;
  try {
    await a.play();
  } catch {
    /* autoplay still blocked - caller surfaces nothing, but no crash */
  }
  return a;
}

export function stopAudio() {
  const a = get();
  if (a) {
    try {
      a.pause();
    } catch {
      /* ignore */
    }
  }
}
