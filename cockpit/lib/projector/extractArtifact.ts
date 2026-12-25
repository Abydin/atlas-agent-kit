// Pure best-effort extractor: turns an agent reply into an auto-present slide
// (or none) plus any ::annotate{} markers on it. Never throws on malformed
// input -- worst case is a null slide. Regexes are bounded/linear (no nested
// quantifiers over the same class) so a long reply can't cause catastrophic
// backtracking. Extracted URLs/refs are DATA: classified and stored here,
// never fetched or executed -- rendering/sandboxing is a later task's job.
import type { Annotation } from "./types";

const PRESENT_RE = /::present\{([^}]{0,500})\}/;
const ANNOTATE_RE = /::annotate\{([^}]{0,500})\}/g;
const CODE_FENCE_RE = /```(\w{0,20})\n([\s\S]{0,20000}?)```/;
const IMG_RE = /https?:\/\/[^\s<>"')]{1,2000}\.(?:png|jpe?g|webp|gif)\b/i;
const VIDEO_RE =
  /https?:\/\/[^\s<>"')]{1,2000}\.(?:mp4|webm)\b|https?:\/\/(?:www\.)?(?:youtube\.com|youtu\.be)\/[^\s<>"')]{1,500}/i;
const PDF_RE = /https?:\/\/[^\s<>"')]{1,2000}\.pdf\b/i;
const URL_RE = /https?:\/\/[^\s<>"')]{1,2000}/i;
const INVITE_RE = /::invite\{([^}]{0,500})\}/g;

export interface InviteMarker {
  agent: string;
  reason: string;
  mode: "speak" | "perform";
}

export type ExtractedSlide = {
  type: string;
  ref: string;
  title: string;
  snapshot: unknown;
};

export type ExtractedAnnotation = Pick<Annotation, "tool" | "anchor" | "text"> &
  Partial<Pick<Annotation, "color">>;

export interface ExtractArtifactResult {
  slide: ExtractedSlide | null;
  annotations: ExtractedAnnotation[];
  cleanedText: string;
}

function parseKV(s: string): Record<string, string> {
  const o: Record<string, string> = {};
  for (const m of s.matchAll(/(\w+)=("[^"]{0,500}"|\S{1,500})/g)) {
    o[m[1]] = m[2].replace(/^"|"$/g, "");
  }
  return o;
}

function forced(type: string, ref: string): ExtractedSlide {
  const snapByType: Record<string, unknown> = {
    link: { url: ref },
    image: { src: ref },
    pdf: { src: ref },
    video: { url: ref },
    task: { id: ref },
  };
  return {
    type,
    ref,
    title: type === "task" ? ref : `${type[0]?.toUpperCase() ?? ""}${type.slice(1)}`,
    snapshot: snapByType[type] ?? ref,
  };
}

export function extractArtifact(text: string): ExtractArtifactResult {
  try {
    return extractArtifactUnsafe(text);
  } catch (err) {
    console.error("[extractArtifact] failed:", err);
    return { slide: null, annotations: [], cleanedText: text };
  }
}

function extractArtifactUnsafe(text: string): ExtractArtifactResult {
  const annotations: ExtractedAnnotation[] = [];

  // 1. Parse + strip every ::annotate{} marker first, regardless of what
  // else is in the message.
  for (const m of text.matchAll(ANNOTATE_RE)) {
    const kv = parseKV(m[1]);
    const tool: Annotation["tool"] = kv.circle
      ? "ellipse"
      : kv.box
        ? "rect"
        : kv.arrow
          ? "arrow"
          : "ellipse";
    const line = Number(kv.line ?? kv.circle ?? kv.box ?? kv.arrow);
    if (Number.isFinite(line)) {
      annotations.push({ tool, anchor: { kind: "line", line }, text: kv.note });
    }
  }
  let cleaned = text.replace(ANNOTATE_RE, "").trim();

  // 2. Explicit ::present{type= ref=} wins over every heuristic below.
  const present = PRESENT_RE.exec(cleaned);
  if (present) {
    const kv = parseKV(present[1]);
    cleaned = cleaned.replace(PRESENT_RE, "").trim();
    if (kv.type && kv.ref) {
      return { slide: forced(kv.type, kv.ref), annotations, cleanedText: cleaned };
    }
  }

  // 3. Fenced code block.
  const fence = CODE_FENCE_RE.exec(cleaned);
  if (fence) {
    const lang = fence[1] || "text";
    return {
      slide: {
        type: "code",
        ref: "inline",
        title: `${lang} snippet`,
        snapshot: { lang, content: fence[2].trim() },
      },
      annotations,
      cleanedText: cleaned,
    };
  }

  // 4. Video URL.
  const vid = VIDEO_RE.exec(cleaned);
  if (vid) {
    return {
      slide: { type: "video", ref: vid[0], title: "Video", snapshot: { url: vid[0] } },
      annotations,
      cleanedText: cleaned,
    };
  }

  // 5. PDF URL.
  const pdf = PDF_RE.exec(cleaned);
  if (pdf) {
    return {
      slide: { type: "pdf", ref: pdf[0], title: "PDF", snapshot: { src: pdf[0] } },
      annotations,
      cleanedText: cleaned,
    };
  }

  // 6. Image URL.
  const img = IMG_RE.exec(cleaned);
  if (img) {
    return {
      slide: { type: "image", ref: img[0], title: "Image", snapshot: { src: img[0] } },
      annotations,
      cleanedText: cleaned,
    };
  }

  // 7. Any other bare URL -> link.
  const url = URL_RE.exec(cleaned);
  if (url) {
    return {
      slide: { type: "link", ref: url[0], title: url[0], snapshot: { url: url[0] } },
      annotations,
      cleanedText: cleaned,
    };
  }

  // 8. Nothing salient found -- leave the screen alone.
  return { slide: null, annotations, cleanedText: cleaned };
}

/**
 * Parse every ::invite{agent= reason= mode=speak|perform} marker out of an agent's reply,
 * validate each against the live roster, and return the invites plus the reply with the
 * markers stripped. An agent summons a real specialist this way (design section 2.1 step 4);
 * the facilitator itself (atlas) can never be summoned, and an unknown agent is dropped
 * silently. mode defaults to "speak"; only the literal "perform" opts into an off-table
 * dispatch. Pure and dependency-light: the valid-agent set is passed in (the route hands it
 * AGENT_NAMES) so this projector util never imports the pantheon.
 */
export function extractInvites(
  text: string,
  validAgents: ReadonlyArray<string>,
): { invites: InviteMarker[]; cleanedText: string } {
  const invites: InviteMarker[] = [];
  try {
    const valid = new Set(validAgents.map((g) => g.toLowerCase()));
    for (const m of text.matchAll(INVITE_RE)) {
      const kv = parseKV(m[1]);
      const agent = (kv.agent ?? "").toLowerCase().trim();
      if (!agent || agent === "atlas" || !valid.has(agent)) continue;
      invites.push({
        agent,
        reason: kv.reason ?? "",
        mode: kv.mode === "perform" ? "perform" : "speak",
      });
    }
  } catch (err) {
    console.error("[extractInvites] failed:", err);
    return { invites: [], cleanedText: text };
  }
  return { invites, cleanedText: text.replace(INVITE_RE, "").trim() };
}
