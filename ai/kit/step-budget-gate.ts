// @file: Mechanical token/char budget gate for lazy-assembled directive skeletons and step packages.
// @spec: AI-SKILLS-DIRECTIVE-ASSEMBLY
// @consumers: CI pipeline (npm run check:directive-budgets)

/**
 * DA-REQ-6/14. Only hard limits generate findings. The historical 6000-token
 * target guides editing. A named monolith exception expires on lazy split.
 * Run npm run check:directive-budgets.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { countTokens } from '../../shared/common/tokens.ts';
import { PROJECT_ROOT } from './render.ts';

/** @purpose Soft token target for one assembled lazy skeleton — planning guidance only (DA-REQ-6, DA-DL-18). */
export const SKELETON_TOKEN_TARGET = 6000;
/** @purpose Hard token ceiling for one assembled lazy skeleton — exceeding it fails the build (DA-REQ-6). */
export const SKELETON_TOKEN_LIMIT = 8000;
// 20 000 comes from the Read delivery channel, not from Bash: opencode's read caps at 50 000
// characters, so this keeps a 2.5x margin while fitting the worst measured package (15 568).
/** @purpose Hard character ceiling for one generated step package (DA-REQ-6, DA-DL-16). */
export const PACKAGE_CHAR_LIMIT = 20_000;
/** @purpose Hard character ceiling for one line inside a step package (DA-REQ-6). */
export const PACKAGE_LINE_CHAR_LIMIT = 2000;

/**
 * @purpose Explicit, name-by-name allowlist of monolithic directives (no `<name>/steps/` yet)
 *   covered by an existing exception when their skeleton exceeds
 *   `SKELETON_TOKEN_LIMIT`, until each is lazy-split. T-B6-10a owns splitting every name on this
 *   list; T-B6-10b (this gate change) owns measuring them honestly in the meantime.
 * @invariant This list only shrinks. A name is removed once T-B6-10a lazy-splits it (its skeleton
 *   then measures under budget on its own merits, or its packages are what the gate checks next);
 *   a name is never added for a newly-discovered monolith — a directive not on this list that
 *   exceeds the hard ceiling fails the build like any other (see the CLI "fifth monolith" test).
 */
export const MONOLITH_HARD_LIMIT_WAIVER_ALLOWLIST: readonly string[] = [
  'infra',
  'root',
  'migration-v1-v2',
  'router',
];

/** @purpose One generated step package as measured input: the literal `<Step>` id plus its full rendered text. */
export type StepPackageInput = {
  /** @purpose Literal `<Step>` id (DA-REQ-4) | @invariant Never renumbered or transformed */
  stepId: string;
  /** @purpose Full rendered text of the package file */
  text: string;
};

/** @purpose All active limits are blocking. */
export type StepBudgetSeverity = 'error';

/** @purpose One exceeded budget: the artifact, which limit, its severity, the configured limit, the measured actual, and the overage. */
export type StepBudgetFinding = {
  /** @purpose `'skeleton'` for the skeleton itself, or the offending package's `stepId` */
  artifact: string;
  /** @purpose The hard limit exceeded. */
  limitKind: 'skeleton-tokens' | 'package-chars' | 'package-line-chars';
  /** @purpose Violations are errors. */
  severity: StepBudgetSeverity;
  /** @purpose Configured limit for `limitKind` */
  limit: number;
  /** @purpose Measured value that triggered this finding */
  actual: number;
  /** @purpose Amount measured beyond `limit` */
  overage: number;
};

/**
 * @purpose Measures one assembled lazy skeleton and its step packages against the mechanical
 *   budgets DA-REQ-6/14 define.
 * @invariant Pure function: no directive identity, no filesystem access — the CLI wrapper below
 *   supplies both from the real tree.
 * @param skeletonText Full assembled skeleton text (carries no Step's full body, per DA-REQ-3).
 * @param packages Every step package produced alongside the skeleton.
 * @returns Empty when every budget holds; otherwise one finding per exceeded budget.
 */
export function check(skeletonText: string, packages: StepPackageInput[]): StepBudgetFinding[] {
  const findings: StepBudgetFinding[] = [];

  const skeletonTokens = countTokens(skeletonText);
  if (skeletonTokens > SKELETON_TOKEN_LIMIT) {
    findings.push({
      artifact: 'skeleton',
      limitKind: 'skeleton-tokens',
      severity: 'error',
      limit: SKELETON_TOKEN_LIMIT,
      actual: skeletonTokens,
      overage: skeletonTokens - SKELETON_TOKEN_LIMIT,
    });
  }

  for (const pkg of packages) {
    if (pkg.text.length > PACKAGE_CHAR_LIMIT) {
      findings.push({
        artifact: pkg.stepId,
        limitKind: 'package-chars',
        severity: 'error',
        limit: PACKAGE_CHAR_LIMIT,
        actual: pkg.text.length,
        overage: pkg.text.length - PACKAGE_CHAR_LIMIT,
      });
    }

    const longestLine = pkg.text.split('\n').reduce((max, line) => Math.max(max, line.length), 0);
    if (longestLine > PACKAGE_LINE_CHAR_LIMIT) {
      findings.push({
        artifact: pkg.stepId,
        limitKind: 'package-line-chars',
        severity: 'error',
        limit: PACKAGE_LINE_CHAR_LIMIT,
        actual: longestLine,
        overage: longestLine - PACKAGE_LINE_CHAR_LIMIT,
      });
    }
  }

  return findings;
}

function isMain(): boolean {
  return process.argv[1] === fileURLToPath(import.meta.url);
}

// #region START_CLI_SCAN_REAL_TREE — walks ai/directives/sdd-v2/** once; every directive's
// skeleton is measured (T-B6-10b), its step packages only when a sibling <name>/steps/ directory
// exists (DA-REQ-4) — a single, one-shot caller, so this stays inline per
// AX_NO_PREMATURE_ABSTRACTIONS rather than a named export with no second production consumer yet.
if (isMain()) {
  const args = process.argv.slice(2);
  const sddV2Dir =
    args.find((a) => a.startsWith('--dir='))?.slice('--dir='.length) ??
    join(PROJECT_ROOT, 'ai/directives/sdd-v2');

  const LIMIT_KIND_LABEL: Record<StepBudgetFinding['limitKind'], string> = {
    'skeleton-tokens': 'skeleton tokens (hard limit)',
    'package-chars': 'package chars (hard limit)',
    'package-line-chars': 'package line chars (hard limit)',
  };

  let hasErrorFindings = false;
  const seenDirectiveIsLazy = new Map<string, boolean>();
  for (const entry of readdirSync(sddV2Dir)) {
    if (!entry.endsWith('.directive.xml')) continue;

    const directive = basename(entry, '.directive.xml');
    const stepsDir = join(sddV2Dir, directive, 'steps');
    const isLazy = existsSync(stepsDir);
    seenDirectiveIsLazy.set(directive, isLazy);

    const skeletonText = readFileSync(join(sddV2Dir, entry), 'utf8');
    // Monolithic (no steps/ yet): no step packages exist to measure, only the skeleton itself.
    const packages: StepPackageInput[] = isLazy
      ? readdirSync(stepsDir)
          .filter((step) => step.endsWith('.xml'))
          .map((step) => ({ stepId: basename(step, '.xml'), text: readFileSync(join(stepsDir, step), 'utf8') }))
      : [];

    for (const finding of check(skeletonText, packages)) {
      const artifactLabel = finding.artifact === 'skeleton' ? 'skeleton' : `step ${finding.artifact}`;
      const label = LIMIT_KIND_LABEL[finding.limitKind];
      // Only a monolithic directive's own skeleton can be waived, and only when it is on the
      // explicit, shrink-only allowlist (T-B6-10a owns lazy-splitting each name off it).
      const isWaivedMonolith =
        !isLazy && finding.artifact === 'skeleton' && MONOLITH_HARD_LIMIT_WAIVER_ALLOWLIST.includes(directive);

      if (isWaivedMonolith) continue;
      hasErrorFindings = true;
      console.error(
        `✗ ${directive} (${artifactLabel}): ${label} = ${finding.actual} exceeds ${finding.limit} by ${finding.overage} — build fails. Consolidate duplicate rules and remove change history first. Any limit increase requires explicit operator approval.`,
      );
    }
  }

  // Mechanically enforces "this list only shrinks" (T-B6-10a removes a name once it lazy-splits
  // that directive): flag any allowlist entry whose directive is now lazily assembled — the split
  // already happened on disk, so the waiver is stale debt of its own and should be deleted here.
  for (const waivedName of MONOLITH_HARD_LIMIT_WAIVER_ALLOWLIST) {
    if (seenDirectiveIsLazy.get(waivedName) === true) {
      hasErrorFindings = true;
      console.error(
        `✗ ${waivedName}: stale allowlist entry — this directive is now lazily assembled (has steps/); remove it from MONOLITH_HARD_LIMIT_WAIVER_ALLOWLIST now that T-B6-10a has split it`,
      );
    }
  }

  if (hasErrorFindings) {
    process.exit(1);
  }
  console.log('✓ directive budgets satisfied with existing approved exceptions.');
  process.exit(0);
}
// #endregion END_CLI_SCAN_REAL_TREE
