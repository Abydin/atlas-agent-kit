// Pure geometry helpers for the whiteboard overlay: normalized (0..1 of the
// content box) coordinates persist across panel resize; pixel coordinates
// are what the SVG actually draws. Nothing here touches React or the DOM.

export interface Box {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export function toNorm(box: Box, p: Point): [number, number] {
  return [box.width ? p.x / box.width : 0, box.height ? p.y / box.height : 0];
}

export function toPixel(box: Box, n: [number, number]): Point {
  return { x: n[0] * box.width, y: n[1] * box.height };
}
