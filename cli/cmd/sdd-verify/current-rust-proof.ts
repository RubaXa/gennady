// @file: Local identity of an already verified, unchanged Rust recheck. Never creates PASS.
// @spec: CLI-SDD-VERIFY
// @consumers: sdd-verify.facade.ts
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import type { VerifyRunReport } from '../../../shared/verify/model/verify-report.type.ts';
import {
  validateCurrentSddPhaseAttempt,
  latestRecheckId,
} from '../../../shared/sdd/verify/sdd-attempt-journal.ts';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

const shaFile = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
/** @purpose Resolve external inputs of a local Rust toolchain. | @param root Working tree. | @returns Digest or null on uncertainty. */
export function rustRuntimeDigest(root: string): string | null {
  try {
    const home = os.homedir();
    const cargo = process.env.CARGO_HOME || path.join(home, '.cargo');
    const rustup = process.env.RUSTUP_HOME || path.join(home, '.rustup');
    const toolchain = execFileSync(path.join(home, '.cargo/bin/rustup'), ['which', 'rustc'], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, RUSTUP_AUTO_INSTALL: '0' },
    }).trim();
    const bin = path.dirname(toolchain);
    const files = [
      process.execPath,
      path.join(home, '.cargo/bin/rustup'),
      ...['rustc', 'cargo', 'rustfmt', 'cargo-clippy', 'clippy-driver'].map((f) =>
        path.join(bin, f)
      ),
    ];
    const optional = [
      path.join(home, '.cargo/bin/cargo-nextest'),
      path.join(rustup, 'settings.toml'),
      path.join(cargo, 'config'),
      path.join(cargo, 'config.toml'),
    ];
    for (let p = root; ; p = path.dirname(p)) {
      optional.push(path.join(p, '.cargo/config'), path.join(p, '.cargo/config.toml'));
      if (p === path.dirname(p)) break;
    }
    const fingerprint = () => {
      const hash = createHash('sha256');
      hash.update(
        JSON.stringify([
          root,
          process.version,
          Object.entries(process.env).sort(([a], [b]) => a.localeCompare(b)),
        ])
      );
      for (const f of [...files, ...optional]) {
        hash.update(JSON.stringify(f));
        if (optional.includes(f) && !fs.existsSync(f)) {
          hash.update('absent');
          continue;
        }
        const stat = fs.statSync(f, { bigint: true });
        if (!stat.isFile()) throw new Error('unsupported input');
        hash.update(
          JSON.stringify([
            fs.realpathSync(f),
            String(stat.dev),
            String(stat.ino),
            String(stat.ctimeNs),
            String(stat.mtimeNs),
            String(stat.size),
            String(stat.mode),
          ])
        );
        if (optional.includes(f) && !f.endsWith('/cargo-nextest')) hash.update(fs.readFileSync(f));
      }
      return hash.digest('hex');
    };
    return fingerprint();
  } catch {
    return null;
  }
}

/**
 * @purpose Bind a local hint to one admitted built-in plan and its exact latest journal record.
 * @invariant Missing evidence or unsupported toolchains force execution. No cache entry creates a receipt.
 * @param root Working tree.
 * @param ticket Resolved ticket.
 * @param phase Phase identifier.
 * @param report Current preflight plan.
 * @returns Optional per-worktree hint. Never stores environment values.
 */
export function rustProofHint(
  root: string,
  ticket: string,
  phase: string,
  report: VerifyRunReport
) {
  try {
    if (
      !report.context.headSha ||
      !process.argv[1] ||
      !fs.realpathSync(process.argv[1]).endsWith('/gennady.js') ||
      process.env.GENNADY_FORCE_RECHECK === '1'
    )
      return;
    const git = execFileSync('git', ['-C', root, 'rev-parse', '--absolute-git-dir'], {
      encoding: 'utf8',
    }).trim();
    const hint = path.join(git, 'gennady-current-' + digest(JSON.stringify([ticket, phase])));
    const entry = fs.realpathSync(process.argv[1]);
    const fingerprint = () => {
      const runtime = rustRuntimeDigest(root);
      if (runtime === null) throw new Error('runtime unavailable');
      const dir = path.join(path.dirname(entry), 'chunks');
      const chunks = fs
        .readdirSync(dir)
        .filter((name) => name.endsWith('.js'))
        .sort()
        .map((name) => {
          const st = fs.statSync(path.join(dir, name), { bigint: true });
          return [name, String(st.ctimeNs), String(st.ino), String(st.size)];
        });
      return digest(
        JSON.stringify([
          runtime,
          report.context.headSha,
          report.plan,
          report.rules,
          shaFile(entry),
          chunks,
        ])
      );
    };
    const key = fingerprint();
    return {
      matches(text: string) {
        try {
          const id = latestRecheckId(text, phase);
          return (
            id !== null &&
            fs.readFileSync(hint, 'utf8') === digest(key + id) &&
            validateCurrentSddPhaseAttempt(root, ticket, phase).ok &&
            fs.readFileSync(ticket, 'utf8') === text
          );
        } catch {
          return false;
        }
      },
      remember(text: string) {
        const tmp = hint + '-' + randomUUID();
        try {
          const id = latestRecheckId(text, phase);
          if (id === null || fingerprint() !== key) return;
          fs.writeFileSync(tmp, digest(key + id), { mode: 0o600, flag: 'wx' });
          try {
            fs.renameSync(tmp, hint);
          } catch {
            fs.unlinkSync(tmp);
          }
        } catch {
          /* A missed hint only costs the next execution. */
        }
      },
    };
  } catch {
    return undefined;
  }
}
