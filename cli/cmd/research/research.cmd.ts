// @file: CLI command `research` — deterministic markdown graph knowledge base for review research.
// @consumers: gennady CLI, agent-inbox research gate, AI agents
// @tasks: N/A

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  briefResearch,
  buildResearchIndex,
  ensureResearchIndex,
  isResearchIndexFresh,
  loadResearchIndex,
  neighborsOf,
  searchResearch,
  showResearchNote,
} from '../../../services/agent-inbox/modules/inbox-research/review-research-indexer.ts';
import {
  initResearchVault,
  resolveReviewResearchRoot,
} from '../../../services/agent-inbox/modules/inbox-research/review-research-vault.ts';
import {
  addResearchNode,
  importResearchPath,
  ingestResearchFile,
  linkResearchNodes,
  upsertResearchNode,
  verifyResearchNode,
} from '../../../services/agent-inbox/modules/inbox-research/review-research-writer.ts';
import { validateResearchVault } from '../../../services/agent-inbox/modules/inbox-research/review-research-validator.ts';
import { repairResearchVault } from '../../../services/agent-inbox/modules/inbox-research/review-research-maintenance.ts';
import { buildResearchFreshnessReport } from '../../../services/agent-inbox/modules/inbox-research/review-research-freshness.ts';
import type { ReviewResearchNodeInput } from '../../../services/agent-inbox/modules/inbox-research/types/review-research-node.type.ts';
import { printResearchHelp } from './help.ts';

const BOOLEAN_FLAGS = new Set([
  'json',
  'neighbors',
  'help',
  'full',
  'check',
  'stdin',
  'all',
  'with-sources',
  'dry-run',
  'keep-sources',
  'keep-legacy',
  'keep-placeholders',
  'no-repo',
]);
const VALUE_FLAGS = new Set([
  'root',
  'state-dir',
  'input',
  'data',
  'query',
  'format',
  'limit',
  'budget',
  'depth',
  'id',
  'from',
  'to',
  'relation',
  'type',
  'status',
  'title',
  'summary',
  'confidence',
  'url',
  'report',
  'ref',
  'mr',
  'topic',
  'run',
  'worker',
  'content',
  'path',
  'scope',
  'repo',
  'commit',
  'researched',
  'now',
  'verify-days',
  'stale-days',
  'date',
]);
const REPEATABLE_FLAGS = new Set([
  'tag',
  'tags',
  'alias',
  'aliases',
  'rel',
  'relations',
  'source',
  'sources',
]);
const KNOWN_FLAGS = new Set([...BOOLEAN_FLAGS, ...VALUE_FLAGS, ...REPEATABLE_FLAGS]);

type ParsedFlags = Record<string, string | boolean | string[]>;

function parseResearchArgs(args: string[]): {
  positional: string[];
  flags: ParsedFlags;
} {
  const flags: ParsedFlags = {};
  const positional: string[] = [];
  const pushFlag = (key: string, value: string | boolean): void => {
    if (REPEATABLE_FLAGS.has(key)) {
      const prev = flags[key];
      const list = Array.isArray(prev) ? prev : prev === undefined ? [] : [String(prev)];
      list.push(String(value));
      flags[key] = list;
    } else {
      flags[key] = value;
    }
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith('-') || arg === '-') {
      positional.push(arg);
      continue;
    }
    const clean = arg.replace(/^-+/, '');
    const eq = clean.indexOf('=');
    if (eq !== -1) {
      pushFlag(clean.slice(0, eq), clean.slice(eq + 1).replace(/^"|"$/g, ''));
      continue;
    }
    if (!KNOWN_FLAGS.has(clean)) {
      positional.push(arg);
      continue;
    }
    if (BOOLEAN_FLAGS.has(clean)) {
      pushFlag(clean, true);
      continue;
    }
    const next = args[i + 1];
    if (next !== undefined && !next.startsWith('-')) {
      pushFlag(clean, next);
      i++;
    } else {
      pushFlag(clean, true);
    }
  }
  return { positional, flags };
}

function flagString(flags: ParsedFlags, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = flags[key];
    if (Array.isArray(value)) return value[value.length - 1];
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return undefined;
}

function flagList(flags: ParsedFlags, ...keys: string[]): string[] {
  const out: string[] = [];
  const push = (value: string | boolean): void => {
    out.push(...String(value).split(','));
  };
  for (const key of keys) {
    const value = flags[key];
    if (Array.isArray(value)) for (const item of value) push(item);
    else if (typeof value === 'string' || typeof value === 'boolean') push(value);
  }
  return out.map((x) => x.trim()).filter(Boolean);
}

function flagNumber(flags: ParsedFlags, key: string): number | undefined {
  const raw = flagString(flags, key);
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function resolveScope(flags: ParsedFlags): 'knowledge' | 'all' | 'precedents' | 'sources' {
  if (flags.all === true) return 'all';
  const raw = flagString(flags, 'scope');
  if (raw === 'all' || raw === 'precedents' || raw === 'sources' || raw === 'knowledge') {
    return raw;
  }
  return 'knowledge';
}

function resolveRoot(flags: ParsedFlags): string {
  const root = flagString(flags, 'root');
  if (root) return resolveReviewResearchRoot(root);
  const stateDir = flagString(flags, 'state-dir');
  if (stateDir) return resolveReviewResearchRoot(join(resolve(stateDir), 'review-research'));
  return resolveReviewResearchRoot();
}

function readInput(flags: ParsedFlags): ReviewResearchNodeInput {
  const inputPath = flagString(flags, 'input');
  if (inputPath) {
    const text = inputPath === '-' ? readFileSync(0, 'utf8') : readFileSync(inputPath, 'utf8');
    return JSON.parse(text) as ReviewResearchNodeInput;
  }
  const data = flagString(flags, 'data');
  if (data) return JSON.parse(data) as ReviewResearchNodeInput;
  if (flags.stdin === true && !process.stdin.isTTY) {
    const text = readFileSync(0, 'utf8').trim();
    if (text) return JSON.parse(text) as ReviewResearchNodeInput;
  }
  const relations = flagList(flags, 'rel', 'relations').map((item) => {
    const m = /^([^:=]+)[:=](.+)$/.exec(item);
    return m ? { rel: m[1]!.trim(), to: m[2]!.trim() } : { rel: 'related', to: item.trim() };
  });
  const sources = flagList(flags, 'source', 'sources').map((item) => {
    const [url, title, date] = item.split('|').map((x) => x.trim());
    return { url, ...(title ? { title } : {}), ...(date ? { date } : {}) };
  });
  const url = flagString(flags, 'url');
  if (url) sources.push({ url });
  const origin = {
    ...(flagString(flags, 'mr') ? { mr: flagString(flags, 'mr') } : {}),
    ...(flagString(flags, 'ref') ? { mr: flagString(flags, 'ref') } : {}),
    ...(flagString(flags, 'report') ? { report: flagString(flags, 'report') } : {}),
    ...(flagString(flags, 'topic') ? { topic: flagString(flags, 'topic') } : {}),
    ...(flagString(flags, 'run') ? { run: flagString(flags, 'run') } : {}),
    ...(flagString(flags, 'worker') ? { worker: flagString(flags, 'worker') } : {}),
  };
  return {
    id: flagString(flags, 'id'),
    type: flagString(flags, 'type') as ReviewResearchNodeInput['type'],
    status: flagString(flags, 'status') as ReviewResearchNodeInput['status'],
    title: flagString(flags, 'title'),
    aliases: flagList(flags, 'alias', 'aliases'),
    tags: flagList(flags, 'tag', 'tags'),
    confidence: flagString(flags, 'confidence') as ReviewResearchNodeInput['confidence'],
    relations,
    sources,
    origin: Object.keys(origin).length > 0 ? origin : undefined,
    summary: flagString(flags, 'summary'),
    sections: flagString(flags, 'content')
      ? { 'Практика / решение': flagString(flags, 'content')! }
      : undefined,
  };
}

function print(value: unknown): void {
  console.info(JSON.stringify(value));
}

/**
 * @purpose Run the `gennady research` command.
 * @param [argv] Process argv (defaults to process.argv).
 * @returns Exit code 0 on success, 1 on error/validation failure.
 * @sideEffect Console and filesystem mutations for vault commands.
 */
export async function run(argv: string[] = process.argv): Promise<number> {
  const rest = argv.slice(3);
  const sub = rest[0] && !rest[0]!.startsWith('-') ? rest[0]! : 'help';
  const argRest = rest[0] && !rest[0]!.startsWith('-') ? rest.slice(1) : rest;
  if (sub === 'help' || flagsHasHelp(argRest)) {
    printResearchHelp();
    return 0;
  }
  const { positional, flags } = parseResearchArgs(argRest);
  const root = resolveRoot(flags);

  try {
    switch (sub) {
      case 'init': {
        const init = initResearchVault(root);
        const index = buildResearchIndex(root, { incremental: false });
        print({
          ok: true,
          root,
          created: init.created,
          counts: index.manifest.counts,
          next: 'npx tsx ~/Developer/gennady/cli/gennady.ts research search "<keywords>" --json',
        });
        return 0;
      }
      case 'reindex': {
        if (flags.check === true) {
          const fresh = isResearchIndexFresh(root);
          const index = fresh ? loadResearchIndex(root) : null;
          print({
            ok: fresh,
            fresh,
            root,
            manifest: index?.manifest ?? null,
            error: fresh ? undefined : 'index is stale or missing; run research reindex',
          });
          return fresh ? 0 : 1;
        }
        const index = buildResearchIndex(root, {
          incremental: flags.full !== true,
        });
        print({
          ok: true,
          root,
          manifest: index.manifest,
          stats: index.stats,
        });
        return 0;
      }
      case 'search': {
        const query = flagString(flags, 'query') ?? positional.join(' ').trim();
        if (!query) {
          print({ ok: false, error: 'INVALID_ARGS: provide a search query' });
          return 1;
        }
        const result = searchResearch(root, query, {
          limit: flagNumber(flags, 'limit'),
          tags: flagList(flags, 'tag', 'tags'),
          types: flagList(flags, 'type'),
          statuses: flagList(flags, 'status'),
          confidences: flagList(flags, 'confidence'),
          relation: flagString(flags, 'rel', 'relation'),
          neighbors: flags.neighbors === true,
          scope: resolveScope(flags),
        });
        print({ ok: true, root, ...result });
        return 0;
      }
      case 'brief': {
        const query = flagString(flags, 'query') ?? positional.join(' ').trim();
        if (!query) {
          print({ ok: false, error: 'INVALID_ARGS: provide a question/query' });
          return 1;
        }
        const brief = briefResearch(root, query, {
          limit: flagNumber(flags, 'limit'),
          budget: flagNumber(flags, 'budget'),
          tags: flagList(flags, 'tag', 'tags'),
          types: flagList(flags, 'type'),
          statuses: flagList(flags, 'status'),
          confidences: flagList(flags, 'confidence'),
          relation: flagString(flags, 'rel', 'relation'),
          scope: resolveScope(flags),
        });
        if (flagString(flags, 'format') === 'markdown' || flagString(flags, 'format') === 'md') {
          console.info(brief.summaryText);
          return 0;
        }
        print({ ok: true, root, ...brief });
        return 0;
      }
      case 'show': {
        const id = flagString(flags, 'id') ?? positional[0];
        if (!id) {
          print({ ok: false, error: 'INVALID_ARGS: provide node ID' });
          return 1;
        }
        const result = showResearchNote(root, id);
        if (!result.ok || !result.note) {
          print({ ok: false, error: `node not found: ${id}` });
          return 1;
        }
        if (flagString(flags, 'format') === 'markdown' || flagString(flags, 'format') === 'md') {
          console.info(result.markdown ?? '');
          return 0;
        }
        print({
          ok: true,
          root,
          absPath: result.absPath,
          note: result.note,
          freshness: result.freshness,
          neighbors: result.neighbors ?? [],
          howToGet: [
            `npx tsx ~/Developer/gennady/cli/gennady.ts research links ${id} --depth 2 --json`,
            result.absPath,
          ],
        });
        return 0;
      }
      case 'freshness': {
        const report = buildResearchFreshnessReport(root, {
          scope: resolveScope(flags),
          now: flagString(flags, 'now'),
          verifyAfterDays: flagNumber(flags, 'verify-days'),
          staleAfterDays: flagNumber(flags, 'stale-days'),
          checkRepo: flags['no-repo'] !== true,
        });
        if (flagString(flags, 'format') === 'markdown' || flagString(flags, 'format') === 'md') {
          console.info(
            `# Актуальность research (${report.generatedAt}) · пороги: verify ${report.thresholds.verifyAfterDays}д, stale ${report.thresholds.staleAfterDays}д`
          );
          console.info(
            `Итого: fresh ${report.counts.fresh} · verify ${report.counts.verify} · stale ${report.counts.stale} · unknown ${report.counts.unknown}`
          );
          for (const item of report.items) {
            if (item.state === 'fresh' && item.repo.changedAnchors.length === 0) continue;
            const repo =
              item.repo.changedAnchors.length > 0
                ? ` · repo changed: ${item.repo.changedAnchors.slice(0, 5).join(', ')}`
                : '';
            console.info(
              `- [${item.id}] ${item.state} · ресерч ${item.researched?.slice(0, 10) ?? 'n/a'} · ${item.ageDays ?? '?'}д · ${item.reasons.join(', ')}${repo}`
            );
          }
          return 0;
        }
        print(report);
        return 0;
      }
      case 'verify': {
        const id = flagString(flags, 'id') ?? positional[0];
        if (!id) {
          print({ ok: false, error: 'INVALID_ARGS: provide node ID' });
          return 1;
        }
        const result = verifyResearchNode(root, id, { date: flagString(flags, 'date') });
        const shown = showResearchNote(root, id);
        print({ ...result, root, freshness: shown.freshness });
        return 0;
      }
      case 'links': {
        const id = flagString(flags, 'id') ?? positional[0];
        if (!id) {
          print({ ok: false, error: 'INVALID_ARGS: provide node ID' });
          return 1;
        }
        const index = ensureResearchIndex(root);
        if (!index.notes[id]) {
          print({ ok: false, error: `node not found: ${id}` });
          return 1;
        }
        const depth = Math.max(1, flagNumber(flags, 'depth') ?? 1);
        const neighbors = neighborsOf(index, id, depth, flagString(flags, 'rel', 'relation'));
        print({ ok: true, root, id, depth, neighbors });
        return 0;
      }
      case 'add': {
        const result = addResearchNode(root, readInput(flags));
        print(result);
        return 0;
      }
      case 'upsert': {
        const result = upsertResearchNode(root, readInput(flags));
        print(result);
        return 0;
      }
      case 'link': {
        const from = positional[0] ?? flagString(flags, 'from');
        const rel = positional[1] ?? flagString(flags, 'rel', 'relation');
        const to = positional[2] ?? flagString(flags, 'to');
        if (!from || !rel || !to) {
          print({ ok: false, error: 'INVALID_ARGS: research link <from> <rel> <to>' });
          return 1;
        }
        print(linkResearchNodes(root, from, rel, to));
        return 0;
      }
      case 'ingest': {
        const researchPath = flagString(flags, 'path') ?? positional[0];
        if (!researchPath) {
          print({ ok: false, error: 'INVALID_ARGS: provide path to research.md' });
          return 1;
        }
        const result = ingestResearchFile(root, researchPath, {
          ref: flagString(flags, 'ref', 'mr'),
          reportDir: flagString(flags, 'report'),
          createSources: flags['with-sources'] === true,
          repo: flagString(flags, 'repo'),
          commit: flagString(flags, 'commit'),
          researched: flagString(flags, 'researched'),
        });
        print(result);
        return 0;
      }
      case 'repair': {
        const result = repairResearchVault(root, {
          dryRun: flags['dry-run'] === true,
          archiveStubSources: flags['keep-sources'] !== true,
          archiveLegacyImports: flags['keep-legacy'] !== true,
          archivePlaceholders: flags['keep-placeholders'] !== true,
        });
        print(result);
        return 0;
      }
      case 'import': {
        const target = flagString(flags, 'path') ?? positional[0];
        if (!target) {
          print({ ok: false, error: 'INVALID_ARGS: provide file or directory to import' });
          return 1;
        }
        print(importResearchPath(root, target, { ref: flagString(flags, 'ref', 'mr') }));
        return 0;
      }
      case 'validate':
      case 'lint': {
        const result = validateResearchVault(root, { lint: sub === 'lint' });
        print(result);
        return result.ok ? 0 : 1;
      }
      case 'clusters': {
        const index = ensureResearchIndex(root);
        const query = (flagString(flags, 'query') ?? positional.join(' ')).trim().toLowerCase();
        const clusters = index.clusters.filter((cluster) => {
          if (!query) return true;
          if (cluster.label.toLowerCase().includes(query)) return true;
          if (cluster.terms.some((term) => term.includes(query))) return true;
          return cluster.knowledgeIds.some((id) =>
            (index.notes[id]?.title ?? '').toLowerCase().includes(query)
          );
        });
        print({ ok: true, root, total: clusters.length, clusters });
        return 0;
      }
      case 'stats': {
        const index = ensureResearchIndex(root);
        print({
          ok: true,
          root,
          stats: index.stats,
          counts: index.manifest.counts,
          sourceHash: index.manifest.sourceHash,
          generatedAt: index.manifest.generatedAt,
        });
        return 0;
      }
      default:
        printResearchHelp();
        return 1;
    }
  } catch (cause) {
    print({
      ok: false,
      error: cause instanceof Error ? cause.message : String(cause),
    });
    return 1;
  }
}

function flagsHasHelp(args: string[]): boolean {
  return args.some((a) => a === '--help' || a === '-h' || a === 'help');
}
