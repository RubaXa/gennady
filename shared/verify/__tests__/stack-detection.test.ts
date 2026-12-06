// @file: Unit tests for repo-wide stack detection — determinism, node inclusion, `use` narrowing,
//   multi-stack repos, and the anystack-last-resort rule.
// @spec: SHARED
// @consumers: CI

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_STACK_PRIORITY,
  detectRepoStack,
  detectTargetStacks,
  orderDetectedStacks,
  primaryStackOf,
  selectPrimaryStack,
  undetectedStackDetail,
} from '../stack-detection.ts';

/** @purpose Create a temp repo dir with the given root-level marker files, run fn, clean up. */
function withRepo<T>(files: Record<string, string>, fn: (dir: string) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-detection-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(dir, name), content);
    }
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('detectRepoStack', () => {
  it('detects node from package.json', () => {
    withRepo({ 'package.json': '{}' }, (dir) => {
      const result = detectRepoStack(dir, null);
      assert.deepEqual(result.stacks, ['node']);
      assert.equal(result.source, 'marker:package.json');
    });
  });

  it('detects golang from go.mod', () => {
    withRepo({ 'go.mod': 'module example.com/x\n\ngo 1.22\n' }, (dir) => {
      const result = detectRepoStack(dir, null);
      assert.deepEqual(result.stacks, ['golang']);
      assert.equal(result.source, 'marker:go.mod');
    });
  });

  it('detects rust from a root Cargo.toml and ranks it above a co-located package.json', () => {
    withRepo({ 'Cargo.toml': '[workspace]\nmembers = []\n' }, (dir) => {
      const result = detectRepoStack(dir, null);
      assert.deepEqual(result.stacks, ['rust']);
      assert.equal(result.source, 'marker:Cargo.toml');
    });
    withRepo({ 'Cargo.toml': '[workspace]\nmembers = []\n', 'package.json': '{}' }, (dir) => {
      assert.deepEqual(detectRepoStack(dir, null).stacks, ['rust', 'node']);
      const narrowed = detectRepoStack(dir, { use: ['rust'] });
      assert.deepEqual(narrowed.stacks, ['rust']);
      assert.equal(primaryStackOf(narrowed), 'rust');
      assert.equal(narrowed.source, 'config:stack.use');
    });
  });

  it('a multi-stack repo applies the D-64 default priority (golang before node)', () => {
    withRepo({ 'package.json': '{}', 'go.mod': 'module example.com/x\n\ngo 1.22\n' }, (dir) => {
      const result = detectRepoStack(dir, null);
      assert.deepEqual(result.stacks, ['golang', 'node']);
      assert.equal(result.source, 'marker:go.mod,marker:package.json');
    });
  });

  it('stack.use reorders only the detected intersection', () => {
    withRepo({ 'package.json': '{}', 'go.mod': 'module example.com/x\n\ngo 1.22\n' }, (dir) => {
      const result = detectRepoStack(dir, { use: ['swift', 'node', 'golang'] });
      assert.deepEqual(result.stacks, ['node', 'golang']);
      assert.equal(primaryStackOf(result), 'node');
    });
  });

  it('explicit anystack participates as an always-match and stack.use can make it primary', () => {
    withRepo({ 'package.json': '{}' }, (dir) => {
      const result = detectRepoStack(dir, { use: ['anystack', 'node'] });
      assert.deepEqual(result.stacks, ['anystack', 'node']);
      assert.equal(primaryStackOf(result), 'anystack');
    });
  });

  it('anystack is the last resort — never included alongside a real match', () => {
    withRepo({ 'package.json': '{}' }, (dir) => {
      const result = detectRepoStack(dir, null);
      assert.ok(!result.stacks.includes('anystack'));
    });
  });

  it('a marker-less repo keeps the historical node bootstrap default without stack.use', () => {
    withRepo({}, (dir) => {
      const result = detectRepoStack(dir, null);
      assert.deepEqual(result.stacks, ['node']);
      assert.equal(result.source, 'fallback:node');
    });
  });

  it('anystack remains reachable on a marker-less repo through explicit stack.use', () => {
    withRepo({}, (dir) => {
      const result = detectRepoStack(dir, { use: ['anystack'] });
      assert.deepEqual(result.stacks, ['anystack']);
      assert.equal(result.source, 'config:stack.use');
    });
  });

  it('stack.use narrows the candidates but does not assign a stack that did not detect', () => {
    withRepo({ 'package.json': '{}' }, (dir) => {
      // `use: [golang]` excludes node; go.mod is absent, so nothing detects — anystack still
      // never appears because `use` did not include it either (unmatched stays unmatched).
      const result = detectRepoStack(dir, { use: ['golang'] });
      assert.deepEqual(result.stacks, []);
      assert.equal(result.source, 'config:stack.use');
      assert.throws(() => primaryStackOf(result), /SDD_VERIFY_NO_STACK_DETECTED/);
    });
  });

  it('names the declared stack and its expected marker file when stack.use matches nothing', () => {
    withRepo({}, (dir) => {
      const config = { use: ['rust'] };
      const result = detectRepoStack(dir, config);
      const selection = selectPrimaryStack(result, config);
      assert.equal(selection.ok, false);
      if (selection.ok) return;
      assert.match(selection.detail, /stack\.use: \[rust\] matched no detected repository stack/);
      assert.match(selection.detail, /'rust' \(expected marker file: 'Cargo\.toml'\)/);

      // The throwing form carries the same actionable detail, and the boundary helper recovers it.
      try {
        primaryStackOf(result, config);
        assert.fail('primaryStackOf must fail closed when the declared stack did not detect');
      } catch (error) {
        assert.match(
          error instanceof Error ? error.message : '',
          /SDD_VERIFY_NO_STACK_DETECTED: stack\.use: \[rust\].*Cargo\.toml/
        );
        assert.match(undetectedStackDetail(error) ?? '', /Cargo\.toml/);
      }
      assert.equal(undetectedStackDetail(new Error('unrelated')), null);
    });
  });

  it('stack.use narrows node out even though package.json is present', () => {
    withRepo({ 'package.json': '{}', 'go.mod': 'module example.com/x\n\ngo 1.22\n' }, (dir) => {
      const result = detectRepoStack(dir, { use: ['golang'] });
      assert.deepEqual(result.stacks, ['golang']);
      assert.equal(result.source, 'config:stack.use');
    });
  });

  it('is deterministic across repeated calls on the same root', () => {
    withRepo({ 'package.json': '{}' }, (dir) => {
      const first = detectRepoStack(dir, null);
      const second = detectRepoStack(dir, null);
      assert.deepEqual(first.stacks, second.stacks);
      assert.equal(first.source, second.source);
    });
  });
});

describe('D-64 stack priority', () => {
  it('declares swift > golang > rust > node > anystack and applies it to a synthetic set', () => {
    assert.deepEqual(DEFAULT_STACK_PRIORITY, ['swift', 'golang', 'rust', 'node', 'anystack']);
    assert.deepEqual(orderDetectedStacks(['node', 'anystack', 'rust', 'swift', 'golang']), [
      'swift',
      'golang',
      'rust',
      'node',
      'anystack',
    ]);
  });

  it('never assigns an absent stack from stack.use', () => {
    assert.deepEqual(orderDetectedStacks(['node', 'golang'], ['swift', 'node']), ['node']);
  });
});

describe('UV-07 target stack detection', () => {
  it('orders actual detected presets and never adds an absent stack', () => {
    withRepo({ 'package.json': '{}', 'go.mod': 'module example.com/x\n\ngo 1.22\n' }, (dir) => {
      assert.deepEqual(
        detectTargetStacks(dir, { use: ['swift', 'node', 'golang'] }).map(
          (entry) => entry.plugin.id
        ),
        ['node', 'golang']
      );
    });
  });

  it('uses blocked target anystack rather than the legacy node bootstrap on markerless roots', () => {
    withRepo({}, (dir) => {
      assert.deepEqual(
        detectTargetStacks(dir, null).map((entry) => entry.plugin.id),
        ['anystack']
      );
    });
  });
});
