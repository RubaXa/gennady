// @file: Unit tests for vcs-reply cluster posting — root discussion + detail replies.
// @consumers: N/A
// @tasks: N/A

import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { VcsCliContext } from '../../_shared/vcs-context-resolver.ts';

const resolveVcsContextTracker = mock.fn(
  async (_args: any): Promise<VcsCliContext> => ({
    provider: 'gitlab',
    host: 'gitlab.example.com',
    project: 'g/p',
    iid: 42,
    token: 'glpat-mock',
  })
);

mock.module('../../_shared/vcs-context-resolver.ts', {
  namedExports: { resolveVcsContext: resolveVcsContextTracker },
});

Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });

const origExit = process.exit;
process.exit = ((code?: number) => {
  return undefined as never;
}) as typeof process.exit;

const origStderrWrite = process.stderr.write.bind(process.stderr);
process.stderr.write = (() => true) as typeof process.stderr.write;
const origArgv = process.argv;
process.argv = ['node', 'gennady', 'vcs-reply', '--project=g/p', '--iid=42'];

const cmdModule = await import('../vcs-reply.cmd.ts');
const { main } = cmdModule;

process.stderr.write = origStderrWrite;
process.exit = origExit;
process.argv = origArgv;

type ClusterCtx = {
  createDiscussion: ReturnType<typeof mock.fn>;
  addNote: ReturnType<typeof mock.fn>;
  mockVcs: { MergeDiscussions: { createDiscussion: any; addNote: any; getAll: any } };
  vcsContext: VcsCliContext;
};

function makeCtx(): ClusterCtx {
  const createDiscussion = mock.fn(async () => ({ id: 'DISC-ROOT' }));
  const addNote = mock.fn(async () => ({}));
  const mockVcs = {
    MergeDiscussions: {
      createDiscussion,
      addNote,
      getAll: async () => [],
    },
    MergeRequests: { getChanges: async () => [{ path: 'foo.ts' }] },
  };
  const vcsContext: VcsCliContext = {
    provider: 'gitlab',
    host: 'gitlab.example.com',
    project: 'g/r',
    iid: 42,
    token: 'glpat-test',
  };
  return { createDiscussion, addNote, mockVcs, vcsContext };
}

describe('vcs-reply cluster', () => {
  it('creates root discussion and posts every detail reply into it', async () => {
    const ctx = makeCtx();
    const result = await main({
      project: 'g/r',
      iid: '42',
      vcsContext: ctx.vcsContext,
      vcs: ctx.mockVcs as any,
      stdinJsonArray: [
        {
          body: '🤖 Группа 1 — смысл кластера',
          position: {
            baseSha: 'b',
            startSha: 'b',
            headSha: 'h',
            newPath: 'foo.ts',
            newLine: 10,
          },
          replies: ['[F-01] деталь один', { body: '[F-02] деталь два' }],
        },
      ],
    });
    assert.strictEqual(result.ok, true, JSON.stringify(result));
    assert.strictEqual(result.sent, 3);
    assert.strictEqual(ctx.createDiscussion.mock.callCount(), 1);
    const created = ctx.createDiscussion.mock.calls[0]!.arguments[0] as any;
    assert.match(created.body, /^🤖 Группа 1/);
    assert.strictEqual(created.position.newPath, 'foo.ts');
    assert.strictEqual(ctx.addNote.mock.callCount(), 2);
    const firstReply = ctx.addNote.mock.calls[0]!.arguments[0] as any;
    assert.strictEqual(firstReply.discussionId, 'DISC-ROOT');
    assert.match(firstReply.body, /^🤖 \[F-01\]/);
    const secondReply = ctx.addNote.mock.calls[1]!.arguments[0] as any;
    assert.strictEqual(secondReply.discussionId, 'DISC-ROOT');
    assert.match(secondReply.body, /^🤖 \[F-02\]/);
  });

  it('rejects replies on an existing discussion', async () => {
    const ctx = makeCtx();
    const result = await main({
      project: 'g/r',
      iid: '42',
      vcsContext: ctx.vcsContext,
      vcs: ctx.mockVcs as any,
      stdinJsonArray: [{ discussionId: 'D1', body: 'reply', replies: ['detail'] }],
    });
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.error, 'INVALID_ARGS');
  });

  it('rejects cluster replies for a non-GitLab provider', async () => {
    const ctx = makeCtx();
    const githubCtx: VcsCliContext = { ...ctx.vcsContext, provider: 'github' };
    const result = await main({
      project: 'g/r',
      iid: '42',
      vcsContext: githubCtx,
      vcs: ctx.mockVcs as any,
      stdinJsonArray: [{ body: 'root', replies: ['detail'] }],
    });
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.error, 'INVALID_ARGS');
    assert.match(result.detail ?? '', /unsupported for provider/);
  });

  it('reports cluster root body missing instead of dropping the item', async () => {
    const ctx = makeCtx();
    const result = await main({
      project: 'g/r',
      iid: '42',
      vcsContext: ctx.vcsContext,
      vcs: ctx.mockVcs as any,
      stdinJsonArray: [{ body: '', replies: ['detail'] }],
    });
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.error, 'INVALID_ARGS');
    assert.match(result.detail ?? '', /cluster root body is required/);
  });

  it('rejects unreadable comment body before POST', async () => {
    const ctx = makeCtx();
    const result = await main({
      project: 'g/r',
      iid: '42',
      vcsContext: ctx.vcsContext,
      vcs: ctx.mockVcs as any,
      stdinJsonArray: [
        {
          body: '🤖 **CF1 🟡 minor · `@purpose` содержит rationale** — src/foo.ts:60\n**цепочка:** a.ts:1 → b.ts:2 | триггер: правка | контрпроверка: нет | вердикт: proven',
        },
      ],
    });
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.error, 'INVALID_ARGS');
    assert.match(result.detail ?? '', /readability\[/);
  });
});
