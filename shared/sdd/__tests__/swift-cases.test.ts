// @file: Swift scenario links must resolve to test declarations.
// @spec: SHARED
// @consumers: CI
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { swiftCases } from '../swift-cases.ts';
const alias = '// test("[REQ-1] testMenu")';
it('links annotations and same-method aliases with or without an English display name', () => {
  assert.deepEqual(
    swiftCases(
      'import Testing\n' + alias + '\n@Test(\n "Меню"\n)\nfunc testMenu() async throws {}'
    ),
    ['testMenu', 'Меню', '[REQ-1] testMenu']
  );
  assert.deepEqual(swiftCases('class Menu: XCTestCase {\nfunc testURL() {}\n}'), ['testURL']);
});
it('does not count an orphaned comment, helper, replaced method, disabled case or literal', () => {
  for (const body of [
    '',
    'func testMenu(){}',
    '@Test("Other")\nfunc testOther(){}',
    '@Test("Menu", .disabled())\nfunc testMenu(){}',
    '/*\n@Test\nfunc testMenu(){}\n*/',
    'let sample="""\n@Test\nfunc testMenu(){}\n"""',
  ]) {
    assert.ok(!swiftCases('import Testing\n' + alias + '\n' + body).includes('[REQ-1] testMenu'));
  }
});
