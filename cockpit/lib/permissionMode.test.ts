import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ATLAS_PERMISSION_MODES,
  normalizeAtlasPermissionMode,
  readAtlasPermissionMode,
  isRelaxedPermissionMode,
} from "./permissionMode";
import { ATLAS_HOME } from "./paths";

// t-267 SECURITY INVARIANT: the resolved mode is NEVER bypassPermissions unless
// runtime.json explicitly says so. Every failure path (missing file, corrupt JSON,
// missing key, junk value) must resolve to the safe "default".

const tmpFiles: string[] = [];
function tmpJson(content: string): string {
  const p = path.join(os.tmpdir(), `perm-mode-test-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(p, content);
  tmpFiles.push(p);
  return p;
}
afterEach(() => {
  for (const p of tmpFiles.splice(0)) {
    try { fs.unlinkSync(p); } catch { /* gone */ }
  }
});

describe("ATLAS_PERMISSION_MODES", () => {
  it("offers exactly the six confirmed launch modes, safe default first", () => {
    expect([...ATLAS_PERMISSION_MODES]).toEqual([
      "default", "acceptEdits", "plan", "bypassPermissions", "auto", "manual",
    ]);
  });
});

describe("normalizeAtlasPermissionMode", () => {
  it("passes through every known mode unchanged", () => {
    for (const m of ATLAS_PERMISSION_MODES) {
      expect(normalizeAtlasPermissionMode(m)).toBe(m);
    }
  });

  it("resolves unknown / junk values to the safe default, never bypass", () => {
    for (const junk of ["bypass", "BYPASSPERMISSIONS", "yolo", "", null, undefined, 42, {}, true]) {
      expect(normalizeAtlasPermissionMode(junk)).toBe("default");
    }
  });
});

describe("readAtlasPermissionMode", () => {
  it("returns the mode stored under atlas_permission_mode", () => {
    const p = tmpJson(JSON.stringify({ atlas_permission_mode: "plan" }));
    expect(readAtlasPermissionMode(p)).toBe("plan");
  });

  it("returns 'default' when the key is absent (fresh runtime.json)", () => {
    const p = tmpJson(JSON.stringify({ free_model_primary: "openrouter" }));
    expect(readAtlasPermissionMode(p)).toBe("default");
  });

  it("returns 'default' when the file is missing", () => {
    expect(readAtlasPermissionMode("/nonexistent/nowhere/runtime.json")).toBe("default");
  });

  it("returns 'default' when the file is corrupt JSON", () => {
    const p = tmpJson("{not json!!");
    expect(readAtlasPermissionMode(p)).toBe("default");
  });

  it("returns 'default' when the stored value is not a known mode", () => {
    const p = tmpJson(JSON.stringify({ atlas_permission_mode: "root-me" }));
    expect(readAtlasPermissionMode(p)).toBe("default");
  });
});

// t-278: ATLAS_PERMISSION_MODES here and agent/atlas_session.sh's case allowlist
// (the ttyd web-terminal cold-spawn path) are kept in sync by COMMENT ONLY on
// both sides - nothing enforced it. Parse the shell allowlist arm out of the
// actual script and assert set equality, so either side drifting fails CI
// instead of silently diverging (see permissionMode.ts's top-of-file comment).
describe("agent/atlas_session.sh lockstep", () => {
  it("shell case allowlist matches ATLAS_PERMISSION_MODES exactly", () => {
    const scriptPath = path.join(ATLAS_HOME, "agent", "atlas_session.sh");
    const script = fs.readFileSync(scriptPath, "utf8");
    // Matches the `case "$MODE" in\n  a|b|c) ;;` allowlist arm - the FIRST arm
    // after `case "$MODE" in`, up to its closing `)`.
    const m = script.match(/case\s+"\$MODE"\s+in\s*\n\s*([\w|]+)\)/);
    expect(m).not.toBeNull();
    const shellModes = m![1].split("|").filter(Boolean);
    expect(new Set(shellModes)).toEqual(new Set(ATLAS_PERMISSION_MODES));
  });
});

describe("isRelaxedPermissionMode", () => {
  it("flags bypassPermissions and auto as relaxed (UI warning tint)", () => {
    expect(isRelaxedPermissionMode("bypassPermissions")).toBe(true);
    expect(isRelaxedPermissionMode("auto")).toBe(true);
  });

  it("treats the gated modes as not relaxed", () => {
    expect(isRelaxedPermissionMode("default")).toBe(false);
    expect(isRelaxedPermissionMode("acceptEdits")).toBe(false);
    expect(isRelaxedPermissionMode("plan")).toBe(false);
    expect(isRelaxedPermissionMode("manual")).toBe(false);
  });
});
