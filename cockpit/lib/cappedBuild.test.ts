import { expect, test } from "vitest";
import {
  isCappedBuildRole,
  cappedBuildEnabled,
  shouldUseCappedBuild,
  isProtectedBranch,
  CAPPED_BRANCH_PREFIX,
} from "./cappedBuild";
import type { AgentPermissionsSchema } from "./bridge";

// The git-mutating helpers (prepareCappedBranch, runEvidenceGate, cappedGitEnv) touch
// the real repo/keychain and are verified by OPERATING them (empirical fence tests),
// not mocked here. These pure predicates are the selection logic and are safe to assert.

const SCHEMA = {
  _version: 2,
  default: { allow: [], deny: [] },
  agents: {},
  cappedReadOnly: { default: { allow: [], deny: [] }, agents: {} },
  cappedBuild: {
    default: { allow: [], deny: [] },
    agents: { _note: "role set", hephaestus: { deny: [] }, asclepius: { deny: [] }, aphrodite: { deny: [] } },
  },
} as unknown as AgentPermissionsSchema;

test("isCappedBuildRole: role members are recognized, _note is not a member", () => {
  expect(isCappedBuildRole(SCHEMA, "hephaestus")).toBe(true);
  expect(isCappedBuildRole(SCHEMA, "asclepius")).toBe(true);
  expect(isCappedBuildRole(SCHEMA, "aphrodite")).toBe(true);
  expect(isCappedBuildRole(SCHEMA, "_note")).toBe(false);
});

test("isCappedBuildRole: non-members (athena/hermes/unknown) are excluded", () => {
  expect(isCappedBuildRole(SCHEMA, "athena")).toBe(false);
  expect(isCappedBuildRole(SCHEMA, "hermes")).toBe(false);
  expect(isCappedBuildRole(SCHEMA, "prometheus")).toBe(false);
});

test("isCappedBuildRole: case-insensitive", () => {
  expect(isCappedBuildRole(SCHEMA, "HEPHAESTUS")).toBe(true);
});

test("cappedBuildEnabled: fail-closed - only an explicit true enables it", () => {
  expect(cappedBuildEnabled({ capped_build_enabled: true })).toBe(true);
  expect(cappedBuildEnabled({ capped_build_enabled: false })).toBe(false);
  expect(cappedBuildEnabled({})).toBe(false); // absent => OFF
  expect(cappedBuildEnabled({ capped_build_enabled: "yes" as unknown as boolean })).toBe(false);
});

test("shouldUseCappedBuild: needs capped provider AND role AND kill-switch, all three", () => {
  const on = { capped_build_enabled: true };
  const off = { capped_build_enabled: false };
  // all three present
  expect(shouldUseCappedBuild(SCHEMA, "hephaestus", "openrouter", on)).toBe(true);
  // kill-switch off => never
  expect(shouldUseCappedBuild(SCHEMA, "hephaestus", "openrouter", off)).toBe(false);
  // not a role => never (athena stays read-only even capped)
  expect(shouldUseCappedBuild(SCHEMA, "athena", "openrouter", on)).toBe(false);
  // provider claude (uncapped) => never
  expect(shouldUseCappedBuild(SCHEMA, "hephaestus", "claude", on)).toBe(false);
});

test("isProtectedBranch: main/master/release/* protected, capped/* not", () => {
  expect(isProtectedBranch("main")).toBe(true);
  expect(isProtectedBranch("master")).toBe(true);
  expect(isProtectedBranch("release/1.0")).toBe(true);
  expect(isProtectedBranch(`${CAPPED_BRANCH_PREFIX}t-123`)).toBe(false);
  expect(isProtectedBranch("feature/x")).toBe(false);
});
