// @file: Unit tests for the shared tracker parser/updater.
// @spec: SHARED
// @consumers: tracker

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isRowDone,
  maskTrackerBookkeeping,
  parseMeta,
  parseTrackerRows,
  recomputeRollupProgress,
  sumRollupProgress,
  updateTrackerStatus,
  type TrackerRow,
} from '../tracker.ts';

const META = [
  '- **Task-ID:** cli-foo',
  '- **Status:** [x] DONE   <!-- [ ] TODO | ... -->',
  '- **Owner:** module',
].join('\n');

const MODULE_INDEX = [
  '# m — Tasks',
  '## 1. Tracker Index',
  '| Task-ID | Title | Dependencies | Status | Reopens |',
  '|---------|-------|--------------|--------|---------|',
  '| cli-foo | Do the foo | — | [ ] TODO | — |',
  '| cli-bar | Do the bar | cli-foo | [~] IN_PROGRESS | — |',
].join('\n');

const SCOPE_INDEX = [
  '## Tracker',
  '| Task-ID | Title | Module | Dependencies | Status | Reopens |',
  '|---------|-------|--------|--------------|--------|---------|',
  '| `cli-foo` | Do the foo | core | — | [ ] TODO | — |',
].join('\n');

describe('parseMeta', () => {
  it('extracts Task-ID and Status', () => {
    assert.deepStrictEqual(parseMeta(META), { taskId: 'cli-foo', status: '[x] DONE' });
  });

  it('returns nulls when absent', () => {
    assert.deepStrictEqual(parseMeta('- **Owner:** module'), { taskId: null, status: null });
  });

  it('is tolerant of v1 unmarked Meta lines (no bold)', () => {
    const v1Meta = ['- Task-ID: CAT-mr-url', '- Status: [x] DONE', '- Purpose: делать демо.'].join(
      '\n'
    );
    assert.deepStrictEqual(parseMeta(v1Meta), { taskId: 'CAT-mr-url', status: '[x] DONE' });
  });
});

describe('updateTrackerStatus', () => {
  it('updates the matching row Status (module index, col 4)', () => {
    const r = updateTrackerStatus(MODULE_INDEX, 'cli-foo', '[x] DONE');
    assert.strictEqual(r.ok, true);
    if (r.ok) {
      assert.strictEqual(r.changed, true);
      assert.match(r.text, /\| cli-foo \| Do the foo \| — \| \[x\] DONE \| — \|/);
      // other row untouched
      assert.match(r.text, /\| cli-bar \| Do the bar \| cli-foo \| \[~\] IN_PROGRESS \| — \|/);
    }
  });

  it('locates Status by header even when its column index differs (scope index, col 5)', () => {
    const r = updateTrackerStatus(SCOPE_INDEX, 'cli-foo', '[x] DONE');
    assert.strictEqual(r.ok, true);
    if (r.ok) assert.match(r.text, /\| `cli-foo` \| Do the foo \| core \| — \| \[x\] DONE \| — \|/);
  });

  it('is idempotent — same status reports changed:false', () => {
    const once = updateTrackerStatus(MODULE_INDEX, 'cli-bar', '[~] IN_PROGRESS');
    assert.strictEqual(once.ok, true);
    if (once.ok) assert.strictEqual(once.changed, false);
  });

  it('task_not_found when no row matches', () => {
    const r = updateTrackerStatus(MODULE_INDEX, 'cli-zzz', '[x] DONE');
    assert.strictEqual(r.ok, false);
    if (!r.ok) assert.strictEqual(r.reason, 'task_not_found');
  });

  it('no_table when there is no tracker header', () => {
    const r = updateTrackerStatus('# m\n\nNo table here.\n', 'cli-foo', '[x] DONE');
    assert.strictEqual(r.ok, false);
    if (!r.ok) assert.strictEqual(r.reason, 'no_table');
  });
});

describe('isRowDone', () => {
  it('true only for a `[x]` (any case) checkbox status', () => {
    assert.strictEqual(isRowDone('[x] DONE'), true);
    assert.strictEqual(isRowDone('[X] DONE'), true);
    assert.strictEqual(isRowDone('  [x] DONE  '), true);
    assert.strictEqual(isRowDone('[ ] TODO'), false);
    assert.strictEqual(isRowDone('[~] IN_PROGRESS'), false);
  });
});

const ROLLUP = [
  '## Scope Tracker',
  '| Scope | Type | Index | Tasks | Done |',
  '|---|---|---|---|---|',
  '| infra-base | infrastructure | [3-tasks](./infra-base/infra-base.3-tasks.md) | 6 | 0/6 |',
  '| backend | product | [3-tasks](./backend/backend.3-tasks.md) | 12 | 0/12 |',
].join('\n');

describe('recomputeRollupProgress', () => {
  it('rewrites Tasks/Done from the resolver-supplied rows', () => {
    const rowsByLink: Record<string, TrackerRow[]> = {
      './infra-base/infra-base.3-tasks.md': [
        { taskId: 'a', status: '[x] DONE' },
        { taskId: 'b', status: '[ ] TODO' },
      ],
      './backend/backend.3-tasks.md': [{ taskId: 'c', status: '[x] DONE' }],
    };
    const { text, updated } = recomputeRollupProgress(ROLLUP, (link) => rowsByLink[link] ?? null);
    assert.deepStrictEqual(updated.sort(), [
      './backend/backend.3-tasks.md',
      './infra-base/infra-base.3-tasks.md',
    ]);
    assert.match(
      text,
      /\| infra-base \| infrastructure \| \[3-tasks\]\(\.\/infra-base\/infra-base\.3-tasks\.md\) \| 2 \| 1\/2 \|/
    );
    assert.match(
      text,
      /\| backend \| product \| \[3-tasks\]\(\.\/backend\/backend\.3-tasks\.md\) \| 1 \| 1\/1 \|/
    );
  });

  it('is idempotent — unchanged rows report no updates', () => {
    const alreadyCurrent = ROLLUP.replace('| 6 | 0/6 |', '| 2 | 1/2 |').replace(
      '| 12 | 0/12 |',
      '| 1 | 1/1 |'
    );
    const rowsByLink: Record<string, TrackerRow[]> = {
      './infra-base/infra-base.3-tasks.md': [
        { taskId: 'a', status: '[x] DONE' },
        { taskId: 'b', status: '[ ] TODO' },
      ],
      './backend/backend.3-tasks.md': [{ taskId: 'c', status: '[x] DONE' }],
    };
    const { text, updated } = recomputeRollupProgress(
      alreadyCurrent,
      (link) => rowsByLink[link] ?? null
    );
    assert.deepStrictEqual(updated, []);
    assert.strictEqual(text, alreadyCurrent);
  });

  it('leaves a non-rollup table (no Index/Tasks/Done columns) byte-identical', () => {
    const { text, updated } = recomputeRollupProgress(MODULE_INDEX, () => []);
    assert.strictEqual(text, MODULE_INDEX);
    assert.deepStrictEqual(updated, []);
  });

  it('skips a row whose Index link the resolver cannot read', () => {
    const { text, updated } = recomputeRollupProgress(ROLLUP, () => null);
    assert.strictEqual(text, ROLLUP);
    assert.deepStrictEqual(updated, []);
  });

  it('recognizes a `Progress` header as the ratio column, same as `Done`', () => {
    const progressRollup = [
      '## Scope Tracker',
      '| Scope | Type | Index | Tasks | Progress |',
      '|---|---|---|---|---|',
      '| app | product | [3-tasks](./app/app.3-tasks.md) | 0 | 0/0 |',
    ].join('\n');
    const rows: TrackerRow[] = [
      { taskId: 'a', status: '[x] DONE' },
      { taskId: 'b', status: '[ ] TODO' },
    ];
    const { text, updated } = recomputeRollupProgress(progressRollup, () => rows);
    assert.deepStrictEqual(updated, ['./app/app.3-tasks.md']);
    assert.match(
      text,
      /\| app \| product \| \[3-tasks\]\(\.\/app\/app\.3-tasks\.md\) \| 2 \| 1\/2 \|/
    );
  });

  it('round-trips with parseTrackerRows as the resolver source', () => {
    const linked = [
      '| Task-ID | Title | Status |',
      '|---|---|---|',
      '| a | A | [x] DONE |',
      '| b | B | [ ] TODO |',
      '| c | C | [x] DONE |',
    ].join('\n');
    const { text } = recomputeRollupProgress(ROLLUP, (link) =>
      link.includes('infra-base') ? parseTrackerRows(linked) : []
    );
    assert.match(
      text,
      /\| infra-base \| infrastructure \| \[3-tasks\]\(\.\/infra-base\/infra-base\.3-tasks\.md\) \| 3 \| 2\/3 \|/
    );
  });
});

describe('sumRollupProgress', () => {
  it('sums Tasks/Done across every rollup row, read-only', () => {
    assert.deepStrictEqual(sumRollupProgress(ROLLUP), { totalTasks: 18, totalDone: 0 });
  });

  it('sums a mix of done/not-done rows correctly', () => {
    const mixed = [
      '| Scope | Type | Index | Tasks | Done |',
      '|---|---|---|---|---|',
      '| infra-base | infrastructure | [3-tasks](./infra-base/infra-base.3-tasks.md) | 6 | 6/6 |',
      '| backend | product | [3-tasks](./backend/backend.3-tasks.md) | 12 | 4/12 |',
    ].join('\n');
    assert.deepStrictEqual(sumRollupProgress(mixed), { totalTasks: 18, totalDone: 10 });
  });

  it('returns null when the content carries no rollup table', () => {
    assert.strictEqual(sumRollupProgress('# no tables here\n'), null);
  });
});

describe('writer-owned rollup bookkeeping identity', () => {
  it('masks both derived rollup counts that a real recompute rewrites', () => {
    const resolveRows = () => [{ taskId: 'APP-one', status: '[x] DONE' }];
    const after = recomputeRollupProgress(ROLLUP, resolveRows).text;
    assert.notEqual(after, ROLLUP);
    assert.equal(
      maskTrackerBookkeeping(after, resolveRows),
      maskTrackerBookkeeping(ROLLUP, resolveRows)
    );
  });

  it('does not mask an unlinked rollup row that the writer cannot update', () => {
    const before = ROLLUP.replace(
      '[3-tasks](./infra-base/infra-base.3-tasks.md)',
      'semantic index'
    );
    const after = before.replace('| 6 | 0/6 |', '| 6 | 1/6 |');
    assert.notEqual(
      maskTrackerBookkeeping(before, () => []),
      maskTrackerBookkeeping(after, () => [])
    );
  });

  it('does not mask an unresolvable rollup row that the writer leaves unchanged', () => {
    const after = ROLLUP.replace('| 6 | 0/6 |', '| 6 | 1/6 |');
    assert.notEqual(
      maskTrackerBookkeeping(ROLLUP, () => null),
      maskTrackerBookkeeping(after, () => null)
    );
  });
});

describe('closure bookkeeping: Reopens column (opt-in)', () => {
  const INDEX = [
    '## Tracker',
    '| Task-ID | Title | Module | Dependencies | Status | Reopens |',
    '|---------|-------|--------|--------------|--------|---------|',
    '| `cli-foo` | Do the foo | core | — | [ ] TODO | — |',
    '| `cli-bar` | Do the bar | core | cli-foo | [~] IN_PROGRESS | 2 |',
  ].join('\n');

  it('keeps the Reopens cell raw by default (backward compatible)', () => {
    const reopened = INDEX.replace('| [ ] TODO | — |', '| [x] DONE | 1 |');
    assert.deepStrictEqual(
      maskTrackerBookkeeping(INDEX, () => []),
      maskTrackerBookkeeping(INDEX, () => [])
    );
    assert.notEqual(
      maskTrackerBookkeeping(INDEX, () => []),
      maskTrackerBookkeeping(reopened, () => [])
    );
    assert.match(
      maskTrackerBookkeeping(reopened, () => []),
      /\| <STATUS> \| 1 \|/
    );
  });

  it('masks Status and Reopens cells together when enabled, for module and scope layouts', () => {
    const closed = INDEX.replace('| [ ] TODO | — |', '| [x] DONE | 1 |').replace(
      '| [~] IN_PROGRESS | 2 |',
      '| [x] DONE | 3 |'
    );
    const masked = maskTrackerBookkeeping(closed, () => [], { reopens: true });
    assert.equal(
      masked,
      maskTrackerBookkeeping(INDEX, () => [], { reopens: true })
    );
    assert.match(masked, /\| `cli-foo` \| Do the foo \| core \| — \| <STATUS> \| <REOPENS> \|/);
    assert.match(
      masked,
      /\| `cli-bar` \| Do the bar \| core \| cli-foo \| <STATUS> \| <REOPENS> \|/
    );
    // Module tracker (no Module column): Status and Reopens are still located by header.
    const moduleClosed = MODULE_INDEX.replace('| [ ] TODO | — |', '| [x] DONE | 1 |');
    const moduleMasked = maskTrackerBookkeeping(moduleClosed, () => [], { reopens: true });
    assert.equal(
      moduleMasked,
      maskTrackerBookkeeping(MODULE_INDEX, () => [], { reopens: true })
    );
    assert.match(moduleMasked, /\| cli-foo \| Do the foo \| — \| <STATUS> \| <REOPENS> \|/);
  });

  it('tolerates an index without a Reopens column (no <REOPENS> placeholder, byte-compatible)', () => {
    const noReopens = [
      '## Tracker',
      '| Task-ID | Title | Dependencies | Status |',
      '|---------|-------|--------------|--------|',
      '| cli-foo | Do the foo | — | [ ] TODO |',
    ].join('\n');
    const closed = noReopens.replace('[ ] TODO', '[x] DONE');
    const masked = maskTrackerBookkeeping(noReopens, () => [], { reopens: true });
    assert.equal(
      masked,
      maskTrackerBookkeeping(noReopens, () => [])
    );
    assert.equal(
      maskTrackerBookkeeping(closed, () => [], { reopens: true }),
      masked
    );
    assert.doesNotMatch(masked, /<REOPENS>/);
  });

  it('still masks rollup Tasks/Done counts but leaves semantic tracker cells raw', () => {
    const withRollup = `${INDEX}\n\n## Scope Tracker\n| Scope | Type | Index | Tasks | Done |\n|---|---|---|---|---|\n| core | library | [3-tasks](./core.3-tasks.md) | 2 | 0/2 |\n`;
    const closed = withRollup
      .replace('| [ ] TODO | — |', '| [x] DONE | 1 |')
      .replace('| 2 | 0/2 |', '| 2 | 1/2 |');
    assert.equal(
      maskTrackerBookkeeping(closed, () => [], { reopens: true }),
      maskTrackerBookkeeping(withRollup, () => [], { reopens: true })
    );
    const retitled = withRollup.replace('Do the foo', 'Do the foo and bar');
    assert.notEqual(
      maskTrackerBookkeeping(withRollup, () => [], { reopens: true }),
      maskTrackerBookkeeping(retitled, () => [], { reopens: true })
    );
    const redep = withRollup.replace(
      '| `cli-foo` | Do the foo | core | — | [ ] TODO | — |',
      '| `cli-foo` | Do the foo | core | cli-bar | [ ] TODO | — |'
    );
    assert.notEqual(redep, withRollup);
    assert.notEqual(
      maskTrackerBookkeeping(withRollup, () => [], { reopens: true }),
      maskTrackerBookkeeping(redep, () => [], { reopens: true })
    );
  });
});
