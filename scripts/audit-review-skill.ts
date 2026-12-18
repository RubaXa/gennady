// @file: Deterministic universality/leak scanner for agent-inbox review skill files.
// @consumers: maintainers before committing review-rule changes (see ai/directives/agent-inbox/rule-audit.directive.xml), scripts
// @tasks: review-skill universality audit

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, resolve } from 'node:path';

/** @purpose One project-knowledge leakage found in a review-skill file. */
export type ReviewSkillLeak = {
  /** @purpose Path relative to the scanned repository root. */
  file: string;
  /** @purpose 1-based line number. */
  line: number;
  /** @purpose Leak category identifier. */
  kind: string;
  /** @purpose Matched token or phrase. */
  token: string;
  /** @purpose Trimmed line excerpt (≤160 chars). */
  excerpt: string;
};

type LeakPattern = {
  kind: string;
  pattern: RegExp;
};

/**
 * @purpose Known identifiers leaked from benchmark/source MRs and non-portable references.
 * @invariant This list lives ONLY in the maintainer audit tooling, never in review directives.
 */
const LEAK_PATTERNS: LeakPattern[] = [
  {
    kind: 'source-project-token',
    pattern:
      /\b(?:superapp|vk-workspace|tessell|vkt-messenger|vkt-[a-z0-9-]+|mail\/messenger|MAX_MULTI_QUOTE_TOAST_TEXT|MAX_QUOTE_TARGETS|blockMaxQuote|isMaxRestricted|max-restrictions|IMWEB-\d+|MAILCORE-\d+|y\.golubev|RubaXa)\b/i,
  },
  {
    kind: 'internal-host',
    pattern: /\b(?:gitlab|github)\.corp\.[a-z0-9.-]+\b/i,
  },
  {
    kind: 'local-absolute-path',
    pattern: /\/(?:Users|home)\/[A-Za-z0-9._-]+\//,
  },
  {
    kind: 'model-name',
    pattern:
      /\b(?:claude-[a-z0-9.-]+|gpt-[a-z0-9.-]+|gemini-[a-z0-9.-]+|sonnet|opus|haiku|o[134]-mini)\b/i,
  },
];

const SCAN_ROOTS = ['ai/directives/agent-inbox', 'ai/skills/agent-inbox'];

/**
 * @purpose Scan one text blob for leakage patterns, preserving line numbers.
 * @param filePath Display path for findings.
 * @param text File content.
 * @returns Leaks in file order.
 */
export function scanReviewSkillText(filePath: string, text: string): ReviewSkillLeak[] {
  const leaks: ReviewSkillLeak[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    for (const rule of LEAK_PATTERNS) {
      const global = new RegExp(
        rule.pattern.source,
        rule.pattern.flags.includes('g') ? rule.pattern.flags : `${rule.pattern.flags}g`
      );
      let match: RegExpExecArray | null;
      while ((match = global.exec(line)) !== null) {
        leaks.push({
          file: filePath,
          line: i + 1,
          kind: rule.kind,
          token: match[0],
          excerpt: line.trim().slice(0, 160),
        });
        if (match[0].length === 0) global.lastIndex++;
      }
    }
  }
  return leaks;
}

function collectFiles(dir: string): string[] {
  try {
    if (!statSync(dir).isDirectory()) return [];
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(full));
    else if (/\.(?:xml|md|hbs|ts)$/.test(entry.name)) out.push(full);
  }
  return out;
}

/**
 * @purpose Scan all configured review-skill roots under a repository root.
 * @param rootDir Repository root (defaults to this script's parent directory).
 * @returns Leaks across all scanned files.
 */
export function auditReviewSkill(rootDir: string): ReviewSkillLeak[] {
  const leaks: ReviewSkillLeak[] = [];
  for (const root of SCAN_ROOTS) {
    for (const file of collectFiles(join(rootDir, root))) {
      const display = relative(rootDir, file);
      const text = readFileSync(file, 'utf8');
      leaks.push(...scanReviewSkillText(display, text));
    }
  }
  return leaks;
}

// #region START_SELF_EXECUTING — direct CLI invocation scans the repository and exits non-zero on leaks.
if (process.argv[1]) {
  const selfPath = fileURLToPath(import.meta.url);
  if (selfPath === process.argv[1] || selfPath.endsWith(process.argv[1])) {
    const rootDir = resolve(dirname(selfPath), '..');
    const leaks = auditReviewSkill(rootDir);
    if (leaks.length === 0) {
      console.log('OK review-skill universality scan: no leaks');
    } else {
      for (const leak of leaks) {
        console.log(`${leak.file}:${leak.line} [${leak.kind}] "${leak.token}" — ${leak.excerpt}`);
      }
      console.log(`FAIL review-skill universality scan: ${leaks.length} leak(s)`);
      process.exit(1);
    }
  }
}
// #endregion END_SELF_EXECUTING
