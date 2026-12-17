// @file: Unit tests for checkSpecMermaid — real mermaid-parser validation of ```mermaid blocks.
// @consumers: mermaid-check
// @tasks: N/A

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { checkSpecMermaid } from '../mermaid-check.ts';

describe('checkSpecMermaid', () => {
  it('no mermaid block → no findings (parser never loads)', async () => {
    assert.deepStrictEqual(await checkSpecMermaid('s.md', '# Title\nno diagram here'), []);
  });

  it('a valid mermaid diagram → no findings', async () => {
    const md = '```mermaid\nflowchart LR\n  A --> B\n```';
    assert.deepStrictEqual(await checkSpecMermaid('s.md', md), []);
  });

  it('an invalid mermaid diagram → SDD_DIAGRAM_INVALID (error)', async () => {
    const md = '```mermaid\nnotadiagram totally bogus\n```';
    const findings = await checkSpecMermaid('s.md', md);
    const f = findings.find((x) => x.code === 'SDD_DIAGRAM_INVALID');
    assert.ok(f, 'expected SDD_DIAGRAM_INVALID');
    assert.strictEqual(f?.severity, 'error');
  });

  it('classDef without explicit color → SDD_DIAGRAM_COLOR', async () => {
    const md =
      '```mermaid\nflowchart LR\n  A:::ok --> B\n  classDef ok fill:#dafbe1,stroke:#2da44e\n```';
    const findings = await checkSpecMermaid('s.md', md);
    assert.ok(findings.some((x) => x.code === 'SDD_DIAGRAM_COLOR'));
  });

  it('classDef with white text on light fill → contrast error; universal palette passes', async () => {
    const bad =
      '```mermaid\nflowchart LR\n  A:::ok --> B\n  classDef ok fill:#dafbe1,stroke:#2da44e,color:#ffffff\n```';
    const badFindings = await checkSpecMermaid('s.md', bad);
    assert.ok(
      badFindings.some((x) => x.code === 'SDD_DIAGRAM_COLOR' && /contrast/.test(x.message))
    );
    const ok =
      '```mermaid\nflowchart LR\n  A:::ok --> B\n  classDef ok fill:#dafbe1,stroke:#2da44e,color:#1f2328\n```';
    assert.deepStrictEqual(await checkSpecMermaid('s.md', ok), []);
  });
});
