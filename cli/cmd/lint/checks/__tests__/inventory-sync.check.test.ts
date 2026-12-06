// @file: Unit tests for InventorySyncCheck's reverse sweep — deferred-implementation marker parsing and error suppression.
// @spec: CLI-LINT
// @consumers: InventorySyncCheck

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseDeferredEntities,
  reverseUnimplemented,
  checkDeferral,
  check,
  collectExports,
  type DeferralCheck,
} from '../inventory-sync.check.ts';
import { ERR_CLI_LINT_INVENTORY_UNDECLARED } from '../../lint.types.ts';

/** A valid deferral to `INP-rel-dep`, for the reverse-sweep tests that don't exercise validation. */
const validDeferral = (taskId: string): DeferralCheck => ({ taskId, valid: true });

const spec = (rows: string): string =>
  `<!--SECTION:ENTITY_INVENTORY-->\n## 3. Entity Inventory\n\n| Name | Type | Purpose |\n| --- | --- | --- |\n${rows}\n<!--/SECTION:ENTITY_INVENTORY-->`;

describe('parseDeferredEntities', () => {
  it('extracts the Task-ID from a table row carrying the Deferred Implementation marker', () => {
    const got = parseDeferredEntities(
      spec('| `LaterEntity` | Service | Deferred Implementation: INP-rel-dep — ships next batch |')
    );
    assert.deepStrictEqual([...got], [['LaterEntity', 'INP-rel-dep']]);
  });

  it('extracts the Task-ID from a bullet-list row', () => {
    const body = [
      '<!--SECTION:ENTITY_INVENTORY-->',
      '## 3. Entity Inventory',
      '- `LaterEntity` — Deferred Implementation: INP-rel-dep, ships next batch.',
      '<!--/SECTION:ENTITY_INVENTORY-->',
    ].join('\n');
    assert.deepStrictEqual([...parseDeferredEntities(body)], [['LaterEntity', 'INP-rel-dep']]);
  });

  it('leaves unmarked rows out of the result', () => {
    const got = parseDeferredEntities(
      spec(
        '| `Now` | Service | built already |\n| `Later` | Service | Deferred Implementation: TSK-9 |'
      )
    );
    assert.deepStrictEqual([...got], [['Later', 'TSK-9']]);
  });

  it('returns an empty map when there is no ENTITY_INVENTORY section', () => {
    assert.deepStrictEqual([...parseDeferredEntities('# Module\n\nno inventory here')], []);
  });
});

describe('reverseUnimplemented', () => {
  it('flags an unimplemented entity with no deferred marker (unchanged behavior)', () => {
    const result = reverseUnimplemented(['Ghost'], new Set(), 'spec.md');
    assert.strictEqual(result.errors.length, 1);
    assert.strictEqual(result.errors[0]?.code, 'ERR_CLI_LINT_INVENTORY_UNIMPLEMENTED');
    assert.ok(result.errors[0]?.message.includes('Ghost'));
    assert.deepStrictEqual(result.deferred, []);
  });

  it('does not flag an implemented entity', () => {
    const result = reverseUnimplemented(['Built'], new Set(['Built']), 'spec.md');
    assert.deepStrictEqual(result.errors, []);
    assert.deepStrictEqual(result.deferred, []);
  });

  it('reports a VALIDLY deferred-but-unimplemented entity as informational, not an error', () => {
    const deferredEntities = new Map([['Later', validDeferral('INP-rel-dep')]]);
    const result = reverseUnimplemented(['Later'], new Set(), 'spec.md', deferredEntities);
    assert.deepStrictEqual(result.errors, []);
    assert.deepStrictEqual(result.deferred, [{ name: 'Later', taskId: 'INP-rel-dep' }]);
  });

  it('an INVALID deferral is drift, not an exemption — errors with the reason, never reported deferred', () => {
    const deferredEntities = new Map([
      ['Later', { taskId: 'TSK-99', valid: false, reason: 'тикет TSK-99 не найден в дереве' }],
    ]);
    const result = reverseUnimplemented(['Later'], new Set(), 'spec.md', deferredEntities);
    assert.strictEqual(result.errors.length, 1);
    assert.match(result.errors[0]?.message ?? '', /не валиден|not valid/i);
    assert.match(result.errors[0]?.message ?? '', /TSK-99/);
    assert.deepStrictEqual(result.deferred, []);
  });

  it('an IMPLEMENTED entity that still carries a deferred marker is a STALE deferral (error)', () => {
    const deferredEntities = new Map([['AlreadyBuilt', validDeferral('TSK-1')]]);
    const result = reverseUnimplemented(
      ['AlreadyBuilt'],
      new Set(['AlreadyBuilt']),
      'spec.md',
      deferredEntities
    );
    assert.strictEqual(result.errors.length, 1);
    assert.strictEqual(result.errors[0]?.code, 'ERR_CLI_LINT_INVENTORY_STALE_DEFERRAL');
    assert.match(
      result.errors[0]?.message ?? '',
      /implemented.*Deferred|stale|устарел|remove the stale/i
    );
    assert.deepStrictEqual(result.deferred, []);
  });

  it('an implemented entity with NO marker is clean — no error, not deferred', () => {
    const result = reverseUnimplemented(['Built'], new Set(['Built']), 'spec.md');
    assert.deepStrictEqual(result.errors, []);
    assert.deepStrictEqual(result.deferred, []);
  });

  it('mixes a valid deferral and a genuinely missing one correctly', () => {
    const deferredEntities = new Map([['Later', validDeferral('INP-rel-dep')]]);
    const result = reverseUnimplemented(['Later', 'Ghost'], new Set(), 'spec.md', deferredEntities);
    assert.strictEqual(result.errors.length, 1);
    assert.ok(result.errors[0]?.message.includes('Ghost'));
    assert.deepStrictEqual(result.deferred, [{ name: 'Later', taskId: 'INP-rel-dep' }]);
  });
});

describe('checkDeferral', () => {
  const tickets = [
    { taskId: 'DL-fixtures', status: '[ ] TODO', scope: 'cli' },
    { taskId: 'DL-content', status: '[x] DONE', scope: 'cli' },
    { taskId: 'LIN-types', status: '[ ] TODO', scope: 'other' },
    { taskId: 'LIN-headers', status: '[~] IN_PROGRESS', scope: 'cli' },
    { taskId: 'LIN-anchors', status: '[!] BLOCKED', scope: 'cli' },
    { taskId: 'LIN-dbc', status: '[-] CANCELLED', scope: 'cli' },
    { taskId: 'LIN-command', status: '', scope: 'cli' },
    { taskId: 'LIN-unit', status: '[ ] TODO', scope: null },
  ];
  // The status/scope tests don't care about ownership — pass ticketOwns=true so only status/scope gate.
  const owns = (id: string, scope: string) => checkDeferral(id, tickets, scope, 'Foo', true);

  it('valid when the ticket is ACTIVE (TODO), in scope, and names the entity', () => {
    assert.deepStrictEqual(owns('DL-fixtures', 'cli'), { taskId: 'DL-fixtures', valid: true });
  });

  it('valid for an IN_PROGRESS owner — an active ticket is building the entity', () => {
    assert.strictEqual(owns('LIN-headers', 'cli').valid, true);
  });

  it('invalid for a BLOCKED owner — stalled, not actively building (strict: only TODO/IN_PROGRESS)', () => {
    const r = owns('LIN-anchors', 'cli');
    assert.strictEqual(r.valid, false);
    assert.match(r.reason ?? '', /не в активном статусе/);
  });

  it('invalid when the ticket does not exist', () => {
    const r = owns('TSK-99', 'cli');
    assert.strictEqual(r.valid, false);
    assert.match(r.reason ?? '', /не найден/);
  });

  it('invalid when the ticket is DONE — a completed ticket cannot build a future entity', () => {
    const r = owns('DL-content', 'cli');
    assert.strictEqual(r.valid, false);
    assert.match(r.reason ?? '', /не в активном статусе/);
  });

  it('invalid when the ticket is CANCELLED — it will never build the entity', () => {
    const r = owns('LIN-dbc', 'cli');
    assert.strictEqual(r.valid, false);
    assert.match(r.reason ?? '', /не в активном статусе/);
  });

  it('invalid when the status is unrecognized/empty — cannot confirm the ticket is active', () => {
    const r = owns('LIN-command', 'cli');
    assert.strictEqual(r.valid, false);
    assert.match(r.reason ?? '', /не распознан статус/);
  });

  it('invalid when the ticket belongs to a different scope', () => {
    const r = owns('LIN-types', 'cli');
    assert.strictEqual(r.valid, false);
    assert.match(r.reason ?? '', /скоуп/);
  });

  it('invalid when the spec scope is known but the ticket declares none', () => {
    const r = owns('LIN-unit', 'cli');
    assert.strictEqual(r.valid, false);
    assert.match(r.reason ?? '', /не указан скоуп/);
  });

  it('scope check is skipped when the spec scope is unknown, but status still gates', () => {
    assert.strictEqual(owns('LIN-unit', '').valid, true);
    assert.strictEqual(owns('DL-content', '').valid, false);
  });

  // #4a — ownership is a structural boolean (computed by ticketOwnsEntity, tested separately).
  it('invalid when the ticket does NOT structurally own the entity (ticketOwns=false)', () => {
    const r = checkDeferral('DL-fixtures', tickets, 'cli', 'Foo', false);
    assert.strictEqual(r.valid, false);
    assert.match(r.reason ?? '', /структурно не владеет/);
  });

  it('valid when active, in-scope, AND structurally owns (ticketOwns=true)', () => {
    assert.strictEqual(checkDeferral('DL-fixtures', tickets, 'cli', 'Foo', true).valid, true);
  });
});

describe('Rust inventory routing', () => {
  it('reports undeclared pub items in a Rust source', async () => {
    const errors = await check('pub fn alpha() {}\npub struct Beta;\n', 'crates/rules/src/lib.rs', [
      'alpha',
    ]);
    assert.deepEqual(
      errors.map(({ code }) => code),
      [ERR_CLI_LINT_INVENTORY_UNDECLARED]
    );
    assert.match(errors[0]!.message, /`Beta`/);
  });

  it('collects Rust pub items for the reverse sweep', async () => {
    const names = await collectExports(
      'pub fn alpha() {}\npub use crate::core::Thing;\n',
      'crates/rules/src/lib.rs'
    );
    assert.ok(names.includes('alpha'));
    assert.ok(names.includes('Thing'));
  });
});
