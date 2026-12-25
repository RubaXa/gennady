// @file: CLI integration tests for `gennady research` command.
// @consumers: node:test runner
// @tasks: N/A

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function runCli(args: string[]) {
  return spawnSync('node', ['--import', 'tsx', 'cli/gennady.ts', 'research', ...args], {
    encoding: 'utf8',
    cwd: process.cwd(),
  });
}

describe('gennady research CLI', () => {
  it('supports init/add/search/brief/links/validate via terminal', () => {
    const root = mkdtempSync(join(tmpdir(), 'research-cli-'));
    try {
      const init = runCli(['init', '--root', root]);
      assert.equal(init.status, 0, init.stderr);
      assert.equal(JSON.parse(init.stdout.trim()).ok, true);

      const add = runCli([
        'add',
        '--root',
        root,
        '--type',
        'pattern',
        '--title',
        'Идемпотентность повторов',
        '--summary',
        'Повтор идемпотентен по ключу операции.',
        '--tags',
        'architecture,reliability',
        '--aliases',
        'idempotent retry',
        '--confidence',
        'high',
        '--source',
        'https://example.com/retry',
      ]);
      assert.equal(add.status, 0, add.stderr);
      const added = JSON.parse(add.stdout.trim());
      assert.deepEqual(added.ids, ['PAT-0001']);

      const search = runCli(['search', '--root', root, 'idempotent', '--json']);
      assert.equal(search.status, 0, search.stderr);
      const found = JSON.parse(search.stdout.trim());
      assert.equal(found.total, 1);
      assert.equal(found.hits[0].id, 'PAT-0001');

      const brief = runCli(['brief', '--root', root, 'повтор', '--format', 'markdown']);
      assert.equal(brief.status, 0, brief.stderr);
      assert.match(brief.stdout, /## База знаний/);
      assert.match(brief.stdout, /research show PAT-0001 --json/);

      const links = runCli(['links', '--root', root, 'PAT-0001', '--depth', '1']);
      assert.equal(links.status, 0, links.stderr);
      assert.equal(JSON.parse(links.stdout.trim()).id, 'PAT-0001');

      const clusters = runCli(['clusters', '--root', root]);
      assert.equal(clusters.status, 0, clusters.stderr);
      const clusterResult = JSON.parse(clusters.stdout.trim());
      assert.equal(clusterResult.total, 1);
      assert.ok(clusterResult.clusters[0].knowledgeIds.includes('PAT-0001'));

      const addPitfall = runCli([
        'add',
        '--root',
        root,
        '--type',
        'pitfall',
        '--title',
        'Дубль при повторе',
        '--summary',
        'Дубль без ключа.',
        '--tags',
        'reliability',
      ]);
      assert.equal(addPitfall.status, 0, addPitfall.stderr);
      const excluded = runCli(['search', '--root', root, 'повтор', '-дубль', '--json']);
      assert.equal(excluded.status, 0, excluded.stderr);
      const excludedResult = JSON.parse(excluded.stdout.trim());
      assert.equal(excludedResult.total, 1);
      assert.equal(excludedResult.hits[0].id, 'PAT-0001');

      const validate = runCli(['validate', '--root', root]);
      assert.equal(validate.status, 0, validate.stdout);

      const freshness = runCli(['freshness', '--root', root, '--json']);
      assert.equal(freshness.status, 0, freshness.stderr);
      const freshnessResult = JSON.parse(freshness.stdout.trim());
      assert.equal(freshnessResult.ok, true);
      assert.equal(freshnessResult.items.length, 2);
      const verify = runCli([
        'verify',
        '--root',
        root,
        'PAT-0001',
        '--date',
        '2026-12-24T00:00:00.000Z',
      ]);
      assert.equal(verify.status, 0, verify.stderr);
      const verifyResult = JSON.parse(verify.stdout.trim());
      assert.equal(verifyResult.verified, '2026-12-24T00:00:00.000Z');
      assert.ok(verifyResult.freshness);

      const help = runCli(['--help']);
      assert.equal(help.status, 0, help.stderr);
      assert.match(help.stdout, /gennady research/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('reports invalid args and unknown subcommands with exit 1', () => {
    const root = mkdtempSync(join(tmpdir(), 'research-cli-'));
    try {
      runCli(['init', '--root', root]);
      const invalid = runCli(['search', '--root', root]);
      assert.equal(invalid.status, 1);
      assert.equal(JSON.parse(invalid.stdout.trim()).ok, false);
      const missing = runCli(['show', '--root', root, 'PAT-9999']);
      assert.equal(missing.status, 1);
      // Unknown subcommand prints help and exits non-zero.
      const unknown = runCli(['bogus']);
      assert.equal(unknown.status, 1);
      const file = join(root, 'bad.md');
      writeFileSync(file, '# noop\n');
      assert.ok(file.endsWith('.md'));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
