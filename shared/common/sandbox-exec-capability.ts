// @file: One cached capability probe for nested macOS `sandbox-exec`, shared by tests and live helpers.
// @spec: SHARED
// @consumers: flow-eval tests and live benchmark scripts, execution shell carrier

import { spawnSync } from 'node:child_process';

/** @purpose Mach-o sandbox launcher used by the execution-boundary helpers. */
const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

/** @purpose Result of probing whether a nested `sandbox-exec` can actually be spawned here. */
export type SandboxExecCapability =
  | { available: true }
  | {
      /** @purpose False when the host or the surrounding agent sandbox denies the nested launcher. */
      available: false;
      /** @purpose Human-readable, actionable reason suitable for a visible test skip. */
      reason: string;
    };

let cachedCapability: SandboxExecCapability | undefined;

/**
 * @purpose Probe (once, cached) whether this process can spawn nested macOS `sandbox-exec`.
 * @invariant A denied `sandbox_apply` syscall is an environment fact, never a test assertion failure;
 *   the probe never throws and the same object is returned for the whole process lifetime.
 * @returns Availability plus the exact denial reason when unavailable.
 */
export function sandboxExecCapability(): SandboxExecCapability {
  if (cachedCapability) return cachedCapability;
  if (process.platform !== 'darwin') {
    cachedCapability = {
      available: false,
      reason: `sandbox-exec is macOS-only; current platform is ${process.platform}`,
    };
    return cachedCapability;
  }
  const probe = spawnSync(SANDBOX_EXEC, ['-p', '(version 1)(allow default)', '/usr/bin/true'], {
    encoding: 'utf8',
  });
  if (probe.status === 0) {
    cachedCapability = { available: true };
    return cachedCapability;
  }
  const detail =
    probe.error?.message ??
    probe.stderr?.trim() ??
    `sandbox-exec exited with status ${probe.status}`;
  cachedCapability = {
    available: false,
    reason:
      `nested sandbox-exec is unavailable in this environment: ${detail}. ` +
      'This is a host/agent-sandbox limitation, not a test failure; run the check from a normal ' +
      'terminal (without an outer sandbox) to exercise the real boundary.',
  };
  return cachedCapability;
}

/**
 * @purpose Visible `node:test` skip options for a test that genuinely needs nested `sandbox-exec`.
 * @invariant A working sandbox never skips: `skip` is `false` exactly when the probe succeeds.
 * @returns Node test options carrying the actionable reason when the sandbox cannot be spawned.
 */
export function sandboxExecTestOptions(): { skip: string | false } {
  const capability = sandboxExecCapability();
  return { skip: capability.available ? false : capability.reason };
}

/**
 * @purpose Fail-fast guard for a live helper that must execute inside a real nested sandbox.
 * @invariant Never degrades the security boundary: an unavailable sandbox aborts instead of running
 *   the command unsandboxed.
 */
export function requireSandboxExec(): void {
  const capability = sandboxExecCapability();
  if (capability.available) return;
  // Reuse the exact test-facing projection so a live helper and a visible test skip report the
  // same actionable reason instead of two drifting vocabularies.
  const sandbox = sandboxExecTestOptions();
  throw new Error(`A real nested sandbox is required but ${String(sandbox.skip)}`);
}
