// @file: One cached capability probe for nested macOS `sandbox-exec`, shared by tests and live helpers.
// @spec: SHARED
// @consumers: flow-eval tests and live benchmark scripts, execution shell carrier

import { spawnSync } from 'node:child_process';

/** @purpose Mach-o sandbox launcher used by the execution-boundary helpers. */
const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

/** @purpose Structured outcome of one nested `sandbox-exec` probe. */
type SandboxExecProbeResult = {
  /** @purpose Child exit status, or null when the launcher could not run at all. */
  status?: number | null;
  /** @purpose Captured stderr; the only place a denied `sandbox_apply` is reported. */
  stderr?: string | null;
  /** @purpose Spawn-level error (`ENOENT`, `EACCES`, …), distinct from a refusing child. */
  error?: { message?: string } | null;
};

/** @purpose Result of probing whether a nested `sandbox-exec` can actually be spawned here. */
export type SandboxExecCapability =
  | { available: true }
  | {
      /** @purpose False when the nested launcher cannot be used. */
      available: false;
      /**
       * @purpose Why it is unavailable: `platform` (not macOS) and `eperm` (the host/agent sandbox
       *   denies `sandbox_apply`) are legitimate visible skips; `failure` (spawn error, unexpected
       *   non-zero exit) is a real environment defect and must FAIL, never skip.
       */
      cause: 'platform' | 'eperm' | 'failure';
      /** @purpose Human-readable, actionable reason suitable for a visible test skip or failure. */
      reason: string;
    };

let cachedCapability: SandboxExecCapability | undefined;

/** @purpose Recognise the exact syscall denial that means "outer sandbox forbids a nested one". */
function isSandboxApplyDenial(stderr: string): boolean {
  return /sandbox_apply/i.test(stderr) || /Operation not permitted/i.test(stderr);
}

/**
 * @purpose Classify one probe outcome without caching or spawning.
 * @invariant Only a `sandbox_apply`/EPERM denial is a skippable environment limitation; any other
 *   non-zero exit or spawn error is a `failure` that tests must surface and helpers must abort on.
 * @param probe Raw spawn outcome.
 * @returns Available, an excusable `eperm`, or a hard `failure`.
 */
function classifySandboxProbe(probe: SandboxExecProbeResult): SandboxExecCapability {
  if (probe.error)
    return {
      available: false,
      cause: 'failure',
      reason: `nested sandbox-exec probe could not start (${probe.error.message ?? 'unknown spawn error'}); this is an environment defect, not a test skip`,
    };
  if (probe.status === 0) return { available: true };
  const stderr = (probe.stderr ?? '').trim();
  if (isSandboxApplyDenial(stderr))
    return {
      available: false,
      cause: 'eperm',
      reason:
        `nested sandbox-exec is unavailable in this environment: ${stderr || `sandbox-exec exited with status ${String(probe.status)}`}. ` +
        'This is a host/agent-sandbox limitation, not a test failure; run the check from a normal ' +
        'terminal (without an outer sandbox) to exercise the real boundary.',
    };
  return {
    available: false,
    cause: 'failure',
    reason: `nested sandbox-exec failed unexpectedly (exit ${String(probe.status)}): ${stderr || 'no stderr'}; this is an environment defect, not a test skip`,
  };
}

/**
 * @purpose Probe (once, cached) whether this process can spawn nested macOS `sandbox-exec`.
 * @invariant A denied `sandbox_apply` is an excusable skip; any other probe failure is reported as a
 *   hard failure. The production path never throws and returns the same cached object per process.
 * @param [probe] Test-only injected spawn outcome; production callers pass nothing.
 * @returns Availability plus the exact cause/reason when unavailable.
 */
export function sandboxExecCapability(probe?: SandboxExecProbeResult): SandboxExecCapability {
  if (probe) return classifySandboxProbe(probe);
  if (cachedCapability) return cachedCapability;
  if (process.platform !== 'darwin') {
    cachedCapability = {
      available: false,
      cause: 'platform',
      reason: `sandbox-exec is macOS-only; current platform is ${process.platform}`,
    };
    return cachedCapability;
  }
  const result = spawnSync(SANDBOX_EXEC, ['-p', '(version 1)(allow default)', '/usr/bin/true'], {
    encoding: 'utf8',
  });
  cachedCapability = classifySandboxProbe({
    status: result.status,
    stderr: result.stderr,
    error: result.error,
  });
  return cachedCapability;
}

/**
 * @purpose Visible `node:test` skip options for a test that genuinely needs nested `sandbox-exec`.
 * @invariant `platform`/`eperm` skips carry the actionable reason; a `failure` returns `skip: false`
 *   so the test actually runs and fails loudly instead of disappearing as a skip.
 * @param [probe] Test-only injected spawn outcome; production callers omit it.
 * @returns Node test options carrying the skip reason only for excusable environment limitations.
 */
export function sandboxExecTestOptions(probe?: SandboxExecProbeResult): { skip: string | false } {
  const capability = sandboxExecCapability(probe);
  if (capability.available || capability.cause === 'failure') return { skip: false };
  return { skip: capability.reason };
}

/**
 * @purpose Fail-fast guard for a live helper that must execute inside a real nested sandbox.
 * @invariant Never degrades the security boundary: any unavailable sandbox aborts instead of running
 *   the command unsandboxed.
 * @param [probe] Test-only injected spawn outcome; production callers omit it.
 */
export function requireSandboxExec(probe?: SandboxExecProbeResult): void {
  const capability = sandboxExecCapability(probe);
  if (capability.available) return;
  // Reuse the test-facing projection so a live helper and a visible test skip report the same reason
  // for the same excusable limitation; a hard failure always aborts with its own reason here.
  const sandbox = sandboxExecTestOptions(probe);
  throw new Error(
    `A real nested sandbox is required but ${String(sandbox.skip === false ? capability.reason : sandbox.skip)}`
  );
}
