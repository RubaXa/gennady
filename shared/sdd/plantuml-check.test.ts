// @file: Tests for PlantUML extraction/encoding and render-check validation.
// @consumers: N/A
// @tasks: N/A

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  checkSpecPlantUml,
  encodePlantUml,
  extractPlantUmlBlocks,
  hasUnclosedPlantUmlBlock,
} from './plantuml-check.ts';

describe('plantuml-check', () => {
  it('extracts closed plantuml blocks and detects unclosed ones', () => {
    const md = '```plantuml\n@startuml\nA -> B\n@enduml\n```\n';
    assert.strictEqual(extractPlantUmlBlocks(md).length, 1);
    assert.strictEqual(hasUnclosedPlantUmlBlock(md), false);
    assert.strictEqual(hasUnclosedPlantUmlBlock('```plantuml\n@startuml\nA -> B\n'), true);
  });

  it('encodePlantUml produces a URL-safe segment', () => {
    const enc = encodePlantUml('@startuml\nAlice -> Bob: hi\n@enduml');
    assert.match(enc, /^[0-9A-Za-z_-]+$/);
  });

  it('render-checks blocks against an endpoint and rejects HTTP 400', async () => {
    let status = 200;
    const server = createServer((_req, res) => {
      res.writeHead(status, { 'content-type': 'image/svg+xml' });
      res.end('<svg/>');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const endpoint = `http://127.0.0.1:${port}/plantuml/svg`;
      const md = '```plantuml\n@startuml\nA -> B\n@enduml\n```\n';
      assert.deepStrictEqual(await checkSpecPlantUml('f.md', md, endpoint), []);
      status = 400;
      const errs = await checkSpecPlantUml('f.md', md, endpoint);
      assert.strictEqual(errs.length, 1);
      assert.match(errs[0]!.message, /plantuml diagram is invalid/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
