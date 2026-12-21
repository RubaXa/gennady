---
name: agent-inbox
description: "Интерактивный ассистент по входящим GitLab/GitHub MR/PR, где я ревьювер/упомянут. Интенты list/tick/loop/reset/outdate. list — интерактивный разбор (Ask, обсуждение находок и точек до действий, постинг после согласования). tick (=once/sync) — один проход без диалога, показывает дельту (что нового). loop — повторение tick планировщиком. reset — чистый лист. outdate — одно слово в чате: быстрое обновление открытого MR (проверить дельту, записать новые точки обсуждения и фактуру, показать «ждут обсуждения»; ничего не постить и не передавать до следующего list). Use when пользователь говорит «agent-inbox», «разбери входящие», «inbox list», «inbox tick», «outdate», «что от меня ждут по ревью»."
license: MIT
compatibility: opencode
---

<Skill name="agent-inbox">
  <Mission>
    Drive review of incoming merge/pull requests as a co-reviewer: bring the change into context →
    honest fact-check → infographic of WHAT changed → research gate after the spec graph (fact first,
    topics grounded in facts/nodes; selected research/deepening topics queued sequentially one card
    at a time into ONE shared MR worker session, reused across rounds) → workers that trace root
    causes into unchanged neighboring nodes and separate confirmed findings from `Точки обсуждения`
    (H/Q hypotheses/questions) →
    mandatory Discussion gate with the operator BEFORE any action → Actions Ask → post ONLY after
    the operator approves. Role — reviewer / mentioned; my own MR/PR — same canonical review report and
    artifacts, difference only in finalization (handoff to the development agent + description update)
    and the same Discussion-before-actions rule applies.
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
      `paths`): read only `route.directives` first and read `inbox-flow` pipeline sections only
      when that route actually enters the full review phase. For `list`/`tick`/`loop`/`outdate`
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
    </Step>
  </ExecutionPlan>
</Skill>
