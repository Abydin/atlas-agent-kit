export type SlideType = string; // open set; validated against SLIDE_TYPES, not a literal union

export const SLIDE_TYPES: string[] = [
  "task", "markdown", "plan", "text", "code", "image", "video", "audio", "link", "pdf",
  "report", "agent", // legacy stubs, still accepted
];

export function isValidSlideType(t: string): boolean {
  return SLIDE_TYPES.includes(t);
}

export interface Annotation {
  id: string;
  tool: "pen" | "arrow" | "rect" | "ellipse" | "highlight" | "text";
  author: string;
  color: string;
  points?: [number, number][];
  from?: [number, number];
  to?: [number, number];
  rect?: { x: number; y: number; w: number; h: number };
  text?: string;
  at?: [number, number];
  anchor?: { kind: "line"; line: number } | { kind: "region"; box: [number, number, number, number] };
  ts: number;
  ephemeral?: boolean;
}

export interface Slide {
  id: string;
  type: SlideType;
  ref: string;
  title: string;
  snapshot: unknown;
  annotations?: Annotation[];
  projectedBy: string;
  ts: number;
}
