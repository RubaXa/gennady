// @file: Prove distinction between a linked test and a shared module.
// @spec: CLI-VERIFY
// @consumers: CI
import assert from 'node:assert/strict';
import { it } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { related } from '../related.ts';
it('finds code and tests from a spec but does not infer coverage from shared ownership', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-links-'));
  try {
    fs.mkdirSync(path.join(root, 'Tests'));
    const body = '// @spec: EXAMPLE\n';
    fs.writeFileSync(
      path.join(root, 'menu.spec.md'),
      '<!--SECTION:SPEC_ID-->\nEXAMPLE\n<!--/SECTION:SPEC_ID-->'
    );
    fs.writeFileSync(path.join(root, 'menu.swift'), body + '// @consumers: MenuTests');
    fs.writeFileSync(path.join(root, 'Tests/MenuTests.swift'), body);
    fs.writeFileSync(path.join(root, 'Tests/Other.swift'), body);
    fs.writeFileSync(
      path.join(root, 'build.sh'),
      '#!/bin/sh\n# @spec: EXAMPLE\n# @consumers: MenuTests\n'
    );
    const [shell] = related(root, ['build.sh']);
    assert.deepEqual(shell?.specifications, ['menu.spec.md']);
    assert.deepEqual(
      shell?.tests.map((t) => t.test),
      ['Tests/MenuTests.swift']
    );
    const [src, spec] = related(root, ['menu.swift', 'menu.spec.md']);
    assert.deepEqual(src?.specifications, ['menu.spec.md']);
    assert.deepEqual(
      src?.tests.map((t) => t.test),
      ['Tests/MenuTests.swift']
    );
    assert.deepEqual(src?.scenarios, []);
    assert.ok(spec?.moduleCandidates?.includes('menu.swift'));
    fs.unlinkSync(path.join(root, 'Tests/MenuTests.swift'));
    assert.deepEqual(related(root, ['menu.swift'])[0]?.tests, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
