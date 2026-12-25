// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { resolveLineBox } from "./resolveAnchor";

describe("resolveLineBox", () => {
  it("returns null when the line is absent", () => {
    const el = document.createElement("div");
    expect(resolveLineBox(el, 42)).toBeNull();
  });
  it("finds a .line child by 1-based index", () => {
    const el = document.createElement("div");
    el.innerHTML = `<pre><code><span class="line">a</span><span class="line">b</span></code></pre>`;
    // jsdom has no layout, so offsetTop is 0 - assert shape, not pixels
    expect(resolveLineBox(el, 2)).not.toBeNull();
  });
});
