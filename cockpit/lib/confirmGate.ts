/**
 * Confirm-gate predicate (t-130): both the CREATE inline confirm and the
 * DELETE inline confirm require the human to type the agent's exact name
 * (case/whitespace-insensitive) before the button unlocks. One predicate,
 * shared, so the two gates can't drift.
 *
 * Deliberately dependency-free (no node:fs, no other lib import) - it is
 * imported directly by client components (AgentBuilderView), so it must be
 * safe to bundle into the browser.
 */
export function matchesConfirmation(input: string, expected: string): boolean {
  return input.trim().toLowerCase() === expected.trim().toLowerCase();
}
