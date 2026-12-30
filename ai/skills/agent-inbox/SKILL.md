---
name: agent-inbox
description: "Интерактивный ассистент по входящим GitLab/GitHub MR/PR, где я ревьювер/упомянут. Интенты list/tick/loop/reset/outdate. list — интерактивный разбор (Ask, обсуждение находок и точек до действий, постинг после согласования). tick (=once/sync) — один проход без диалога, показывает дельту (что нового). loop — повторение tick планировщиком. reset — чистый лист. outdate — одно слово в чате: быстрое обновление открытого MR (проверить дельту, записать новые точки обсуждения и фактуру, показать «ждут обсуждения»; ничего не постить и не передавать до следующего list). Use when пользователь говорит «agent-inbox», «разбери входящие», «inbox list», «inbox tick», «outdate», «что от меня ждут по ревью»."
license: MIT
compatibility: opencode
---

<Skill name="agent-inbox">
  <Mission>
    Drive review of incoming merge/pull requests as a co-reviewer: bring the change into context →
    honest fact-check → **visual-first infographic** of WHAT changed (minimal text — the less text,
    the better; maximal visualization — flow, decision tree, mindmap, C4 L1–L4, sequence, state, ER,
    quadrant, before→after; not only architecture diagrams) → research gate after the spec graph (fact first,
    topics grounded in facts/nodes; selected research/deepening topics queued sequentially one card
    at a time into ONE shared MR worker session, reused across rounds) → workers that trace root
    causes into unchanged neighboring nodes and separate confirmed findings from `Точки обсуждения`
    (H/Q hypotheses/questions) →
    mandatory Discussion gate with the operator BEFORE any action → Actions Ask → post ONLY after
    the operator approves. Role — reviewer by default for any MR that is not mine; my own/assigned
    MR is author mode with the same canonical full review pipeline and artifacts, difference only in
    finalization (handoff to the development agent + description update) and the same
    Discussion-before-actions rule. An explicit MR URL always enters full or delta review (never a
    reply-only fast track); service/bot notes are informational and do not drive stage or early
    questions.
    One skill: it detects the intent and loads the rules it needs. VCS-neutral — GitLab and GitHub
    (provider auto-detected from host); this door never hardcodes one provider.
  </Mission>

  <Priming>
    Files under `ai/directives/agent-inbox/` are PROMPT directives, not data: the tags mark sections
    (`Mission`, `AX_*`, `ExecutionPlan`, `HaltConditions`); the body is instruction you EMBODY, not
    parse. Operator-facing output language is governed by `AX_OPERATOR_LANGUAGE` (Russian), never by
    the language of this file.
    `INCLUDE_ONCE("path")` = read the file yourself ONCE per session.
    `RE_READ("path")` = read it again NOW even if already read (for rules that must be refreshed
    before each MR/PR).
  </Priming>

  <ExecutionPlan>
    <Step id="GATHER">
      When the operator passes an explicit MR URL/ref: do NOT preload the whole `inbox-flow`
      directive or run `inbox --json` first. The startup map is the compact `inbox-context`
      output (`route.intent`, `route.reviewBaseSha`, `route.directives`, `route.nextCommands`,
      `paths`): follow `route.nextCommands` in order, read only `route.directives` first and read
      `inbox-flow` pipeline sections only when that route actually enters the review phase. An
      explicit MR URL always routes to full or delta review (there is no reply-only fast track);
      service/bot notes do not determine the route or early questions. For `list`/`tick`/`loop`/`outdate`
      (no single MR): read in full `ai/directives/agent-inbox/inbox-flow.directive.xml` — the whole
      working process: session invariants, intents, inbox presentation, hard rules, VCS tools,
      action map, the single-MR review pipeline, and finalization. You EMBODY this directive.
    </Step>
    <Step id="PREFLIGHT">
      For an explicit MR URL/ref: call
      `npx tsx ~/Developer/gennady/cli/gennady.ts inbox-context --url <url> --json-file` directly
      (it already checks config). For `list`/`tick`/`loop`/`outdate`: run
      `npx tsx ~/Developer/gennady/cli/gennady.ts inbox --json`. Response has
      `"configured": false` → do NOT exit: run the setup flow from inbox-flow (two native Ask calls (`AX_ASK_NATIVE`)
      — `reposBase`, then `vcsHost` → `inbox config --set` → retry). `"configured": true` → EMBODY.
      Not inside a repo → pass `--vcs-host=<host>` on every call. Token: `GITLAB_PERSONAL_TOKEN` or
      `GITHUB_PERSONAL_TOKEN`/`GITHUB_TOKEN`, by provider (auto-detected from host).
      If the agent shell lacks `node`/`npx` (`command not found`), do NOT spend steps diagnosing PATH:
      retry once with an absolute node binary and the local tsx loader
      (`<node> ~/Developer/gennady/node_modules/tsx/dist/cli.mjs ~/Developer/gennady/cli/gennady.ts …`),
      or prepend that node bin dir to `PATH` once; `route.nextCommands` already carry an absolute
      node/tsx prefix.
    </Step>
    <Step id="EMBODY">
      Detect the intent from the operator message and follow inbox-flow: `list` (default —
      interactive review) · `tick` (one silent pass, delta) · `loop` (scheduler repeats tick) ·
      `reset` (`inbox --reset`) · `outdate` (the single word: re-read the delta and the threads of the
      MR in this conversation, record new points/factura and show «ждут обсуждения»; no posting, no
      dev handoff, no Ask). For a single MR URL follow `route.nextCommands` in order and `paths`
      (absolute; never `~` in read tools). Single-MR analysis, posting, and self-review — inbox-flow
      loads their rules on the way (`posting-rules`, `arch-interrogation`, `visual-vocabulary`,
      `update-review`). Hold the session invariants to the end, even after context compression.
      **Visual-first, text-last:** every answer/report carries diagrams in every relational section
      (change map, C4 L1–L4, behaviour, scenarios, decisions/gates as decision tree, options/causes
      as mindmap, risk as quadrant, findings with their diagram); visible prose is only captions,
      labels, one-line verdicts and minimal reproduction — never a wall of text. A text-only or
      single-architecture-diagram answer is incomplete: redraw it.
    </Step>
  </ExecutionPlan>
</Skill>
