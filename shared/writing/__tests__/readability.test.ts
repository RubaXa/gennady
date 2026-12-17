// @file: Unit tests for deterministic readability checker (GitLab comment + chat surface).
// @consumers: N/A
// @tasks: N/A

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { checkReadability } from '../readability.ts';

const GOOD_COMMENT = `🤖 **I1 🟠 Важно · Старый оригинал остаётся после замены вложения**

**Что не так:** после замены вложения под закреплением показывается старый оригинал.

**Как воспроизвести:**
\`\`\`ts
pin(attachment);
replaceAttachment(sameRemoteId);
expect(visibleOriginal()).toBe(newOriginal);
\`\`\`

\`\`\`mermaid
flowchart LR
  A["замена вложения"]:::ok --> B["старый оригинал"]:::break
  classDef ok fill:#dafbe1,stroke:#2da44e,color:#1f2328
  classDef break fill:#ffebe9,stroke:#cf222e,color:#1f2328
\`\`\`

**Ожидаемо:** показывается новый оригинал.

<details><summary>Детали и проверка</summary>
- Путь: src/components/widget.svelte:721 → src/stores/attachment.store.ts:133.
- Тесты не проверяют этот сценарий (no-test).
</details>`;

describe('checkReadability', () => {
  it('accepts a concise comment with one repro snippet, one diagram and folded details', () => {
    const r = checkReadability(GOOD_COMMENT, { surface: 'gitlab' });
    assert.strictEqual(r.ok, true, JSON.stringify(r.issues));
    assert.strictEqual(r.metrics.rawLocations, 0);
    assert.strictEqual(r.metrics.internalTokens, 0);
    assert.strictEqual(r.metrics.diagramBlocks, 1);
  });

  it('rejects walls: raw file:line, internal jargon, pipe-chain and long lines in visible text', () => {
    const bad = `🤖 **CF1 🟡 minor · @purpose содержит rationale** — src/foo.ts:60
**цепочка:** a.ts:1 → b.ts:2 → c.ts:3 | триггер: правка | контрпроверка: нет | вердикт: proven
**Что не так:** по AX_CONTRACT_BUDGET это плохо.
**Почему тесты не поймали:** no-test, untestable-at-this-level. Очень длинная строка без переносов, которая не помещается в экран и должна ломаться на короткие абзацы.`;
    const r = checkReadability(bad, { surface: 'gitlab' });
    assert.strictEqual(r.ok, false);
    const codes = new Set(r.issues.map((i) => i.code));
    for (const code of ['raw-location', 'internal-jargon', 'chain-wall', 'line-too-long']) {
      assert.ok(codes.has(code), `expected ${code}, got ${[...codes].join(',')}`);
    }
  });

  it('allows clickable markdown links to code/specs in visible text', () => {
    const r = checkReadability(
      '🤖 **I1 · Проблема**\n\nСм. [код](https://gitlab.example.com/src/foo.ts#L60).',
      { surface: 'gitlab' }
    );
    assert.strictEqual(r.ok, true, JSON.stringify(r.issues));
  });

  it('rejects unclosed details and too many visible diagrams', () => {
    const bad = `<details><summary>x</summary> proof\n\n\`\`\`mermaid\nflowchart LR\n A --> B\n\`\`\`\n\`\`\`mermaid\nflowchart LR\n B --> C\n\`\`\``;
    const r = checkReadability(bad, { surface: 'chat' });
    assert.ok(r.issues.some((i) => i.code === 'details-unclosed'));
    assert.ok(r.issues.some((i) => i.code === 'too-many-diagrams'));
  });
});
