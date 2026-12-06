// @file: Rust stack preset — adapts the literal rust plugin to the SDD phase ladder and receipts.
// @spec: SHARED
// @consumers: presets/node, phase-receipt, readiness

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { detectRustProject, type RustProject } from '../../../plugins/rust/rust-detect.logic.ts';
import { rustCommands } from '../../../plugins/rust/rust-plan.logic.ts';
import { rustPlugin } from '../../../plugins/rust/rust-plugin.ts';
import type { RustScope } from '../../../plugins/rust/rust-scope.logic.ts';
import { applyStackConfig, pluginConfigOf } from '../stack-config.ts';
import type { Gate, StackConfig } from '../verify.types.ts';
import type { StackPreset } from './node.ts';

const PHASE_GATES = ['fix', 'type-check', 'test'] as const;

/** Phase-ladder gate name → literal rust plugin gate id. */
const PHASE_GATE_IDS: Readonly<Record<string, string>> = { 'type-check': 'check' };

/** Root-level inputs of every cargo verdict, in fingerprint order. */
const ENVIRONMENT_FILES = [
  'Cargo.toml',
  'Cargo.lock',
  'rust-toolchain.toml',
  'rust-toolchain',
  '.cargo/config.toml',
  'clippy.toml',
  '.clippy.toml',
  'rustfmt.toml',
  '.rustfmt.toml',
  'deny.toml',
  '.config/nextest.toml',
] as const;

function quoteToken(token: string): string {
  if (/^[A-Za-z0-9_.\-/:=]+$/.test(token)) return token;
  return `'${token.replace(/'/g, `'\\''`)}'`;
}

function renderArgv(argv: readonly string[]): string {
  return argv.map(quoteToken).join(' ');
}

/**
 * @purpose Produce the literal configured rust plugin plan for a whole repo or exact phase files.
 * @param root Absolute repository root.
 * @param config Merged stack config.
 * @param [targets] Exact phase Target Files; empty means the whole workspace.
 * @returns Plugin-owned gates after the standard stack-config transform (skip/override/extra).
 */
export function rustPluginGates(
  root: string,
  config: StackConfig | null,
  targets: readonly string[] = []
): readonly Gate[] {
  const detection = rustPlugin.detect(root);
  if (!detection) return [];
  const scope = rustPlugin.verify.resolveScope(detection, {
    mode: targets.length > 0 ? 'files' : 'all',
    targets,
  });
  const pluginConfig = pluginConfigOf(config, 'rust');
  const planned = rustPlugin.verify.planGates(detection, scope, { pluginConfig });
  return applyStackConfig(planned, pluginConfig, 'rust', root, new Map(), undefined, targets);
}

function phaseCommand(
  root: string,
  config: StackConfig | null,
  name: string,
  targets: readonly string[]
): string | null {
  const gates = rustPluginGates(root, config, targets);
  if (name === 'fix') {
    // Rust repairs lint-first: a clippy autofix may leave code that rustfmt still has to settle,
    // so the order is the opposite of Node's `format:fix` → `lint:fix`. Each half is skipped
    // independently, so `skipGates: [clippy]` keeps the formatter repair and `skipGates: [fmt]`
    // keeps the clippy repair instead of silently disabling both.
    const detection = rustPlugin.detect(root);
    if (!detection) return null;
    const project = detection.details as RustProject;
    // A half runs only when its gate is enabled AND its tool is on PATH: a config skip must not
    // disable the other half, but a missing toolchain must not advertise a repair that cannot work.
    const clippyEnabled =
      gates.find((gate) => gate.id === 'clippy')?.skipped === null &&
      project.tools['cargo-clippy'].bin !== null;
    const fmt = gates.find((gate) => gate.id === 'fmt');
    const fmtFix =
      fmt !== undefined && fmt.skipped === null && project.tools.rustfmt.bin !== null
        ? fmt.fixer?.argv
        : undefined;
    if (!clippyEnabled && fmtFix === undefined) return null;
    const scope = rustPlugin.verify.resolveScope(detection, {
      mode: targets.length > 0 ? 'files' : 'all',
      targets,
    }) as RustScope;
    const commands = rustCommands(project, scope);
    if (commands === null) return null;
    return [
      ...(clippyEnabled ? [renderArgv(commands.clippyFix)] : []),
      ...(fmtFix === undefined ? [] : [renderArgv(fmtFix)]),
    ].join(' && ');
  }
  const gate = gates.find((candidate) => candidate.id === (PHASE_GATE_IDS[name] ?? name));
  return gate && gate.skipped === null ? renderArgv(gate.argv) : null;
}

/**
 * @purpose Resolve the Rust preset against the actual repository root.
 * @param root Absolute repository root used by detection, scopes, and commands.
 * @param [config] Merged stack configuration; absent means the literal plugin defaults.
 * @returns Rust's phase ladder, full-profile gates, and receipt fingerprint source.
 */
export function resolveRustPreset(root: string, config: StackConfig | null = null): StackPreset {
  return {
    stack: 'rust',
    gateNames: (profile) =>
      profile === 'setup' ? [] : profile === 'full' ? rustPlugin.gateIds : PHASE_GATES,
    requiredGateNames: (profile) =>
      profile === 'setup'
        ? []
        : profile === 'full'
          ? ['fmt', 'check', 'clippy', 'test']
          : PHASE_GATES,
    commandForGate: (name, _scripts, targets) => phaseCommand(root, config, name, targets),
    fullGates: () => rustPluginGates(root, config),
    environmentStateSource: 'shared/verify/presets/rust.ts#rustVerificationEnvironmentState',
  };
}

/**
 * @purpose Fingerprint the Cargo manifests, lock, toolchain pin and tool configs for phase receipts.
 * @invariant Fail-closed: a missing root `Cargo.toml` is an issue, never an empty-state hash. Member
 *   manifests are part of the state, so a dependency edit in any crate invalidates the receipt.
 * @param root Repository root.
 * @returns Stable sha256 state, or a fail-closed read diagnostic.
 */
export function rustVerificationEnvironmentState(
  root: string
): { ok: true; state: string } | { ok: false; issue: string } {
  try {
    const project = detectRustProject(root);
    if (project === null) {
      return { ok: false, issue: "cannot fingerprint Rust verification: 'Cargo.toml' is missing" };
    }
    const names = new Set<string>(ENVIRONMENT_FILES);
    for (const member of project.members) {
      if (member.dir !== '.') names.add(`${member.dir}/Cargo.toml`);
    }
    const parts: string[] = [];
    for (const name of names) {
      const file = resolve(root, name);
      if (existsSync(file)) parts.push(name, readFileSync(file, 'utf-8'));
    }
    return {
      ok: true,
      state: `sha256:${createHash('sha256').update(parts.join('\0')).digest('hex')}`,
    };
  } catch (cause) {
    return {
      ok: false,
      issue: `cannot fingerprint Rust verification environment: ${cause instanceof Error ? cause.message : String(cause)}`,
    };
  }
}
