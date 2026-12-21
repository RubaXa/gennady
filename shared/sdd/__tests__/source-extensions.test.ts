// @file: Shared source registry, test naming, and language evidence-level tests.
// @spec: SHARED
// @consumers: N/A

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isSddDeclaredArtifact,
  isSddSourceFile,
  isSddTestFile,
  sourceEvidenceLevel,
} from '../source-extensions.ts';

describe('SDD source extensions', () => {
  it('recognizes Swift production and test fixtures through one registry', () => {
    assert.strictEqual(isSddSourceFile('Sources/Foo.swift'), true);
    assert.strictEqual(isSddSourceFile('Tests/FooTests.swift'), true);
    assert.strictEqual(isSddTestFile('Sources/Foo.swift'), false);
    assert.strictEqual(isSddTestFile('Tests/FooTests.swift'), true);
  });

  it('recognizes Rust sources; only tests/, tests.rs and *_test(s).rs are test files by path', () => {
    assert.strictEqual(isSddSourceFile('crates/core/src/lib.rs'), true);
    assert.strictEqual(sourceEvidenceLevel('crates/core/src/lib.rs'), 'approximate');
    assert.strictEqual(isSddTestFile('crates/core/src/lib.rs'), false);
    assert.strictEqual(isSddTestFile('crates/core/src/latest.rs'), false);
    assert.strictEqual(isSddTestFile('crates/core/tests/doctor.rs'), true);
    assert.strictEqual(isSddTestFile('crates/core/src/doctor/tests.rs'), true);
    assert.strictEqual(isSddTestFile('crates/core/src/doctor_test.rs'), true);
    assert.strictEqual(isSddTestFile('crates/core/src/doctor_tests.rs'), true);
  });

  it('publishes exact evidence only for ts/tsx and approximate evidence for other languages', () => {
    assert.strictEqual(sourceEvidenceLevel('src/a.ts'), 'exact');
    assert.strictEqual(sourceEvidenceLevel('src/a.tsx'), 'exact');
    for (const path of ['src/a.js', 'src/a.go', 'src/a.swift', 'src/a.mm', 'src/a.kt']) {
      assert.strictEqual(sourceEvidenceLevel(path), 'approximate', path);
    }
    assert.strictEqual(sourceEvidenceLevel('README.md'), null);
  });

  it('treats lockfiles, shell scripts, Swift tooling and plain-text fixtures as declaration-only artifacts, never as source', () => {
    for (const path of [
      'xtask/tests/fixtures/purity-hardening/forbidden-dep/Cargo.lock',
      'xtask/tests/fixtures/purity-hardening/controls/crates/behavior-graph/src/data/sample.txt',
      'scripts/build-app.sh',
      'crates/shell-contract/scripts/generate-bindings.sh',
      'tray-app/demo/scripts/generate-bindings.sh',
      'tray-app/.swiftformat',
      'tray-app/Generated/WiseHubCore/wisehub_coreFFI.modulemap',
    ])
      assert.strictEqual(isSddDeclaredArtifact(path), true, path);
    assert.strictEqual(isSddDeclaredArtifact('settings.env'), false);
    assert.strictEqual(isSddDeclaredArtifact('secret.bin'), false);
    // `.sh` stays declaration-only: it is not part of the source corpus and never requires a header.
    assert.strictEqual(isSddSourceFile('scripts/build-app.sh'), false);
    assert.strictEqual(isSddSourceFile('tray-app/.swiftformat'), false);
    assert.strictEqual(
      isSddSourceFile('tray-app/Generated/WiseHubCore/wisehub_coreFFI.modulemap'),
      false
    );
  });

  it('rejects unsupported lookalikes instead of inferring from basename substrings', () => {
    assert.strictEqual(isSddSourceFile('Foo.swift.md'), false);
    assert.strictEqual(isSddTestFile('Contest.swift'), false);
    assert.strictEqual(isSddTestFile('Testament.java'), false);
  });
});
