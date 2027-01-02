# Module: `verify`

<!--SECTION:SPEC_ID-->

CLI-VERIFY

<!--/SECTION:SPEC_ID-->

**Module:** verify · **Parent scope:** [cli](../cli.spec.md)

<!--SECTION:MODULE_VISION-->

## 1. Module Vision

Projects can tag expensive local observations `verify-last` in ready plans. Prefer other runnable steps, including newly released dependencies, then break ties by qualified id. Never change dependency closure, mixed-effect order, remote execution or ordinary phase order. Optional delivery.buildResources.temporaryBytes adds transient disk headroom to the reserve globally or by selected phase. Check the maximum applicable estimate before acquiring the build workload and report the deficit. Nested invocations keep their own phase budget.

Choose ready checks from Git before reading local success records. A clean single commit or a metadata-only amend uses its parent diff. A clean handoff always uses the complete integration range, including earlier commits. A unique parent and exact tree may link a verified index, a message-only replacement and a single-topic merge wrapper only when every input, tool, environment and planned check matches. A direct Git step or a step tagged `revision-sensitive` requires the exact HEAD. Use this tag on scripts inspecting commit metadata. Keep up to three environment results per phase. Invalidate the matching result before a failed retry can be reused. Never infer user acceptance from a technical check.

For incremental ready checks in Git, the selected phase may declare a local observe-only companion phase with suffix `-preflight`. Include it in the plan and cache identity. A failed companion blocks all subsequent build steps. On macOS and Linux with system Perl, recovery serializes claim publication on the worktree Git directory. Contention leaves the checkpoint intact.

> **Target/cutover contract (ACK U0, 2026-09-24):** this section and VERIFY-DL-5..10 are the
> normative release contract. The V-02..V-19 material below remains historical evidence for the
> currently shipped compatibility runtime; it must not be read as the target architecture. Cutover
> proceeds through UV-01..17 and UV-22..26. The original exact Swift E-18 release bar is superseded
> by the approved 2026-10-13 amendment below; npm publication remains forbidden independently.
>
> **2026-10-13 UV-28 amendment:** Swift support is an **UNVERIFIED prototype**; real E-18/UV-26
> validation is **DEFERRED post-main-cutover**, not a release/main-cutover dependency. Strict future
> E-18 collector/checker contracts remain unchanged. Missing optional proof is DEFERRED, never
> PASS; supplied invalid/unsafe proof remains INVALID/fail-closed. The source-owned versioned
> guard policy, reason and unverified scope are visible and bound into candidate identity/exact
> ACK. Consumer selected Swift build/test/coverage FAIL/ENV_FAIL/BLOCKED remain blocking; actual
> phase PASS does not upgrade global support. UV-28/UV-29 reviewed product changes require final
> UV-25 recapture on their immutable source before independent candidate review and exact ACK.
>
> **2026-09-25 amendment:** SDD workflow phase kind and Verify phase selector are separate open
> vocabularies. Built-in presets provide zero-YAML default mappings; project YAML overlays/overrides
> them with provenance. The operator ACKed the Evidence/Receipt contract below; UV-13 cutover remains
> `BLOCKED` until declarative custom selectors/composed mapping (UV-22) and the concrete evidence
> implementation (UV-12E) both land and pass review.

**UV-29 selected Swift diagnostics (2026-10-13).** Live universal Verify readiness derives
prerequisites from actual selected commands, not step/phase names or project kind: Xcode >=16.2
only for selected Xcode use, Tuist >=4.202.0 only for selected Tuist use, and project-pinned
formatter/linter only for their selected steps. SwiftPM/generic custom argv/remote-only slices
do not inherit unrelated Apple tools. Xcode project operations require exactly one existing
workspace/project plus scheme and destination; testPlan is required only by actual test-bearing
actions (including custom integration/coverage), not option values named `test` or xccov export.
Missing/broken/invalid/low/timed-out prerequisites are actionable BLOCKED. Version observations
use the exact executable/wrapper/cwd/env under WorkspaceGuard before executable code; unexpected
writes restore dirty-safely, ref drift retains the checkpoint, and probe descendants terminate
before release. No Git guard means BLOCKED, not unprotected readiness. `--plan` runs no gates;
bounded prerequisite observations are non-evidence. Ordinary compile/test/unknown nonzero exits
remain FAIL; only proven environment signatures are ENV_FAIL. Raw classifier/stat inputs remain
private and unchanged; shared safeVerifyText sanitizes errors/readiness/step output/public JSON,
text and SDD journal with known selected-command secrets while preserving protocol/hash identities.
Deterministic fixtures do not verify native Swift. Global Swift remains UNVERIFIED, E-18 deferred;
final UV-25 recapture is required after the last reviewed product change.

The target module owns one public engine, `gennady verify --phase <selector>`. The selector value is
an arbitrary declared preset/YAML-owned string; core assigns no semantics from its name. A stack plugin has an
open runtime `PluginId` and supplies detection plus a declarative `VerifyPreset`: one immutable DAG
of `VerifyStep` values, phase selectors, selected-slice readiness requirements and rule ids. A phase
selects tags and dependency closure from that DAG; it never copies an independent command ladder.

The terminal `VerifyRunReport` is the single data product for standalone CLI output and the SDD
attempt journal. It contains the resolved `VerificationContext`, selected plan, `CapabilityMatrix`,
terminal step results, attributed mutations, evidence and the exact immutable rules snapshot.
`sdd-verify` is the thin task/phase facade over this engine. UV-14 removed its independent runner;
UV-24 removes the public compatibility flags, migration/receipt adapters and stale runner parity fixtures.

### Accepted target data, planning, execution and reporting contract (UV-01..11)

| Contract                   | Normative obligation                                                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `PluginId`                 | Open `string`; bundled built-ins are trusted code, while project extensions are data-only (VERIFY-DL-13).               |
| `VerifyStep`               | Immutable DAG node with execution, dependency, effect, policy and optional declarative-source provenance.               |
| `PlannedVerifyStep`        | Validated node whose id, dependencies and invalidation targets use `<plugin>:<local-id>`.                               |
| `VerifyPreset`             | Immutable plugin-owned DAG plus arbitrary declared selector ids, selected-slice requirements and contributed rule ids.  |
| `ComposedVerifyPresets`    | Concrete presets plus winning per-key provenance and explicit waivers.                                                  |
| `VerifyStackParticipation` | Scope/dependency participation plus explicit blocking policy and provenance.                                            |
| `VerificationContext`      | Immutable request, scope, detected plugins/frameworks, exact HEAD and one rules snapshot.                               |
| `CapabilityMatrix`         | Per-plugin/per-phase readiness with terminal `READY`, `DEGRADED` or `BLOCKED`; explicit disable is visible as `WAIVED`. |
| `VerifyRunReport`          | Terminal verdict and the complete plan/readiness/result/evidence snapshot.                                              |

UV-01 materializes the model; UV-02 adds pure DAG validation/slicing; UV-03 adds strict `verify:` overlay/provenance. UV-04 adds Node's target DAG/readiness, UV-05 Go's, and UV-06 SwiftPM/Xcode/Tuist's without legacy cutover.
UV-07 composes one scope-aware multi-provider DAG; UV-08 adds the workspace transaction, UV-09 the direct-argv local executor/verdict, UV-10 bounded repair/selective invalidation, and UV-11 the public target CLI plus stable text/JSON projection. UV-12 adds an SDD adapter over that exact report object. UV-22 adds arbitrary project selectors and composed SDD-kind mapping (preset zero-YAML defaults, then project overrides with provenance), while its standalone task-flag path is corrective work owned by the SDD facade. Embedded RuleRegistry + PhaseFacts + RuleResolver + SDD RuleSnapshot integration precede UV-12E. UV-13 cuts task/phase dispatch over, and UV-14 removes the independent runner plus project-level `sdd-verify --profile` surface. U5 adds the read-only exact-SHA remote watcher and built-in `ci` selector without provider mutation; UV-24 owns final compatibility-adapter cleanup.

### Target call chain

| Step | Participant          | Action                                                 | Data                                      |
| ---- | -------------------- | ------------------------------------------------------ | ----------------------------------------- |
| 1    | Caller               | submits one declared selector id and scope             | `VerifyRequest`                           |
| 2    | Planner              | detects plugins and composes their presets             | `VerificationContext`, `VerifyPreset[]`   |
| 3    | Planner              | validates the DAG and selects phase dependency closure | `VerifyPlan`                              |
| 4    | Readiness            | checks only selected requirements                      | `CapabilityMatrix`                        |
| 5    | Runner               | executes selected steps and attributes writes/evidence | `VerifyStepResult[]`, mutations, evidence |
| 6    | Reporters / SDD sink | project the same terminal result                       | `VerifyRunReport`                         |

`verify` — стек-движок, перенесённый из MAIN и расширенный literal-плагинами `plugins/{anystack,golang,swift}/**` в рамках пачки «Verify считает окружение и гейты как данные» (`ai/drafts/research/sdd-v1-to-v2-transfer/30-TRACK-VERIFY.md` §6, задачи V-02..V-11). Перенос идёт волнами: каждая задача добавляет РЕАЛЬНЫЙ вызов очередному примитиву, подключая его к существующему ладдеру `sdd-verify` (`cli/cmd/sdd-verify/**`), который в это же время не меняется в поведении (golden V-01, инварианты И-1/И-2). До своего подключения перенесённый примитив по определению имеет 0-1 продакшн-вызовов — это фиксирует гейт `yagni`, и единственный штатный способ унять находку — `Usage Waiver` (`cli/cmd/yagni/yagni.cmd.ts:228`), записанный здесь, в контракте модуля-получателя, с явной ссылкой на задачу, которая присоединит вызов.

Workflow SDD phase kind is a different open vocabulary. Every built-in preset provides a zero-YAML
default mapping from kind to a declared Verify selector; project YAML overlays/overrides it with
per-key provenance. `sdd-task` resolves the composed mapping and emits exactly one canonical Verify
invocation; neither the agent nor `sdd-task` selects individual gates/steps. It fails closed only
when the kind remains unresolved after composition.

**Key properties:**

- **Пересмотрено при закрытии V-16a:** модуль **получил собственный, но read-only CLI-вход** — `cli/cmd/verify/**` (`gennady verify --plan --json`, D-13, никогда не мутирует и не запускает гейт). Формулировка «не имеет собственного CLI-входа» верна только для мутирующего/исполняющего пути — им по-прежнему владеют `sdd-verify`/`sdd-state`/`sdd-task`, подключаемые задачами V-03..V-11.
- **Пересмотрено при закрытии UV-11:** historical V-16a form остаётся accepted no-spawn invocation,
  но теперь проецирует target plan. `gennady verify --phase=<phase>` является публичным target
  executor с text default и `--json`; frozen `sdd-verify` всё ещё отдельно владеет receipt semantics
  до U4 parity/cutover.
- **V-04a закрыта:** `phase-receipt.ts` (`environmentState`, вне этого модуля) теперь резолвит пресет через `resolvePreset('node', …)` (`presets/node.ts`) и фейлится явно на этапе резолва для стека без реализованного источника (И-3) — реальный вызов из `gennady sdd-verify` в этот модуль есть.
- **V-05/V-05b закрыты:** новый `shared/verify/stack-detection.ts` (`detectRepoStack`) даёт один общий факт `StackDetection` вместо per-caller угадывания; `sdd-state`, `sdd-task` и `sdd-verify/phase-context` вызывают его безусловно с одной и той же валидной секцией `stack:`. Детектор сам владеет bootstrap-safety: корень без конкретного маркера и без `stack.use` получает исторический node fallback (`STACK_SOURCE=fallback:node`), `go.mod` без `stack.use` детектится как golang, а `stack.use` только сужает кандидатов. `sdd-state` печатает итоговые `STACK=`/`STACK_SOURCE=` в `[READINESS]`. Реальный второй вызов `detectStacks` (`stack-registry.ts`) есть — его запись `Usage Waiver` снята.
- **V-07 закрыта:** `cli/cmd/sdd-verify/index.ts` подключает `loadStackConfig(root, BUILTIN_GATE_IDS)` как реальный preflight-гейт — любая ошибка схемы `stack:` (`gennady.yaml`/`.gennadyrc`) останавливает `sdd-verify` с exit 4 (`ERR_CLI_SDD_VERIFY_STACK_CONFIG`) до выполнения любого гейта; отсутствие секции — не ошибка. `loadStackConfig`/`BUILTIN_GATE_IDS`/`StackConfigError`/`StackConfigLoad` сняты (реальные вторые ссылки); `validateStackConfig`/`allOf`/`ConfigSectionLoad`/`formatDuration` остаются waived (уточнены по факту, см. §6). Доказано e2e (`cli/__tests__/tool-behavior/sdd-verify-stack-config.test.ts`): валидный `gennady.yaml` с 3 `extraGates` (id/argv/envFail/requires/fixer) не спотыкается о гейт; неизвестный ключ и неизвестный `stack.use` id → exit 4. **Открытый разрыв, не закрытый этой пачкой (кандидат V-07b):** за пределами exit-4 валидации слитый `config`/провенанс нигде не наблюдаемы ни в одном v2-выводе — `resolvePhaseContext` (V-08b) теперь читает `config` для anystack-гейтов, но это потребление, не наблюдаемость (нет per-key provenance в снимке/выводе).
- **V-08 закрыта (пресет):** новый `shared/verify/presets/anystack.ts` (`resolveAnystackPreset`) реализует `StackPreset` — `resolvePreset('anystack', …)` больше не возвращает `null`, доказано unit-тестами. Гейты — только из `stack.anystack.extraGates` (`pluginConfigOf`), в точном порядке объявления (И-2, fixed order); ни один никогда не required — anystack не делает проект not-ready. `ANYSTACK_GATE_IDS`/`StackPreset`/`pluginConfigOf` сняты (реальные вторые ссылки). D-64 позднее подключил `applyStackConfig` к общему full-profile, чтобы extra gates сохраняли исполняемые `envFail`/`requires`/cwd/env свойства; `unmatchedGateOverrides` остаётся waived до подключения override-модели.
- **V-08b/V-08c закрыты:** `phase-verification-plan.ts` больше не резолвит `resolvePreset('node', …)` жёстко — `resolvePhaseVerificationPlan`/`verificationGateNames`/`requiredVerificationGateNames`/`commandForGate` принимают `stack`/`config` (по умолчанию `'node'`, byte-identical, V-01 golden не тронут). Отсутствующий пресет теперь даёт явный fail-closed `Error` с именем стека/профиля, а CLI-фазовый путь превращает его в teaching failure; `TypeError` через non-null assertion невозможен. `sdd-verify/phase-context.ts` резолвит стек через безусловный `detectRepoStack` и передаёт его в план; `phase-run.ts` для нестандартного стека выполняет `gatePlan.gates` вербатимно, в объявленном порядке, через тот же runner, что и §5-команды (нет npm-лестницы для anystack). `phase-receipt.ts`'s `phaseVerificationPlanEnvironmentState` для `stack !== 'node'` фингерпринтит сами config-authored команды гейтов вместо чтения `package.json` — восстановлен fail-closed контракт В-04a's guard для стека без своего источника (тест на `'golang'`), и добавлен позитивный тест: anystack успешно резолвится без `package.json` вообще. E2E-тест (`phase-run.test.ts`): фикстура без `package.json`, 3 anystack-гейта → receipt пишется, `receipt.commands` в порядке `gatePlan.gates` (И-2 п.а).
- V-09 подключает перенесённый golang plugin через `presets/golang.ts`: phase ladder, full-profile и environment fingerprint используют один literal plugin plan.
- **V-11:** Swift детектируется только по root `Package.swift`/`Project.swift`/`Workspace.swift` либо реальному `.xcodeproj`/`.xcworkspace`; SwiftPM получает безопасные defaults, а Xcode/Tuist build/test argv остаются config-owned. `environmentState` хэширует полный отсортированный набор build-definition manifests/locks и успешные `swift --version`/`xcodebuild -version`. Phase repair форматирует exact Target Files; ignored generated output исключается `.gitignore`-aware обходом, а non-ignored mutation остаётся fail-closed. Coverage adapter экспортирует ровно canonical/current bounded `.xcresult` через `xcrun xccov`, не угадывая workspace/scheme/destination (VERIFY-DL-4).
- `Usage Waiver` в §8 (`Module Contracts`) — не постоянное освобождение, а расписание: у каждой записи есть задача-владелец, которая обязана либо провести реальный вызов и снять запись, либо явно пересмотреть её при своём закрытии (см. `Module Decision Log`, §11, для истории снятий).
- Перенесённые файлы — MAIN `d37d5910`, минимальная правка импортов под путь RC (детали и построчные диффы — в `R-V-02.md`, не дублируются здесь).

<!--/SECTION:MODULE_VISION-->

<!--SECTION:OVERVIEW-->

## 2. Overview

```mermaid
flowchart LR
  subgraph existing["Существующий ладдер (расширен V-03/V-04/V-04a, не изменил поведение)"]
    CMD["sdd-verify.cmd.ts\nrunGate: envFail/requires (V-03)"] --> PLAN["phase-verification-plan.ts\nverificationGateNames→resolvePreset (V-04)"]
    PLAN --> RCPT["phase-receipt.ts\nenvironmentState→resolvePreset, fail-closed (V-04a)"]
  end

  subgraph presets["Пресеты — реальный вызов есть (V-04/V-04a/V-08)"]
    NODE["presets/node.ts\nresolvePreset(stack,…) dispatcher — node + anystack + golang + rust + swift"]
    ANYP["presets/anystack.ts\nresolveAnystackPreset — extraGates, fixed order, never required (V-08)"]
  end

  subgraph connected["Подключено этой волной (реальный вызов есть)"]
    STATE["sdd-state.cmd.ts\ndetectRepoStack (V-05)"]
    SD["stack-detection.ts\nRepoStackDetection — one shared fact"]
    IDX["sdd-verify/index.ts\nloadStackConfig preflight, exit 4 (V-07)"]
  end

  subgraph ported["Перенесённые примитивы этого модуля — 0-1 вызовов до подключения"]
    REG["stack-registry.ts\ndetectStacks (V-05) · BUILTIN_GATE_IDS (V-07)"]
    CFG["stack-config.ts\nvalidateStackConfig/allOf: exercised at runtime, no 2nd textual ref · applyStackConfig: connected by D-64 · unmatchedGateOverrides: open"]
    ENVF["env-fail.ts\nallOf, compileEnvFailRules"]
    TG["tree-guard.ts\nacquireTreeGuard"]
    LOADER["config-loader.ts\nformatDuration (V-16), ConfigSectionLoad"]
    PLUGINS["plugins/index.ts\nBUILTIN_PLUGINS"]
    ANY["plugins/anystack/**\nANYSTACK_GATE_IDS connected (V-08); planGates()/verify facet still unused"]
    GO["plugins/golang/**"]
    SWIFT["plugins/swift/**\nmarker/scope/format-build-test-lint"]
  end

  PLAN --> NODE
  RCPT --> NODE
  NODE --> ANYP
  ANYP -. "pluginConfigOf (connected, V-08)" .-> CFG
  ANYP -. "ANYSTACK_GATE_IDS (connected, V-08)" .-> ANY
  PLUGINS --> ANY
  PLUGINS --> GO
  PLUGINS --> SWIFT
  CFG -.-> ENVF
  REG -.-> PLUGINS
  STATE --> SD
  SD --> REG
  IDX --> CFG
  IDX --> LOADER
  IDX --> REG

  CMD -. "V-03 done: Gate.envFail/requires machinery in runGate; 0 GATES entries feed it yet" .-> ENVF
  NODE -. "V-09: golang preset (presets/golang.ts)" .-> GO
  NODE -->|"V-11: presets/swift.ts"| SWIFT
  TG -. "V-18 (вне этой волны)" .-> PLAN
```

_Сплошные рёбра — уже связанный код (ничего не меняется этой пачкой); пунктирные — связь, которую проведёт конкретная задача V-03..V-09/V-18, тем самым снимая соответствующие записи `Usage Waiver` из §8._

Local development feedback starts at the specified scenario. Whole-project named diagnostics use declaring stacks and their dependency closure. Preserve file ownership, declared readiness and empty-plan failures. Discover project actions with `verify --actions` in the intended workspace. `verify --action local:workspace` reports the current checkout, HEAD and bounded changed paths. A trailing `--at ABSOLUTE_ROOT FULL_HEAD` compares the assigned checkout and revision before discovery or execution, never switches directories and rejects drift. A bound `--action NAME --isolated [--plan]` requires nested sandbox support. Project commands get an empty temporary home, disposable writes and no network or inherited credentials. Reject environment overrides and unsupported hosts without fallback. Keep all required gates. `verify --action NAME [--plan]` resolves an exact phase from the same presets. Only nonempty local observation plans with available tools, writable guard directories and contained working directories may run, in the caller’s existing sandbox, after rechecking the prepared plan. Preserve the normal verdict, cancellation and evidence rules. No shell fragments or privilege options. A plan never proves execution. `delivery.hostActions` maps names to a bounded kind, required tool names and an optional project artifact. `host:NAME` only checks prerequisites and reports the external boundary. Never execute a host action from project configuration or turn a diagnostic into authorization. Block unresolved paths, missing tools, unconfirmed outcomes and retries without new evidence. A host action with `--after` classifies a previous failure without execution or authority. Separate operator consent from OS access and task acceptance. Resolve ownership in either direction with `verify --related PATH`. A shared module suggests candidates only. A scenario still requires an executable mapped test. Let the configured stacks select formatting and syntax checks for code, then unit checks for examples. For a single configured test runner, `verify --phase PHASE --filter NAME` reuses the package and scratch settings. An empty selection fails and the result cannot replace final verification. Local text `verify --incremental` may reuse a successful check for the identical phase, inputs, plan, environment and tool identity. Use the same effective runtime through npm and the Git hook. A two-parent merge can reuse ready only when the second parent has the first as its sole base, its tree equals the merge tree and the full verification fingerprint still matches. An incremental JSON plan shows the same selected checks and expected reuse without executing them or modifying the cache. Package resources and build definitions retain their owning checks even when no source changed. Combine matching delivery.readyInputs selectors on the configured anystack provider with the base checks once. Missing files and unknown inputs never narrow the base checks. Shell headers can declare ownership. The same macOS SDK defaults apply to development tests, verification and preview. Explain cache misses without exposing environment values. Project build admission reserves free space and limits jobs across worktrees. A queued plan takes the first free eligible slot. Explicit delivery.buildResources.quickSteps reserve one of the configured slots for a single matching local observation with one worker. All plans retain the same low-space and cancellation checks. Only an explicit byte quota requires measuring the project tree. A request for a plan or a reusable result consumes no build slot. Changed or failed inputs require verification. With no repository, observe an isolated source copy without issuing a commit receipt. Development feedback cannot approve a task, replace a required coverage measurement, or reopen historical work.

<!--/SECTION:OVERVIEW-->

<!--SECTION:MODULE_USAGE_EXAMPLE-->

## 3. Module Usage Example

**V-05:** `cli/cmd/sdd-state/sdd-state.cmd.ts` импортирует `detectRepoStack` и печатает его результат в `[READINESS]`:

```ts
import { detectRepoStack } from '../../../shared/verify/stack-detection.ts';
import { loadStackConfig } from '../../../shared/verify/stack-config.ts';
import { BUILTIN_GATE_IDS } from '../../../shared/verify/stack-registry.ts';

const loaded = loadStackConfig(root, BUILTIN_GATE_IDS);
const stackConfig = loaded.errors.length === 0 ? loaded.config : null;
const stack = detectRepoStack(root, stackConfig); // same unconditional call in all three commands
// stack.stacks === ['node'] | ['golang'] | ['golang','node'] | ['anystack']
// stack.source  === 'marker:package.json' | 'config:stack.use' | 'fallback:node' | …
```

**V-07:** `cli/cmd/sdd-verify/index.ts` loads and validates the `stack:` config section before any gate runs — a malformed `gennady.yaml`/`.gennadyrc` exits 4, never a partial run:

```ts
import { loadStackConfig, type StackConfigLoad } from '../../../shared/verify/stack-config.ts';
import { BUILTIN_GATE_IDS } from '../../../shared/verify/stack-registry.ts';
import { stackConfigError } from './sdd-verify.types.ts';

const stackConfigLoad: StackConfigLoad = loadStackConfig(projectRoot, BUILTIN_GATE_IDS);
if (stackConfigLoad.errors.length > 0) {
  const outcome = stackConfigError(stackConfigLoad.errors);
  console.error(outcome.message);
  process.exit(outcome.exitCode); // 4
}
```

**V-08:** `resolvePreset('anystack', …)` — same call, different stack — resolves through `presets/node.ts`'s dispatcher:

```ts
import { resolvePreset } from 'shared/verify/presets/node.ts';

const preset = resolvePreset('anystack', 'full', root, stackConfigLoad.config);
preset!.gateNames('full', false); // extraGate ids, declaration order
preset!.requiredGateNames('full', false); // always [] — never blocks the ladder
preset!.commandForGate('syntax', {}, []); // extraGate argv, shell-quoted
```

**V-09 закрыта:** golang preset отображает фазовые обязанности в `fix → type-check → test`, а full-profile сохраняет literal plugin gates и их `envFail`/`outputMeansFailure`/`driftMeansFailure`.

<!--/SECTION:MODULE_USAGE_EXAMPLE-->

<!--SECTION:MODULE_REQUIREMENTS-->

## Requirements

**Requirements budget:** 21 · operator-approved: 2026-12-06

### VER-REQ-1 [должен]

**Когда** core принимает stack plugin или target Verify model, **то он должен** принимать любой
runtime `PluginId` string без closed built-in union. Refines D-66. Open ids do not authorize an
external executable-plugin runtime: built-ins are bundled trusted code and project extensions are
strict declarative data under VERIFY-DL-13.

### VER-REQ-2 [должен]

**Когда** plugin declares verification behavior, **то он должен** represent it as one immutable
`VerifyPreset` DAG of immutable `VerifyStep` values and arbitrary declared selector ids. Gates/steps
are declared once; selector composition contains only tag/seed selection, while `needs` supplies the
transitive DAG closure. Core must not hardcode semantics for selector names. Refines D-66.

### VER-REQ-3 [должен]

**Когда** a run reaches a terminal state, **то он должен** expose one `VerifyRunReport` containing
context, selected plan, readiness, terminal step results, attributed mutations, evidence and the
exact rules snapshot. Refines D-65 and D-67.

### VER-REQ-4 [должен · нештатная]

**Если** a required selected-slice capability is missing, a write escapes its boundary, or a step
never reaches a valid terminal result, **то verify должен** produce `BLOCKED`, `VIOLATION` or another
non-pass verdict; it must not convert the condition to implicit success. Refines D-67 and D-69.

### VER-REQ-5 [должен]

**Когда** planner принимает plugin-owned presets, **то он должен** квалифицировать authored local id
как `<plugin>:<local-id>`, нормализовать unqualified `needs` относительно owning plugin, сохранить
explicit qualified references и вернуть tag-selected seeds плюс полное transitive dependency closure
в детерминированном topological order. Refines D-66.

`exclude` применяется после `include` и выигрывает при пересечении; он удаляет только seed-кандидата:
если такой шаг нужен выбранному seed, dependency closure обязана вернуть его. Порядок входных presets
не меняет итоговый план, а globally ready steps упорядочиваются по qualified id.

### VER-REQ-6 [должен · нештатная]

**Если** composed preset содержит malformed/duplicate id, duplicate plugin contribution, plugin
ownership mismatch, missing dependency/invalidation target, dependency cycle, unknown phase либо
unknown include/exclude tag, **то planner должен** fail closed typed `VerifyPlanError` с actionable
qualified context; частичный план запрещён. Refines D-66.

`unknown phase` здесь означает selector id, не объявленный composed preset/project YAML; это не
закрытый список известных core имён.

### VER-REQ-7 [должен]

**Когда** concrete presets получают project configuration, **то composer должен** применить слои в
фиксированном порядке: builtin → detected facts → `gennady.yaml` → project
`.gennadyrc` → personal `~/.gennadyrc`. Objects deep-merge, arrays replace whole, relative `cwd`
нормализуется от repository root и не может выйти за его границы, а итог сохраняет winning
provenance каждого leaf. Default
`loadConfigSection` и действующий `stack:` runtime сохраняют legacy priority с personal config lowest.

CLI выбирает только declared selector/scope и не является дополнительным pipeline layer. Refines D-66.

### VER-REQ-8 [должен · нештатная]

**Если** `verify:` содержит unknown plugin/step/field, неверный type/duration/reference или
`enabled: false` без non-empty `reason`, **то loader должен** вернуть typed actionable errors и null
config, не partial overlay. UV-03 разрешает overrides только существующих preset steps; custom
steps/selectors остаются UV-22 и обязаны быть доступны до UV-13 cutover. `command.npmScript` является признанным Node-owned syntax, но до UV-04
даёт typed actionable deferral, а не unknown-key ошибку и не guessed argv.

Удалённые `stack.<plugin>.skipGates/overrideGates/extraGates` дают точный
`VERIFY_CONFIG_LEGACY_UNSUPPORTED`; target planner не переводит и не игнорирует их. Pipeline
настраивается только через `verify.presets`. Refines D-66/D-67.

### VER-REQ-9 [должен]

**Когда** Node plugin строит target phase, **то он должен** использовать один DAG
`type-check → lint-fix → lint → format-fix → format → unit`, где `integration` и `coverage`
ветвятся от `unit`; `code`, `unit`, `integration`, `coverage`, `full` являются только tag slices.
Repair nodes объявляют bounded writes и invalidation ранее выполненных observations. Exact package
scripts и package-manager argv являются detected facts; missing selected script даёт actionable
`BLOCKED`. Node materialization добавляет `-- <Target Files>` как к package-script, так и к direct
repair argv prefix; prefix обязан быть target-free и не может содержать baked operands. Target Files
нормализуются как unique, code-unit-sorted repo-relative existing regular non-symlink files;
missing/absolute/escape/glob/ambiguous separator либо symlink traversal дают typed fail-closed error.
Direct `lint` обязан быть read-only и вызывать Gennady,
direct `format` обязан быть read-only. Prefix без explicit Target Files остаётся `BLOCKED`, а не
runnable/READY. Waived steps не создают package-manager requirement; Node preset не hardcode-ит rule
ids до U6 resolver. Refines D-66/D-67.

### VER-REQ-10 [должен]

**Когда** Go plugin строит target phase, **то он должен** использовать один DAG
`generate → build → vet → lint-fix → lint → format-fix → fmt → test → integration → coverage`.
`generate` имеет только `drift-signal` effect; repair не материализует generated output. `lint-fix`
и `format-fix` объявляют bounded writes и invalidation предыдущих build/vet observations, после них
остаются read-only `golangci-lint run` и `gofmt -l`. `format-fix` получает только нормализованные
exact `.go` Target Files и без них `BLOCKED`; команды всегда direct argv, без shell. Missing
selected toolchain/linter/referenced lint config даёт actionable `BLOCKED`, а waiver исключает
capability только waived шага. Go не угадывает integration identity либо coverage threshold:
эти steps commandless и блокируют только выбранные `integration`/`coverage`/`full` slices до явного
`command.argv`. `code`/`unit` остаются zero-YAML для обычного `go.mod`; rule ids не hardcode-ятся до
U6 resolver. Legacy `resolveGolangPreset`, gate order и receipt source остаются неизменны до U4.
`lint-fix` write boundary выводится из selected package patterns (`./...` разрешает repo-wide Go
boundary только для явного all scope); пустой package/exact-file scope не оставляет runnable repair
prefix. Authored `gofmt` repair допускает только target-free `-w` и optional `-s`, чтобы value-taking
flag не поглотил appended file. Legacy skip `fmt`/`lint` также visibly waives соответствующий repair;
legacy lint argv остаётся observe override и waives `lint-fix`, а legacy fmt argv fail-closed как
невыразимый одновременно через target repair+observe split.
Refines D-66/D-67.

### VER-REQ-11 [должен · нештатная]

**Когда** target planner получает resolved scope, **то он должен** подключить все detected presets
один раз, выбрать phase seeds только из scope-affected plugins и вернуть единый dependency-closed
DAG. Пустой Target Files означает all-scope: все selected detected plugins affected/blocking. Root
all-scope materializes the repository's existing tracked and non-ignored untracked files as exact
Target Files, but a repair adapter MUST intersect that universe with the source policy declared by
its paired read-only observation. For the Node Gennady contract linter, the reachable read-only
`gennady lint` file/directory operands and its test/fixture/config inclusion switches are the
authoritative repair domain; `lint-fix` MUST NOT widen them merely because the Verify scope is all.
Selected files remain exact repair operands without changing the normalized `scope.mode=all`
report identity. Root
`gennady.yaml`/`.gennadyrc` affects all selected stacks. Unaffected plugins не исполняются и не
образуют D-64 tail; cross-plugin dependency может visibly включить их как `dependency`. Changed
scope требует exact non-empty `changedFrom` и сохраняет его рядом с resolved files.

### VER-REQ-12 [должен · нештатная]

**Когда** target planner выбирает participating plugins, **то `stack.use` должен** задавать только
detected intersection/order и никогда не назначать отсутствующий plugin. Unowned scope получает
visible blocked empty `anystack`; explicit filter без owner fail-closed вместо zero-step pass.
Порядок не зависит от registration/map insertion. Participating failures blocking по умолчанию;
`blocking: false` требует project reason и visible provenance. Legacy tail остаётся compatibility
runtime до U4. Refines D-68.

### VER-REQ-13 [должен · нештатная]

**Когда** target executor захватывает workspace, **то `WorkspaceGuard` должен** сохранить dirty tracked/staged/unstaged/untracked non-ignored files и index без stash/refs/reset/clean; запрещать writes для non-repair effects; ограничивать repair include минус exclude внутри canonical root без symlink/escape/index mutation, применяя детерминированную glob-семантику `**`, `*`, `?`, braces и exclude-after-include; детерминированно атрибутировать create/modify/delete/rename (`previousPath`); продвигать checkpoint только после успешного repair; при failure/violation/SIGINT/SIGTERM (130/143) проверять целостность blobs/index/HEAD и сохранять lock+checkpoint при ошибке восстановления. В общей рабочей копии наблюдение не владеет файлами. Необъявленные изменения и смена индекса прерывают проверку с перечнем путей, файлы и индекс остаются на месте. При нарушении, включая проверку версии инструмента, диагностика указывает защищённую исходную копию в Git-каталоге рабочей копии. Неудачный repair может вернуть только изменённые пути в его границах при отсутствии посторонних правок.
Shared и private staged-candidate lock восстанавливаются только после доказательства, что captured tree/index/refs не изменились: тогда stale state снимается без restore; при drift guard оставляет lock, ничего не перезаписывает и возвращает typed `VERIFY_WORKSPACE_STALE_LOCK` со списком путей. В staged preflight workspace-mode checkpoint не восстанавливается никогда (иначе overwrite staged commit candidate) — typed `VERIFY_WORKSPACE_STALE_LOCK` с cleanup-командой.
Stale lock захватывается атомарным rename с немедленной публикацией canonical `restoring`-lock до любых мутаций; конкурентный recovery получает bounded retry, а orphaned `.recovery-*` claim после SIGKILL усыновляется либо диагностируется, но не считается чистым состоянием. Recovery не доверяет голому pid: lock несёт `host` и `startedAt`; живой pid, стартовавший позже `startedAt`, доказывает reuse и трактуется как dead; lock с другого host — `unknown`: staged-candidate решает state-check, workspace restore отказывает; если start-time процесса недоступен, владелец получает `unproven` и typed `VERIFY_WORKSPACE_LOCKED` с cleanup-командой, а не вечное ожидание.
Lock, чей записанный root не совпадает с текущим worktree (moved/pruned worktree), для staged-candidate проверяется по относительным путям и при совпадении снимается; workspace restore через moved/pruned worktree запрещён и отдаётся actionable-ошибкой с очисткой; concurrent live owner блокирует.
`HEAD`/ref drift никогда не откатывается автоматически: guard возвращает typed `VERIFY_WORKSPACE_REPOSITORY_MUTATION`, не трогает workspace/index и удерживает checkpoint для operator recovery; actual gitdir запрещён как root, effective `.git` writes всегда запрещены, а любой include, способный адресовать `.git`, требует явный `.git/**` exclude.
Untracked gitignored output имеет explicit `preserve-and-exclude`, но tracked ignored drift остаётся наблюдаемым. UV-09 исполняет только direct argv без shell, валидирует canonical cwd/readiness, применяет serializable env-fail/output policy (`caseInsensitive: boolean` — единственный дополнительный regex mode; произвольные flags запрещены), hard timeout/cancellation с child-tree termination, сохраняет bounded UTF-8 summary каждого evidence item без argv/env secrets (при переполнении показывает первыми строки ошибок с именем теста, местом и причиной) и отдаёт единый typed terminal outcome.
Plain и exit-only шаги drain/discard verbose streams; `outputMeansFailure` хранит только streaming non-whitespace bit; finite prefix buffer включается лишь для regex streams. Его overflow никогда не убивает процесс и не делает successful exit ложным failure: executor продолжает drain, использует уже доказанный match, а nonzero без доказанного verdict возвращает fail-closed `VERIFY_LOCAL_OUTPUT_LIMIT`.
Readiness связывает non-runnable fact с exact `stepId`: explicit disable → `waived`, not-applicable/optional unavailable → `skipped`, required/plugin-wide missing capability → `blocked`; ни один такой node не spawn-ится. Successful raw logs не сохраняются.
UV-10 исполняет один dependency-ordered slice: каждый mutating repair обязан сойтись к no-op за максимум три passes, после каждой мутации переисполняются только уже успешные `observe`/`drift-signal` targets из `invalidates` и их уже успешные dependents в исходном plan order. Unselected или ещё не выполненные targets не запускаются. Третий pass всё ещё мутирует → `VERIFY_REPAIR_NON_CONVERGENT`/`violation`; failed/timeout/cancelled repair откатывается guard-ом. Все реальные attempts, mutations и bounded evidence сохраняются в execution order. Guard/ref/write failure доминирует обычный process verdict. Legacy runtime не переключается до U4. Refines D-67.
Private pre-commit staged-candidate policy может пропустить selected repair только когда у него есть selected transitive dependency-linked `observe`/`drift-signal` command. Хотя бы один такой proof обязан реально завершиться `PASS` в том же run; repair-only, commandless, waived или skipped proof paths дают `VERIFY_STAGED_REPAIR_UNPROVEN`, а не false-green hook. Эта policy не является public Verify selector или dirty-tree bypass.

### VER-REQ-14 [должен]

**Когда** оператор вызывает `gennady verify --phase=<selector>`, где selector объявлен composed
preset/project YAML, **то CLI должен** без интерпретации имени построить один
immutable `VerificationContext` с normalized scope, participating plugin ids, exact pre-run HEAD,
empty frameworks и явно пустым deterministic pre-U6 rule snapshot; затем выполнить ровно продукт
`resolveMultistackVerifyPlan → runLocalVerifyPlan` и вернуть один `VerifyRunReport`. Text является
default presentation, `--json` — versioned stable machine projection. `--plan --json` сохраняется
как строго read-only compatibility mode без исполнения verification steps; без explicit phase он
выбирает declared compatibility default selector `full`, маркирует `kind=plan` и `evidence=false`,
но использует тот же target planner. Это explicit default-entry exception конкретного CLI surface,
а не inference semantics из имени `full` или любого другого selector id.

UV-12 SDD adapter, U5 remote executor и embedded dynamic rules остаются за этой задачей; UV-22
материализует arbitrary selectors/mapping, но task flags/context принадлежат только corrective SDD
facade. RuleRegistry + PhaseFacts + RuleResolver + SDD RuleSnapshot integration теперь обязательны
до UV-12E. UV-13/14 выполняют cutover и удаление compatibility runner только после review этих
dependencies. Refines D-65/D-67.

### VER-REQ-15 [должен · нештатная]

**Когда** target run или plan завершён, **то report должен** содержать context, readiness, exact
selected DAG slice, attempts, mutations, bounded evidence, rule snapshot и verdict. Terminal
non-pass report обязан нести `problem` (code/message/optional stepId) — доминирующий диагностический
факт: text печатает его до verdict, machine projection сохраняет его path/secret-safe; non-pass без
results не может остаться голым verdict. Text перечисляет
каждую non-ready instruction/fix и явно показывает `WAIVED`/`DEGRADED`; plan не называется execution
proof. Machine projection заменяет executable argv/env values deterministic command digest, делает
cwd/write roots repo-relative, редактирует common secret forms и никогда не публикует absolute
repository path. Rule projection использует explicit allowlist (`id`, bounded reason/provenance и
snapshot digest): exact prompt bodies и внутренние selection fields остаются только в immutable
in-process snapshot и никогда не попадают в text/JSON report. `pass` даёт exit 0, любой terminal non-pass — exit 1, invocation/planning/config
error — exit 4, cooperative SIGINT/SIGTERM — 130/143 после WorkspaceGuard restoration. Cancellation
сохраняется step result/evidence и проецируется в accepted run taxonomy как `violation`, не как
pass/blocked. Refines D-65/D-67.

### VER-REQ-16 [должен · нештатная]

**Когда** standalone `gennady verify --phase=<selector>` запускается, **то command должен** быть
SDD-agnostic: parser отвергает task/SDD-phase flags, engine не читает и не пишет ticket/EXECUTION_LOG
и возвращает один `VerifyRunReport`. Declared repair steps могут менять project code только внутри
WorkspaceGuard write boundaries. SDD facade отдельно замораживает exact task path,
open-vocabulary SDD phase kind/identity, resolved selector, Target Files и tombstones, вызывает тот
же planner/runner и только затем передаёт тот же report SDD-owned attempt journal. Historical
legacy receipt bytes/order не выводятся и не считаются runtime contract. Эти facts входят в тот же
`VerificationContext`/`VerifyRunReport`, который получает standalone reporter. Planning scope —
детерминированный exact union Target Files + Deleted Files, поэтому tombstone участвует в
affected-stack selection, оставаясь отдельной absence identity для receipt.

### VER-REQ-17 [должен · нештатная]

**Когда** SDD facade выполняет phase, **то append-only journal должен** получить тот же terminal
`VerifyRunReport` и сохранить normalized attempt evidence без argv/env/prompt bodies. `--plan` и
standalone Verify не создают SDD persistence. UV-24 удаляет CONFIGURED/PROVEN binding, receipt
invalidation и legacy byte projection; historical A13/D-4 marker validation and diagnostic
identity/severity/location remain unchanged and cannot fabricate a receipt.

### VER-REQ-18 [должен · нештатная]

**Когда** `sdd-task` готовит workflow phase, **то он должен** принять open-vocabulary SDD phase kind,
скомпоновать mapping `built-in preset zero-YAML default → project YAML override` с per-key provenance
и выдать ровно одну exact invocation существующей thin facade:
`gennady sdd-verify --task=<ticket> --phase=<P>`. Facade повторно проверяет composed selector и exact
scope, вызывает universal engine с этим selector и не имеет собственного planner/runner. Агент не
выбирает individual gates/steps и не собирает несколько invocation. Resolver fail closed до spawn только когда kind
остаётся unresolved после composition либо итоговый selector не объявлен; diagnostic показывает
preset source и actionable project override location.

UV-22 materializes this contract as `VerifyPreset.sddKinds` plus
`verify.sdd.mapping.<kind>: <selector>`. Scope ownership is evaluated from the phase's exact Target
Files and Deleted Files: an unaffected detected plugin does not have to declare a selector that it
will not run. The selected affected plugins must declare the selector. Project selectors live at
`verify.presets.<plugin>.phases.<selector>` and select seeds only by `include`/optional `exclude`
tags; dependency closure remains planner-owned. Project steps live once at
`verify.presets.<plugin>.steps.<local-id>` and require explicit local direct `command.argv`, `cwd`,
`effect`, `tags`, `timeout` and `onFailure` (plus bounded `writes` for repair). A materialized custom
step retains its winning file provenance in the plan/report. No project config may declare or load
executable plugin code by path, package, URL, loader or dynamic import; VERIFY-DL-13 resolves UV-23
as a permanent data-only boundary.

The SDD facade validates the exact existing Target Files plus tracked Deleted Files, recomposes the
open kind mapping, and rejects a selector mismatch before invoking universal Verify. Standalone
Verify accepts no task/SDD-phase flags or request identity and has no receipt/journal side effect;
the optional legacy receipt overlay remains UV-13 and the attempt journal remains UV-12E.
Project-authored selector dispatch is governed by the selected target slice's readiness; unrelated
legacy npm readiness cannot block it. The frozen legacy infra gate remains only on a zero-YAML
built-in mapping until its compatibility owner is removed.

### ACKed operator checkpoint: Evidence/Receipt (`U4-ER`, implementation UV-12E)

Operator ACK задаёт контракт SDD facade. ACK сам по себе не является implementation evidence:
directive/CLI cutover UV-13 начинается только после embedded rules/PhaseFacts/RuleSnapshot
integration, corrective UV-22 boundary и UV-12E.

1. Сначала валидируются task identity и exact writable `EXECUTION_LOG` target. После этого каждый
   SDD facade attempt создаёт одну compact structured entry **до mapping/planning/readiness/spawn**.
   Runner-owned owner identity сериализует ticket: живой owner блокирует конкурентный attempt без
   изменения его entry; только доказанно dead/stale owner становится `INTERRUPTED`. Та же
   entry атомарно обновляется из промежуточного `RUNNING` в одну normalized terminal state:
   `PASS|FAIL|BLOCKED|ENV_FAIL|TIMEOUT|VIOLATION|CANCELLED`. Recovery/следующий run
   детерминированно переводит orphan `RUNNING` в recovery-only `INTERRUPTED`. История append-only:
   поздний pass не стирает earlier failed/blocked/interrupted attempts. Failure до valid task/log
   identity не может быть persisted и возвращается как CLI diagnostic без attempt entry.
2. Human line содержит только run id, SDD phase, selector, terminal state, steps `x/y`, минимальные
   counts для каждого test step и duration. Full stdout/stderr и artifact warehouse в ticket
   запрещены; detailed bounded/redacted diagnostics возвращаются агенту через CLI report.
3. Structured payload той же entry содержит exact HEAD, deterministic worktree/scope digest,
   покрывающий uncommitted state, plan digest, preset/config provenance digest, rules digest,
   timestamps и run id. Rules digest принадлежит frozen pre-dispatch `RuleSnapshot`; один digest
   проходит через dispatch, Verify report и SDD sink. Любой relevant drift делает prior pass stale.
4. Каждый test step объявляет stats policy `required|optional|none`; built-in `unit` и `integration`
   defaults — `required`. Missing required capability блокирует readiness до spawn. Promised required
   stats, отсутствующие или malformed после execution, дают `VIOLATION`. Versioned normalized
   minimum: `executed/passed/failed/skipped` плюс protocol и runner provenance. Custom workflow kinds
   и Verify selectors остаются open vocabulary.
5. Trust задаётся selector-ом: ordinary local phases принимают `trust=local-runner`; final `ci`
   требует remote provider exact pushed SHA и immutable pipeline identity. Local receipt runner-owned
   и детерминированно валидируется, но явно не cryptographic/tamper-proof. U5 materializes remote
   trust only from read-only exact-SHA provider proof carried by the same report.
6. UV-24 removes legacy byte projection entirely; current execution never inherits historical
   command/order semantics. Phase receipt parsing remains validation-only evidence.

UV-12E materializes this contract as `gennady.sdd-verify-attempt.v1`. The machine projection stores
only digests, terminal facts, stable per-spawn process identities and normalized
count/provenance fields; argv, env, stdout/stderr, RuleSnapshot prompt bodies and absolute repository
paths are never ticket payload. Process-attempt proof is separate from test-runner statistics and
never fabricates case counts from an exit code. Supported local adapters are versioned and strict:
Node test summary (`node-test-summary-v1`/`node:test`), the repository-owned deterministic topology
aggregate (`gennady-test-topology-v1`/`gennady-test-topology`, selected only by its exact package-script
contract; its single runner-owned terminal record is read from a separate bounded stdout tail so a
verbose successful corpus cannot erase the proof or make policy capture unbounded), Vitest machine JSON
(`vitest-json-v1`/`vitest`, only with proven package facts), Go JSON events (`go-test-json-v1`/`go-test`),
Swift test summary (`swift-test-summary-v1`/`swift-test`), XCTest summary
(`xctest-summary-v1`/`xcodebuild`) and cargo libtest/nextest summaries (`cargo-test-summary-v1`/`cargo-test`). Required policy without a supported adapter is BLOCKED
before spawn; required malformed/missing adapter output is VIOLATION. Repeated repair/recheck results
reduce to the latest terminal result per qualified step in deterministic plan order.

UV-12E acceptance: standalone Verify оставляет ticket byte-identical и отвергает SDD flags. SDD
facade invalid task/log identity возвращает CLI diagnostic и создаёт ноль entries; valid target
получает одну entry до mapping/planning/readiness/spawn, включая `BLOCKED` и `ENV_FAIL` paths; live
concurrent owner блокируется без изменения первой entry; proven-orphan recovery и все normalized
terminal transitions; append-only failed/blocked/interrupted
history после нового pass; required/optional/none stats fixtures; deterministic
identities/staleness; selector trust в report/ticket; overlay on/off остаются раздельными. UV-14
удаляет independent compatibility runner только после UV-13.

### VER-REQ-19 [должен · нештатная]

**Когда** SDD facade получила valid task identity и exact writable `EXECUTION_LOG` target,
**то evidence owner должен** создать ровно одну UV-12E entry по ACKed contract выше до
planning/readiness/первого spawn, обновлять только entry с этим exact run id и атомарно завершить её
одной из `PASS|FAIL|BLOCKED|ENV_FAIL|TIMEOUT|VIOLATION|CANCELLED`. Recovery не имеет права удалять
историю или считать orphan `RUNNING` успешным: только recovery переводит его в `INTERRUPTED`.
Failure до valid task/log identity возвращается как CLI diagnostic без ложного persistence claim.
Stats policy проверяется и на readiness, и на post-execution boundary; required malformed/missing
stats доминируют process success как `VIOLATION`. Freshness проверяет exact HEAD и все digest
identities; trust не повышается с `local-runner` до remote по тексту selector-а без U5 provider
evidence. Refines D-65/D-67/D-69.

### VER-REQ-20 [должен · нештатная]

**Когда** SDD phase dispatch классифицировал `PhaseFacts`, **то facts должны** породить два
независимых продукта: immutable `RuleSnapshot` с exact prompt bodies для agent instructions и
scope-aware Verify plan из executable providers. Rule metadata не является command registry.
Provider selection идёт по exact phase artifacts/facts, не по primary stack: mixed TypeScript + Go

- CSS/Bash scope выбирает union доступных rules/providers, и каждый affected provider блокирует
  verdict. Один selector может выбрать разные declared DAG slices у разных providers. Project YAML
  extends/overrides per-provider presets и может добавить config-only language/tool step; missing
  required provider остаётся visible `BLOCKED`. Одинаковый RuleSnapshot digest проходит без
  пересчёта через dispatch, Verify report и SDD sink; drift делает phase stale.

### VER-REQ-21 [должен · нештатная]

**Когда** release evidence заявляет U-A2/U-A6/U-A7/U-A9, **то один versioned evidence pack должен**
закрепить один clean immutable source commit, exact deterministic command matrix, raw-log SHA-256,
fixture Git-blob SHA-256 и обязательные observable assertions для Node, Go, Swift-local, remote,
Rules и SDD attempt evidence. Independent checker реконструирует matrix из кода и fail closed при
пропущенном scenario, изменённой команде, fixture/log drift или ложном success marker. Swift-local
evidence проверяет deterministic Swift-local preset/planner scenarios и fail-closed Xcode planning,
не native Xcode runtime и не global verified Swift support. Exact cloud-ios E-18 остаётся
`DEFERRED post-main-cutover` по amendment 2026-10-13. U-A6 включает отдельный production-backed read-only GitHub smoke:
production `VcsGithubClient`/pipeline port и общий `watchRemotePipeline` наблюдают закреплённые
historical identities `sindresorhus/p-map@2c0934b8312b637f933b752c6054845c2d2d5533`, workflow
`4634269`, run `36383812626`, terminal `REMOTE_SUCCESS` и 5 successful jobs. Smoke требует только
read-only Actions token, выводит bounded non-secret identity markers и не выполняет dispatch, push,
retry, cancel или иные provider mutations. Pack фиксирует `packagePublished=false` и не обращается к
registry.

<!--/SECTION:MODULE_REQUIREMENTS-->

<!--SECTION:ENTITY_INVENTORY-->

## 4. Entity Inventory (Closed-World)

_Полный список файлов-сущностей, перенесённых задачей V-02. Функции/типы внутри них — в `Module Contracts` (§8), только там, где на них есть `Usage Waiver`._

| Name                                | Type         | Purpose                                                                                                                |
| ----------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `shared/verify/verify.types.ts`     | Types        | Общие типы стек-движка (`Gate`, `StackRun`, `VerifyReport`, …)                                                         |
| `shared/verify/env-fail.ts`         | Utility      | Компилятор env-fail предикатов (`allOf`, `exitCodeMatches`, …)                                                         |
| `shared/verify/tree-guard.ts`       | Port         | Лок рабочего дерева на время гейта (single-flight, ещё не подключён)                                                   |
| `shared/verify/stack-registry.ts`   | Service      | Реестр builtin-стеков и их gate id, детект активных стеков                                                             |
| `shared/verify/plugin-api.ts`       | Port         | Публичная поверхность `gennady/stack` для авторов стек-плагинов                                                        |
| `shared/verify/stack-config.ts`     | Service      | Конфиг-контракт `gennady.yaml` секция `stack:` (deep-merge, провенанс)                                                 |
| `services/config/config-loader.ts`  | Service      | Универсальный загрузчик секции конфига + провенанс + форматирование                                                    |
| `plugins/index.ts`                  | Registry     | Список встроенных стек-плагинов (`BUILTIN_PLUGINS`)                                                                    |
| `plugins/anystack/**`               | Adapter      | Legacy config gates plus config-only target selectors/steps; empty target stays visibly blocked                        |
| `plugins/golang/**`                 | Adapter      | Стек-плагин Go: детект, scope, план (`gofmt`, `go vet`, `go generate`)                                                 |
| `plugins/swift/**`                  | Plugin       | SwiftPM/Xcode/Tuist target DAG, Xcode identity readiness and read-only planner                                         |
| `plugins/rust/**`                   | Plugin       | Cargo workspace/crate: detect без процессов, `-p <crate>` scope, legacy gates и target DAG (rust.spec.md)              |
| `shared/verify/presets/node.ts`     | Service      | `resolvePreset(stack, …)` — dispatcher; node inline, anystack delegated (V-04/V-08)                                    |
| `shared/verify/presets/anystack.ts` | Service      | `resolveAnystackPreset` — config-authored gates, fixed order, never required (V-08)                                    |
| `shared/verify/presets/swift.ts`    | Service      | Swift phase/full mapping and manifest+tool-version `environmentState` (V-11)                                           |
| `shared/verify/presets/rust.ts`     | Service      | Rust phase/full mapping (`fix` = clippy --fix, затем cargo fmt) и manifest `environmentState`                          |
| `shared/verify/stack-detection.ts`  | Service      | `detectRepoStack(root, config)` — один общий факт `StackDetection`, подключён к `sdd-state` (V-05)                     |
| `shared/verify/model/**`            | Types        | Target `PluginId`, step/preset/context/readiness/report data contracts                                                 |
| `BUILTIN_SDD_KIND_SELECTORS`        | Constant     | Explicit zero-YAML SDD-kind defaults shared by built-in presets                                                        |
| `shared/verify/planning/**`         | Service      | DAG validation/slicing and deterministic scope-aware multistack orchestration                                          |
| `shared/verify/config/**`           | Service      | Strict target loader and provenance contracts                                                                          |
| `shared/verify/execution/**`        | Service      | Dirty-safe workspace transaction plus local direct-argv and remote exact-SHA read-only execution with bounded evidence |
| `shared/verify/reporting/**`        | Reporter     | Immutable report composition plus safe stable text/JSON projections                                                    |
| `cli/cmd/verify/**`                 | Facade       | Public target phase runner and strict no-spawn plan compatibility mode                                                 |
| `plugins/node/**`                   | Plugin       | Symmetric Node detector, target DAG, package facts, selected-slice readiness and read-only planner                     |
| `nodeGennadyLintRepairTargets`      | Adapter      | Intersect exact Node repair operands with the paired read-only Gennady lint source policy                              |
| `LocalStepExecution`                | Value Object | One terminal local-step product with typed non-runnable and cancellation outcomes                                      |
| `executeLocalStep`                  | Service      | Execute one validated local step under `WorkspaceGuard` with bounded evidence                                          |
| `LocalVerifyExecution`              | Value Object | Ordered local phase attempts, mutations, evidence and aggregate terminal state                                         |
| `runLocalVerifyPlan`                | Service      | Bounded repair convergence and selective invalidation over one selected local phase                                    |
| `resolveMultistackVerifyPlan`       | Service      | One scope-aware detected composition, phase slice and readiness product                                                |
| `resolveProjectSddVerifySelector`   | Service      | Scope-aware built-in/project SDD-kind mapping resolution for phase dispatch                                            |
| `resolveSddVerifySelector`          | Service      | Fail-closed projection of one composed kind to a declared selector                                                     |
| `buildVerifyRunReport`              | Service      | Join planning/execution with honest pre-U6 rule and framework facts                                                    |
| `projectVerifyReport`               | Service      | Redacted repo-relative versioned machine projection                                                                    |
| `safeVerifyText`                    | Utility      | Remove repository roots and common secret forms from presentation strings                                              |
| `renderVerifyJson`                  | Reporter     | Stable JSON serializer over the safe public projection                                                                 |
| `renderVerifyText`                  | Reporter     | Actionable operator view of readiness, attempts, mutations, evidence and verdict                                       |
| `VerifyInvocation`                  | Value Object | Strict phase/plan/output selection accepted by the public facade                                                       |
| `VerifyInvocationResult`            | Value Object | Parsed invocation or actionable exit-4 diagnostic                                                                      |
| `parseVerifyInvocation`             | Service      | Strict phase/output/no-spawn invocation parser                                                                         |
| `runVerifyCommand`                  | Facade       | One public composition root for target plan, local execution and reporting                                             |
| `VerifyStepResult.process`          | Value Object | Runner-owned spawned-process identity, timestamps, termination and signal without argv/env                             |
| `VerifyStepResult.testStats`        | Value Object | Versioned normalized per-test-step counts with explicit policy, runner and protocol provenance                         |
| `VerifyTestStatsPolicy`             | Value Object | Step-owned required/optional/none contract plus exact supported runner protocol                                        |
| `verifyTestStatsCapability`         | Service      | Readiness proof for one declared test-statistics protocol/runner pair                                                  |
| `verifyPlanPolicyReadiness`         | Service      | Selected-slice readiness projection for step statistics and selector trust policies                                    |
| `parseVerifyTestStats`              | Adapter      | Strict normalized counts from bounded output of the exact declared test runner                                         |
| `VerifyRemoteProof`                 | Value Object | Exact pushed SHA, workflow definition + immutable provider run id, typed terminal state and bounded job/log identities |
| `RemotePipelineState`               | Value Object | Typed pending, terminal, timeout, cancellation and provider-error observation states                                   |
| `RemotePipelineObserver`            | Port         | Read-only commit, exact-SHA pipeline, pinned run, jobs and log observation; provider mutations are absent              |
| `RemoteWatchResult`                 | Value Object | One typed observation outcome with optional proof and bounded redacted evidence                                        |
| `RemoteVerifySession`               | Value Object | One run-scoped observation promise shared by every affected provider node                                              |
| `watchRemotePipeline`               | Service      | Pin one exact-SHA pipeline and poll only that immutable id to a typed terminal state                                   |
| `executeRemoteStep`                 | Service      | Execute a `vcs-pipeline`/`remote-watch` node through the common Verify report without local spawn/provider mutation    |
| `createRemoteCiStep`                | Factory      | Create the shared provider-owned read-only remote observation node                                                     |
| `REMOTE_CI_SELECTOR`                | Constant     | Built-in `ci` selector fragment with explicit remote-provider trust                                                    |
| `resolveRemotePipelineObserver`     | Adapter      | Resolve GitLab/GitHub origin plus existing read-only credentials without starting a pipeline                           |
| `VcsPipelineShaQuery`               | Value Object | Provider project plus exact full source SHA                                                                            |
| `VcsPipelineIdentityQuery`          | Value Object | Provider project plus immutable pinned pipeline/run id                                                                 |
| `VcsPipelineSummary`                | Value Object | Required definition/id/SHA/raw-status provider response without empty metadata invention                               |
| `VcsGithubPipeline`                 | Adapter      | GitHub Actions read-only commit/run/job/log observation adapter                                                        |

<!--/SECTION:ENTITY_INVENTORY-->

<!--SECTION:ENTITY_SURFACES-->

## 5. Entity Surfaces

Поверхности перенесённых сущностей раскрываются по мере подключения (V-05/V-07/V-08/V-09); до этого — только `Module Contracts` (§8) с записями `Usage Waiver`.

Target model UV-01 deliberately lands before its planner/executor consumers. The following waivers
are bounded by the task that must establish the second production use or remove the field.

### `changedFrom` — closed by UV-07

`mode=changed` now requires an exact non-empty base identity; the scope-aware planner validates and
preserves it beside the already-resolved deterministic file set. Different bases remain distinct in
the planning product. Empty files retain their derivation mode but have conservative all-scope
participation semantics. The pure planner does not rerun git/diff or replace resolved files.

### `sddPhase` — closed by UV-12E

The SDD facade supplies exact task/phase/scope workflow identity to `runVerifyCommand`; the same
terminal report is rendered and passed to the append-only attempt journal. UV-24 removes the
compatibility receipt adapter without changing report identity.

### `frameworks`

- **Usage Waiver:** detected frameworks are an approved deterministic input to dynamic rule
  selection, whose resolver arrives in UV-19. Remove this waiver when UV-19 consumes the context
  (VERIFY-DL-10).

### `suggested`

- **Usage Waiver:** explained semantic candidates are required by D-70 but their snapshot producer
  arrives in UV-20. Remove this waiver when UV-20 connects task-intent candidates to the shared
  snapshot (VERIFY-DL-10).

### `VerifyStepOverride` / `enabled` — closed by UV-03

`composePresets` now materializes every normalized step config through `VerifyStepOverride`.
`enabled: false` requires a reason, keeps the DAG node for dependency validity and emits a separate
qualified `VerifyStepWaiver { stepId, reason, source }`; a higher layer's `enabled: true` removes it.
UV-11 consumes that sidecar for visible `WAIVED/DEGRADED` reporting (VERIFY-DL-7).

### `VerifyPreset` — closed by UV-04

The registered Node, Go and Swift plugins now contribute real target presets and their planning
entrypoints compose and slice them. `VerifyPreset` is no longer an unused exported contract
(VERIFY-DL-6).

### `VerifyRunReport` — closed by UV-11

`buildVerifyRunReport` now creates the deep-frozen terminal product consumed by stable reporters,
the public target CLI and the SDD-owned attempt journal.

### `selectPhase` — closed by UV-04

`resolveNodeVerifyPlan`, `resolveGolangVerifyPlan` and `resolveSwiftVerifyPlan` call the same shared
phase slicer. UV-11 projects the selected plan in the report (VERIFY-DL-6).

### `composePresets` — closed by UV-04

The Node target planning path composes builtin preset, package facts and target files before slicing.

### `loadVerifyConfig` — closed by UV-04

The Node target planning path loads and materializes `verify.presets.node` before composition.

### `resolveNodeVerifyPlan` / `resolveGolangVerifyPlan` / `resolveSwiftVerifyPlan`

- **Usage Waiver:** target-only compatibility/test facades remain until U4 removes the legacy path.
  UV-07 consumes their underlying plugin adapters through one shared composition, not three
  independently composed plans. Exact Xcode runtime proof remains E-18/UV-26 (VERIFY-DL-4/6/8).

### `resolveMultistackVerifyPlan` — closed by UV-11

The public `runVerifyCommand` composition root consumes its single plan/readiness product for both
no-spawn plan projection and real local execution. Legacy stays frozen until U4.

<details>
<summary>UV-08..10 target workspace and local-execution surfaces</summary>
### `acquireWorkspaceGuard`
- **Usage Waiver:** UV-10 consumes `WorkspaceGuard`; UV-11 owns the target CLI/report composition root. Legacy `TreeGuard` stays frozen until U4.
### `stdoutMatches` / `stderrMatches`
- **Usage Waiver:** D-67 retains stream-specific serializable environment predicates for project-owned/custom steps; builtins currently need combined output and UV-22 connects authored custom presets.
### `LocalVerifyExecution`
- **Closed by UV-11:** `buildVerifyRunReport` consumes the target execution product and preserves all
  real attempts, mutations and evidence in execution order.
### `runLocalVerifyPlan`
- **Closed by UV-11:** `runVerifyCommand` invokes the shared target runner; no second CLI runner is
  introduced. UV-12 reuses the same product for receipts.
</details>
<!--/SECTION:ENTITY_SURFACES-->

<!--SECTION:MODULE_CONTRACTS-->

## 6. Module Contracts (DbC)

Исторический реестр `Usage Waiver` начинался с **26** символов задачи V-02. После V-05/V-07/V-08 были сняты 9 записей; D-64 снял `applyStackConfig` и добавил 2 exported test seam. UV-05 снял `scopeHasGoGenerate`; осталось **17** historical записей. UV-01 добавил **8** target-model waivers; UV-02 — `selectPhase`; UV-03 снял три composition symbols; UV-04 снял пять connected waivers и добавил Node facade; UV-05/06 добавили Go/Swift facades; UV-07 снял `changedFrom` и добавил `resolveMultistackVerifyPlan`; UV-08 добавил workspace pair; UV-09 consumed `WorkspaceGuard`, retained acquisition and added two stream-policy fields plus the target executor; UV-10 consumed that executor and added its target execution product/facade; UV-11 connected and removed the four interim waivers for `VerifyRunReport`, `resolveMultistackVerifyPlan`, `LocalVerifyExecution` and `runLocalVerifyPlan`; UV-12 consumed `sddPhase`. Итого открыто **25**. Каждая запись объясняет 0–1 production usage по прецеденту `specs/shared/shared.spec.md` (`cli/cmd/yagni/yagni.cmd.ts:228`).

<details>
<summary>Usage Waiver — 17 символов open: 15 унаследованных после снятия `applyStackConfig`/`scopeHasGoGenerate` и 2 D-64 test seam. По владельцу: V-09 — 4 (`C`, `I`, `Bad`, `isStructuralListError`); V-18 — 4 (`TreeGuard`, `TreeGuardOptions`, `GuardAcquisition`, `acquireTreeGuard`); D-64 test seam — 2 (`DEFAULT_STACK_PRIORITY`, `orderDetectedStacks`); без твёрдого владельца — 7 (`ConfigSectionLoad`, `formatDuration`, `allOf`, `validateStackConfig`, `unmatchedGateOverrides`, `StackRun`, `VerifyReport`).</summary>

### `C`

- **Usage Waiver:** approximate-declaration ложноположительный — однобуквенный top-level идентификатор внутри одноразовых e2e-фикстур golang (`go-fmt-excludes-nested-testdata/cmd/c.go`, `go-scope-build-constraints/constrained/c.go`), не публичная поверхность плагина; фикстуры реально упражняются e2e-прогоном golang-пресета — снимается в V-09 (пересмотреть по факту: если V-09 не добавит текстовую ссылку, годится только сужение source-policy `yagni` для `e2e/fixtures/**`, отдельная задача вне этой волны).

### `I`

- **Usage Waiver:** тот же класс ложноположительного, фикстура `go-fmt-excludes-nested-testdata/internal/i.go` — снимается в V-09 (см. запись `C`).

### `Bad`

- **Usage Waiver:** тот же класс ложноположительного, фикстура `go-fmt-excludes-nested-testdata/internal/testdata/golden.go` — снимается в V-09 (см. запись `C`).

### `isStructuralListError`

- **Usage Waiver:** единственный вызов сегодня — внутри своего же файла (`golang-scope.logic.ts`); второй — из golang-пресета/e2e `go-broken-package-not-dropped` — снимается в V-09.

### `ConfigSectionLoad`

- **Usage Waiver:** тип результата `loadConfigSection`, сегодня потребляется без явной аннотации (`stack-config.ts:357`). **Пересмотрено при закрытии V-07:** подключение (`loadStackConfig` → `sdd-verify/index.ts`) не задело этот тип напрямую — `sdd-verify` типизирует `StackConfigLoad` (снят) и `StackConfigError` (снят), а `ConfigSectionLoad` остаётся внутренним для `config-loader.ts`/`stack-config.ts`. Владелец не назначен; снимается, когда какой-то будущий потребитель секции конфига (не `stack`) явно затипизирует переменную этим именем.

### `formatDuration`

- **Usage Waiver:** печать duration в legacy stack runtime. **Пересмотрено при закрытии UV-11:**
  target JSON теперь несёт numeric step `timeoutMs` и result `durationMs`, а text intentionally печатает
  deterministic raw milliseconds; он не вызывает legacy formatter. `formatDuration` остаётся
  underused только в compatibility model и снимается вместе с ним либо при реальном втором legacy
  consumer, не искусственным вызовом из target reporter.

### `allOf`

- **Usage Waiver:** комбинатор env-fail предикатов, сегодня вызывается только внутри `compileEnvFailRules` (`env-fail.ts:248`) — единственный call site, независимо от того, сколько раз сам `compileEnvFailRules` вызывается. **Пересмотрено при закрытии V-07:** `envFail`-правило на `extraGates` теперь реально валидируется по живому CLI-пути (`sdd-verify/index.ts` → `loadStackConfig` → `validateStackConfig` → `validateGateSpec` → `compileEnvFailRules` → `allOf`), доказано e2e-тестом (`cli/__tests__/tool-behavior/sdd-verify-stack-config.test.ts`, кейс с `envFail: [exitCodeMatches, stderrMatches]` на анистек-гейте) — но это **исполнение**, не новая **текстовая** ссылка на символ `allOf`, а гейт `yagni` считает именно текстовые ссылки. Снимается, когда появится второй прямой call site самого `allOf` (не через `compileEnvFailRules`) — открытый вопрос, владелец не назначен.

### `validateStackConfig`

- **Usage Waiver:** единственный вызов сегодня — внутри `loadStackConfig` (`stack-config.ts:369`). **Подтверждено при закрытии V-07** (как и предполагала запись): подключение `loadStackConfig` к `sdd-verify/index.ts` не добавило прямой второй вызов `validateStackConfig` самого по себе — запись пересмотрена явно, не перенесена молча. Владелец не назначен.

### `unmatchedGateOverrides`

- **Usage Waiver:** валидация `overrideGates` из `gennady.yaml` против уже спланированных гейтов (полных `Gate` объектов с `envFail`/`requires`/`fixer`). **Пересмотрено при закрытии V-08:** anystack-пресет (`presets/anystack.ts`) реализует `StackPreset` — узкий контракт фазовой лестницы (`gateNames`/`commandForGate: string | null`), не полный `Gate[]`-план MAIN-стековой модели; для anystack `overrideGates` не имеет смысла (нет builtin-гейтов, которые можно было бы override). Владелец не назначен — снимается, если/когда полная `Gate`-модель (`gennady verify`, V-16) когда-нибудь заменит фазовую лестницу или получит собственный слой поверх неё.

### `DEFAULT_STACK_PRIORITY`

- **Usage Waiver:** экспортированный test seam фиксирует утверждённый D-64 default order `swift > golang > rust > node > anystack`, включая будущий Swift до появления его detector/preset. Production использует константу через `orderDetectedStacks`; прямой экспорт нужен только точному regression-тесту, а не искусственному второму production usage (VERIFY-DL-2).

### `orderDetectedStacks`

- **Usage Waiver:** экспортированный чистый test seam доказывает обе стороны D-64: default priority с будущим Swift и `stack.use` как detected-intersection без назначения отсутствующего стека. Production вызывает его только из `detectRepoStack`; отдельный экспорт удерживает матрицу при добавлении будущих detector/preset (VERIFY-DL-2).

### `TreeGuard`

- **Usage Waiver:** тип лока рабочего дерева. Не входит в набор задач этой волны (V-03..V-09) — по `30-TRACK-VERIFY.md` §6 подключение `tree-guard`-лока к фазовому пути явно отнесено к **V-18** («single-flight … `tree-guard`-lock переносится в V-02, но не подключается к фазовому пути»). Снимается в V-18 (вне текущей пачки — см. отклонения в `R-V-02.md`/сводном отчёте пачки).

### `TreeGuardOptions`

- **Usage Waiver:** та же причина и тот же владелец, что и `TreeGuard` — снимается в V-18.

### `GuardAcquisition`

- **Usage Waiver:** та же причина и тот же владелец, что и `TreeGuard` — снимается в V-18.

### `acquireTreeGuard`

- **Usage Waiver:** та же причина и тот же владелец, что и `TreeGuard` — снимается в V-18.

### `StackRun`

- **Usage Waiver:** тип одного запуска стека; в MAIN потребляется движком `services/stack/gate-runner.ts`, который эта волна не переносит целиком. **Пересмотрено при закрытии V-04/V-16a:** presets и read-only фасад сознательно сохранили RC-формы `GateResult[]`/`VerifyOutcome` и `VerifyPlanDocument`, не MAIN `StackRun`. **Пересмотрено D-64/V-13b:** мультистековый `AssembledFullProfile` теперь реален как primary preset + secondary preset/extra-gate tail, но без plugin↔preset convergence; подмена его MAIN `StackRun` смешала бы отложенный Variant C в #46. Waiver остаётся до отдельного решения Variant C либо удаления неиспользуемого MAIN-типа.

### `VerifyReport`

- **Usage Waiver:** итоговый отчёт прогона стека — тот же пересмотр при закрытии V-04, что и `StackRun`: `resolvePreset`/`StackPreset` не используют эту форму. **Пересмотрено при закрытии V-16a (V-BATCH-13):** та же причина, что у `StackRun` — фасад несёт собственный `VerifyPlanDocument`, не `VerifyReport`. Владелец исчерпан; тот же преемник-кандидат («`extraGates`/anystack вживляются в полный профиль»), иначе кандидат на удаление вне этой волны.

</details>

<!--/SECTION:MODULE_CONTRACTS-->

<!--SECTION:PUBLIC_OPTIONS-->

## 7. Public Options & Policies

**`verify:` target overlay (UV-03..07, UV-22):** existing-step overrides plus plugin-level
`blocking`/`reason`, arbitrary selectors and config-only local steps are accepted. Selector fields
are `include` and optional `exclude` tags. Step fields are `enabled`, `reason`, `tags`, `needs`,
`executor`, `effect`, `command`, `requires`, `writes`, `invalidates`, `timeout`, `onFailure`;
`command` accepts generic `argv/cwd/env` and the acknowledged
Node-owned `npmScript` shorthand. Node target planning now resolves `npmScript` through explicit
package-manager facts to direct argv (never a shell), attributes derived argv to the authored file,
and reports an absent selected script as `BLOCKED`. Generic `argv` intentionally replaces the
package-script capability. New config-owned steps require `executor: local`, direct argv and an
explicit effect; repair additionally requires a bounded write policy. `verify.sdd.mapping` overlays
the presets' zero-YAML kind mappings with per-key file provenance. Unknown fields, tags, refs,
plugins, kinds or selected undeclared selectors fail closed before spawn.

Node repair scripts are argument-forwarding prefixes. They become readiness `READY` only when the
caller supplies explicit Target Files, which are appended after `--`; UV-07 owns automatic scope
materialization. An unscoped repair prefix is `BLOCKED`, never an implicit whole-repository command.

Go uses the same overlay/home priority; direct argv replaces that step's built-in tool capability.
`format-fix` accepts only target-free `gofmt` switches `-w` and optional `-s`, then existing exact
`.go` Target Files. `lint-fix` appends selected packages and bounds writes to them; empty/non-exact
scope omits repair commands and stays `BLOCKED`. Observe steps reject write flags. Integration and
coverage have no default argv or guessed identity/threshold. Legacy skip `fmt`/`lint` waives both
observe and repair; lint argv preserves observe and waives repair; fmt argv is a typed non-lossless
error. The active legacy runtime remains unchanged.

Target file priority is personal `~/.gennadyrc` > project `.gennadyrc` > `gennady.yaml`; detected
facts and builtins are lower layers. Objects deep-merge and arrays replace whole. The default generic
loader and existing `stack:` path retain their historical priority below.

Plugin failures block by default. `blocking: false` requires a non-empty reason; its winning value,
reason and source remain visible in composition, participation and readiness. Any effective reason
with absent/true blocking is a typed error rather than silently discarded config.

**`stack:`** (`gennady.yaml`, `.gennadyrc`) — merged deep, repo `.gennadyrc` > `gennady.yaml` > `$HOME/.gennadyrc`, per-key provenance (`shared/verify/stack-config.ts`, `services/config/config-loader.ts`). Schema is strict: any unknown key, wrong type, or bad value is fatal — `sdd-verify` exits 4 (`ERR_CLI_SDD_VERIFY_STACK_CONFIG`) before any gate runs (V-07, `cli/cmd/sdd-verify/index.ts`). No section present at all is not an error.

- `use: [<plugin-id>, …]` — restricts the candidate stack registry; never assigns an undetected stack.
- `<pluginId>.skipGates: [<gate-id>, …]` — excludes builtin gates, visibly (skip entries, never silent drops).
- `<pluginId>.overrideGates.<gate-id>: <GateSpec>` — overrides one builtin gate's `argv`/`cwd`/`env`/`timeout`/`outputMeansFailure`/`driftMeansFailure`/`envFail`/`requires`/`fixer`; unset fields inherit.
- `<pluginId>.extraGates: [<GateSpec>, …]` — repo-specific gates appended after the builtins; `id`+`argv` mandatory; `anystack`'s entire gate list comes from here (its own builtin gate list is empty).

**V-08 закрыта:** `extraGates` reach the phase ladder through `resolveAnystackPreset`; D-64 additionally passes them through `applyStackConfig` in the assembled full-profile so runtime command properties are preserved. `overrideGates`/`skipGates` still have no effect for anystack because it has no builtin gates.

<!--/SECTION:PUBLIC_OPTIONS-->

<!--SECTION:FILE_STRUCTURE-->

## 8. File Structure

```
shared/verify/
├── verify.types.ts
├── env-fail.ts
├── tree-guard.ts
├── stack-registry.ts
├── plugin-api.ts
├── stack-config.ts
├── config/
│   ├── verify-config.type.ts
│   ├── verify-config.error.ts
│   └── load-verify-config.ts
├── model/
│   ├── plugin-id.type.ts
│   ├── verify-step.type.ts
│   ├── verify-preset.type.ts
│   ├── verify-context.type.ts
│   ├── verify-readiness.type.ts
│   ├── verify-report.type.ts
│   └── verify-multistack.type.ts
├── planning/
│   ├── verify-plan.error.ts
│   ├── compose-presets.ts
│   ├── resolve-multistack.ts
│   ├── validate-plan.ts
│   ├── resolve-dependencies.ts
│   └── select-phase.ts
├── execution/
│   ├── workspace-guard.ts
│   ├── local.executor.ts
│   └── repair-loop.ts
├── reporting/
│   ├── build-report.ts
│   ├── report-safety.ts
│   ├── text-reporter.ts
│   └── json-reporter.ts
└── presets/
shared/sdd/verify/
└── sdd-attempt-journal.ts
services/config/
└── config-loader.ts
plugins/
├── index.ts
├── anystack/**
├── golang/**
├── node/**
├── rust/**
└── swift/**
```

**File Mapping:** см. Entity Inventory (§4) — один-к-одному с этим деревом; `presets/` подключён задачами V-04/V-08/V-09/V-11, а target `cli/cmd/verify/**` подключён UV-11 без изменения legacy `sdd-verify` receipt path.

<!--/SECTION:FILE_STRUCTURE-->

<!--SECTION:MODULE_DECISION_LOG-->

## 9. Module Decision Log

Шестнадцать принятых записей: четыре исторических переходных решения, target-контракт D-65..D-70,
amendment open-vocabulary mapping, ACKed Evidence/Receipt checkpoint, работа scope-fidelity
(VERIFY-DL-15/16) и stale-lock repair VERIFY-DL-14.

<details>
<summary>Полные записи Decision Log</summary>

### VERIFY-DL-1 — Узкий waiver в новой спеке вместо слияния V-02/V-04 или исключения гейта `yagni`

- **Status:** active
- **Why:** `R-V-02.md` §4 зафиксировал 4 варианта разблокировки коммита V-02 (перенос примитивов без вызовов бьётся о гейт `yagni`, а `specs/**` был вне периметра «трогать» у исполнителя). Lead выбрал вариант 1 — точечный новый файл `specs/cli/verify/verify.spec.md` с `Usage Waiver` по существующему механизму, не сливая задачи и не отключая гейт. Каждая запись называет задачу-владельца; снятие записи — обязанность этой задачи, а не разовая амнистия.

### VERIFY-DL-2 / D-64 — Legacy primary и full-profile в мультистек-репозитории

- **Status:** compatibility-only through U4; superseded in target planning by VERIFY-DL-8.
- **Decision:** без `stack.use` detected-множество упорядочивается `swift > golang > rust > node > anystack`, где anystack — default last-resort. `stack.use` задаёт порядок только пересечения с реально detected стеками: сужает и приоритизирует, но не назначает отсутствующий стек. Явно перечисленный `anystack` является реально applicable always-match и участвует ровно на позиции списка (`[anystack, node]` на Node-репозитории делает anystack primary); markerless корень без `stack.use` сохраняет отдельный `bootstrapNode` fallback.
- **Full profile:** primary единолично владеет блокирующим full-profile. После него идут гейты остальных detected стеков: read-only, с qualified именами `stack:gate`, стабильным порядком и non-blocking verdict. Они видимы в JSON/текстовом отчёте и выбираются общим `--only`/`--skip` matcher.
- **Historical single model through V-16a:** `sdd-verify --profile full` исполнял, а старый
  `gennady verify --plan --json` отображал один `AssembledFullProfile`. UV-11 intentionally moves the
  public `verify` facade to the accepted target DAG while `sdd-verify` receipts remain frozen; U4
  proves parity and removes this temporary compatibility split.
- **Boundary:** frozen legacy runtime; target planner не воспроизводит primary/tail.

### VERIFY-DL-3 — Go phase repair ограничен exact Target Files

- **Status:** active
- **Decision:** V-09 исполняет `fix` как `gofmt -w` только над `.go`-файлами из структурных Target Files. Он не запускает `go mod tidy`, не меняет `go.mod`/`go.sum` и не форматирует соседние `.go`-файлы. `type-check` отображается в literal plugin `go build` + `go vet`, `test` — в `go test`; `generate` drift и `gofmt -l` принадлежат только full-profile.
- **Why:** обзор трека §3.1.4 одновременно предлагал module-wide `go mod tidy` и требовал phase repair «только по Target Files». Эти требования несовместимы с действующим runtime write-zone: `tidy` может менять module manifests вне declared targets. Узкая acceptance V-09 и операторское решение выбирают exact-target repair; module maintenance должна быть отдельной явно владеющей фазой, а не скрытой частью formatter rung.

### VERIFY-DL-4 — Swift environment, project-owned Xcode argv и generated-output boundary

- **Status:** active
- **Decision:** Swift `environmentState` = hash отсортированного repo-relative набора Swift/Xcode/Tuist manifests+locks плюс успешные `swift --version` и `xcodebuild -version`; gate commands остаются только в `planState`. SwiftPM defaults допустимы только при root `Package.swift`; Xcode/Tuist workspace/scheme/destination задаёт `stack.swift` config. Phase `fix` работает по exact Target Files. Workspace mutation scan пропускает только реально gitignored output. `xccov` producer экспортирует canonical/current bounded `.xcresult`, созданный project-owned test gate, и сохраняет mtime bundle в JSON-report для честной freshness.
- **Why:** generic Xcode argv неизбежно угадывает project identity, полный hash DerivedData неприемлем на реальном cloud-ios, а новый JSON mtime после экспорта скрывал бы stale source относительно старого test bundle. Эти границы сохраняют ownership проекта, производительность и fail-closed evidence одновременно.
- **Eval fixture:** опубликованный cloud-ios commit `d9de0f7c16824aff043be8332818154d9ed00960` остаётся immutable; обязательный V-19 scope для долгих legacy build/test gates добавляется только deterministic overlay внутри isolated eval worktree перед переносом literals в Swift overrides.
- **Runtime validation: DEFERRED post-main-cutover / Swift UNVERIFIED prototype (approved 2026-10-13).** Future exact E-18 validation должна проверить exact `xccov` argv и JSON shape, duplicate source paths across targets, bundle-mtime freshness, единый active Xcode/`DEVELOPER_DIR`, реальные workspace/scheme/destination/runtime и resource cost. Это больше не release/main-cutover bar; consumer selected phase gates не отключены. UV-26 принимает только один `gennady.e18-exact-evidence.v2`: independent checker перепроверяет exact source/tree, clean cloud-ios identity, reviewed Xcode/coverage config, runner-owned SDD/group/process facts, production exact-SHA watcher, fresh `.xcresult` и embedded xccov payload. Collector выполняет host preflight до project/network/write и не мутирует remote; macOS 15+, Xcode 16.2 и Tuist 4.202.0 обязательны для этого future exact contract. Unit/contract tests зелёные, но fixture не является runtime proof E-18; optional supplied invalid evidence остаётся fail-closed.

### VERIFY-DL-5 / D-65 — Один Verify вместо двух движков и отдельного fix

- **Status:** accepted; cutover in progress through U1..U4.
- **Decision:** `gennady verify --phase <selector>` выполняет observe, repair, selective recheck и возвращает один typed report. Это universal SDD-agnostic surface: task flags, ticket reads/writes и EXECUTION_LOG persistence запрещены. Selector обязан быть объявлен preset/project YAML; core не выводит semantics из имени. Отдельного `gennady fix` нет; существующий `sdd-verify --task … --phase …` становится thin SDD facade, вызывает тот же engine и владеет SDD sinks.

### VERIFY-DL-6 / D-66 — Preset является одним DAG, phase является срезом

- **Status:** accepted; model materialized by UV-01, pure planner by UV-02, config composition by UV-03, Node target preset by UV-04, Go target preset by UV-05, Swift target preset by UV-06.
- **Decision:** plugin поставляет detector + `VerifyPreset` DAG + readiness/rule inputs. Arbitrary declared selectors выбирают tags + dependency closure; config перегружает preset. Gates/steps объявляются один раз, а selector не копирует command ladder. Zero-YAML обязателен для Node, Go и SwiftPM; Xcode/Tuist задаёт project identity.
- **UV-02 semantics:** local ids становятся `<plugin>:<local-id>`; unqualified refs остаются в plugin, qualified refs сохраняются. Include/exclude seeds получают полный deterministic dependency closure. Malformed/duplicate ids, mismatch, missing refs, cycles и unknown tags fail closed; planner ничего не исполняет.
- **UV-03/22 overlay:** builtin → detected facts → lossless legacy → target files, personal rc wins. Objects deep-merge, arrays replace, cwd repo-absolute, leaves retain provenance. Unknown schema/ref and non-lossless legacy reject overlay. UV-22 adds strict config-owned local steps, arbitrary tag selectors and composed SDD-kind mapping without external code loading.
- **UV-04 Node:** one DAG has observe, bounded repair, integration/coverage. Package-manager/script facts materialize direct argv; missing/unknown blocks without guessing. Repair requires normalized target files. Home isolation matches target+legacy loaders; runtime remains frozen.
- **UV-05 Go:** one DAG has generate drift-signal, build/vet, bounded lint/gofmt repair, convergence checks and unit. Exact `.go` targets bound `gofmt -w`; readiness covers only selected non-waived steps. Integration/coverage stay project-owned; legacy remains unchanged through U4.

### VERIFY-DL-7 / D-67 — Repair и readiness остаются честными

- **Status:** implemented through UV-11; WorkspaceGuard landed in UV-08, local execution/verdict in UV-09, bounded repair/selective invalidation in UV-10, and report projection/public target CLI in UV-11.
- **Decision:** каждый пишущий шаг объявляет effect, write boundary и invalidation; неожиданный write
  является `VIOLATION`, repair bounded и повторяет только инвалидированные проверки. Missing required
  capability даёт `BLOCKED`, explicit disable — видимый `WAIVED/DEGRADED`, не pass.
- **UV-03 representation:** disabled node stays in the composed DAG so dependents retain valid refs;
  a separate qualified waiver sidecar carries reason/source. UV-09 execution must not run that node,
  and UV-11 must project the sidecar as visible `WAIVED/DEGRADED` rather than success.

### VERIFY-DL-8 / D-68 — Scope-aware multistack замещает D-64 tail

- **Status:** implemented by UV-07 target planner; D-64 остаётся compatibility runtime до U4.
- **Decision:** блокируют все обнаруженные стеки, затронутые scope; non-blocking разрешён только явной
  reasoned project policy. Target architecture выбирает affected providers по `PhaseFacts`/artifacts,
  не primary stack; один selector может дать разные slices provider DAG. Empty target = all-scope;
  root config affects all selected providers; unowned scope never passes vacuously. `stack.use`
  остаётся compatibility detection filter и не назначает отсутствующий provider.

### VERIFY-DL-9 / D-69 — Remote Verify закрепляет pipeline exact SHA

- **Status:** implemented by UV-15..17 in U5.
- **Decision:** `phase=ci` доказывает pushed HEAD, находит pipeline exact SHA, закрепляет provider
  workflow/definition + immutable run id, ждёт terminal state и сохраняет jobs/log evidence. Если
  exact SHA имеет несколько distinct definitions без explicit selection, Verify fail-closed с
  `REMOTE_PIPELINE_AMBIGUOUS`; reruns одной definition выбираются newest deterministically, после
  чего watcher опрашивает только pinned immutable id. Origin, который не доказывает GitHub/GitLab,
  остаётся readiness `BLOCKED`; self-hosted GitLab требует GitLab-identifying host. Автоматический
  rollback/force-push не входит в контракт. `REMOTE_SUCCESS` — единственный successful terminal;
  failed/canceled/manual/skipped, timeout, provider availability/auth/rate-limit, ambiguity и SHA
  mismatch остаются различимыми typed состояниями и никогда не превращаются в implicit pass. Общий
  deadline/AbortSignal ограничивает каждый in-flight provider request и sleep использует remaining
  deadline. Jobs ограничены, failure-equivalent job-log evidence имеет точный общий byte budget,
  redaction и content digest. Один run-scoped watcher result разделяется всеми affected provider
  `ci` nodes. SDD facade сохраняет exact provider/SHA/pipeline trust из того же report; standalone
  Verify остаётся persistence-free. Dirty source переносится через
  [remote source manifest](./remote-source-manifest.md) + tests, не raw cherry-pick.

### VERIFY-DL-10 / D-70 — Динамические правила имеют один resolver и read-only CLI

- **Status:** accepted; canonical CLI/rules contract lives in [rules.spec.md](../rules/rules.spec.md),
  implementation deferred to U6.
- **Decision:** embedded lexical `<Meta>` headers в самих prompt files и один `RuleResolver` заменяют
  former central registry после entry-by-entry metadata/equivalence proof. Prompt не XML; XML validators
  запрещены. `gennady rules list/show/resolve` не запускает steps и не пишет receipts;
  `resolve`, `verify --plan`, фактический report и SDD sink разделяют один snapshot digest.

### VERIFY-DL-11 — SDD kind и Verify selector являются разными open vocabulary

- **Status:** accepted amendment; implemented by UV-22 before UV-13.
- **Decision:** every built-in preset maps arbitrary SDD phase kinds to declared Verify selectors as
  zero-YAML defaults; project YAML overlays/overrides those entries with per-key provenance. Core
  assigns no semantics from selector spelling. `sdd-task` resolves the composed mapping and emits one
  exact SDD facade invocation; facade invokes the universal engine; agent never chooses individual
  gates/steps. Unresolved fails only after composition. UV-22 owns
  default/override/arbitrary-selector fixtures and becomes a dependency of
  UV-13. Omitted `--phase` selecting `full` is an explicit compatibility/default-entry rule, never
  general name-based inference.

### VERIFY-DL-12 — PhaseFacts freezes rules before work and independently selects Verify providers

- **Status:** accepted by operator 2026-09-26; implementation precedes UV-12E/UV-13.
- **Decision:** SDD dispatch classifies open-vocabulary `PhaseFacts`, resolves and freezes exact rule
  bodies/snapshot before agent work, and passes the same digest to Verify and SDD evidence. The same
  facts independently select executable providers; rule files never register commands. Mixed
  language/tool scope selects the union, every affected provider blocks, and missing required
  provider is visible `BLOCKED`.
- **Ordering:** embedded RuleRegistry/header parser → PhaseFacts/classifier → deterministic resolver
  → atomic embedded-entry migration + SDD RuleSnapshot integration → UV-12E journal → UV-13 cutover.
  No rules-layer legacy or partial compatibility mode exists.
- **Legacy boundary:** UV-24 removes runtime byte projection; historical receipt parsing remains
  validation-only and is not a default for new presets.
- **UV-20S projection:** SDD dispatch owns the one `gennady.rule-snapshot.v1` object. Universal
  Verify may receive that already-frozen object and must put the same object/digest in
  `VerificationContext.rules` and `VerifyRunReport.rules`; it never reloads sources or reruns rule
  semantics. Standalone Verify without SDD context keeps its deterministic empty pre-resolver
  snapshot and remains persistence-free. Canonical serialization rejects absolute source identity
  and is independent of locale, discovery order and map insertion.

### VERIFY-DL-13 — Project Verify extensions are data-only

- **Status:** accepted by operator 2026-09-29; implemented by UV-23.
- **Decision:** built-in `StackPlugin` implementations remain bundled trusted code. Project config
  may add arbitrary selectors and complete declarative `VerifyStep` values, including direct argv
  for arbitrary CLI commands. Those commands become executable only after strict config validation,
  preset composition and common-plan validation, and run only through the common executor with
  `shell:false`, readiness, timeout, WorkspaceGuard/write boundaries and bounded evidence.
- **Forbidden surface:** `verify:` declarations for executable plugin paths, packages, URLs,
  loaders, modules, entry points or dynamic imports fail closed before import or spawn. Core has no
  project/npm/URL plugin discovery fallback and no second plugin-specific runtime.
- **Evidence:** the selected plan/report identifies the qualified custom step and its safe winning
  config provenance. Raw argv/env remain redacted or represented by bounded identities under the
  existing report-safety contract.
- **Rejected alternatives:** npm-installed executable plugins, project-code dynamic import and a
  parallel trust/version/isolation runtime. Future extension work may expand the declarative schema,
  but cannot bypass the common planner/executor boundary without a new operator decision.

### VERIFY-DL-14 — Stale workspace lock recovery never overwrites user work

- **Status:** accepted by operator 2026-12-06 as a direct repair of the opaque
  `VERDICT VIOLATION` incident after a killed staged-candidate pre-commit run.
- **Decision:** a workspace lock whose owner process is gone is claimed by atomic rename and then
  recovered by mode. Only exclusive workspace mode restores the full checkpoint. Shared and
  staged-candidate modes prove the captured tree/index/refs are unchanged; unchanged state is only
  discarded (nothing was applied), while any drift is reported as typed
  `VERIFY_WORKSPACE_STALE_LOCK` with the exact drifted paths and retained lock/checkpoint for
  operator recovery. The guard never restores staged-candidate state over user edits and never
  resets refs.
- **Report contract:** the dominant terminal problem is now part of `VerifyRunReport.problem`
  (code/message/optional stepId), printed before the verdict in text and kept path/secret-safe in
  the machine projection. A blocked/violation run with zero step results can therefore never surface
  as a bare verdict again.
- **Worktree isolation:** the lock and checkpoint live in the per-worktree git directory, so linked
  worktrees on different branches never block each other; only the same worktree serializes.
- **Owner classification:** the lock records `host` and `startedAt`. A live pid that started after
  `startedAt` proves pid reuse and is treated as dead. A lock from another host is `unknown`: a
  staged candidate is still compared by state, while workspace restore refuses. When the platform
  cannot report the process start time, the owner is `unproven`: the guard fails closed with a typed
  `VERIFY_WORKSPACE_LOCKED` naming the lock and an explicit cleanup command, never an endless wait.
- **Pre-commit refusal:** a staged preflight never restores a workspace-mode checkpoint, because the
  staged commit candidate is the user's work; a stale workspace lock yields typed
  `VERIFY_WORKSPACE_STALE_LOCK` with the checkpoint location and cleanup instead.
- **Claim protocol:** recovery renames the stale lock and immediately publishes a `restoring`
  canonical lock before any mutation, so a concurrent recovery cannot start in the window and a
  SIGKILL cannot leave an undiscoverable state; claim ENOENT retries through a bounded acquisition
  loop, orphaned `.recovery-*` claims are adopted or diagnosed, and dead-owner claims are collected.
- **Linked worktrees:** lock and checkpoint live in the worktree-owned git directory, which for a
  linked worktree is outside the worktree root; operator text renders there paths as
  `<git-dir>/…` and cleanup commands use `$(git rev-parse --git-dir)/…`, so remediation is copyable
  in every worktree and no host-absolute path leaks into text or JSON.
- **Moved or pruned worktree:** a lock whose recorded root no longer matches the current worktree is
  validated by relative paths for staged-candidate state and discarded when unchanged; workspace
  checkpoint restore across a moved/pruned root is refused with an actionable cleanup command.
- **Rejected alternatives:** automatic restore of a drifted staged candidate (clobbers user work),
  silent lock deletion (hides the crash), and dropping the problem field from the report (the
  incident's root cause).

### VERIFY-DL-15 — Guarded identity is HEAD plus step-window local refs; remote refs are external

- **Status:** accepted as the repair of two real incidents: (a) a parallel agent's branch creation /
  fetch aborted a valid staged-candidate run with `VERIFY_WORKSPACE_STALE_LOCK`; (b) a ref-mutating
  tool shim must not be able to rewrite repository identity while its step runs.
- **Decision:** attribution is window-based. HEAD bytes + resolved HEAD are always guarded identity:
  any HEAD drift is fatal, automatic ref rollback is forbidden and the lock/checkpoint is retained
  for operator recovery. Inside a guarded step window (`beginStep` captures `refs/**`; `finishStep`
  compares), a changed **local** ref (`refs/heads/**`, `refs/tags/**`, etc.) is attributed to that
  step because its process tree ran in that window and no other author can be proven: the run fails
  closed with `VERIFY_WORKSPACE_REPOSITORY_MUTATION`, files/index are not touched, and the checkpoint
  plus the leaked ref are retained. `refs/remotes/**` is external: only fetch/push writes it, so a
  parallel worktree's fetch/push never fails a step. Changes outside a step window (between steps,
  during stale-lock recovery, while releasing) are never attributed by construction — the next step
  re-baselines its window — so recovery compares only HEAD and proceeds despite other ref activity;
  every non-guarded ref change is reported as context, never rolled back.
- **Consequence:** `mutationsBetween` keeps files/index/HEAD; attributed step refs are added as
  non-allowed mutations. `workspaceMatchesCheckpoint` (staged recovery) and `restoreCheckpoint`
  compare HEAD only. The external-ref list is emitted in fatal messages as diagnostic context.
- **Risk accepted:** a concurrent local branch/tag creation that happens to land inside a step
  window is indistinguishable from a step mutation and fails that step closed (operator clears the
  lock). Remote-tracking refs remain fully external; a step that deliberately runs `git fetch`/
  `git push` as a custom command is not supported by this attribution model.
- **Rejected alternatives:** treating all refs as fatal (incident (a)); treating all refs as external
  (incident (b), a tool could rewrite a branch unnoticed); argv-based attribution (a tool can spawn
  git indirectly); resetting refs automatically (would clobber a concurrent agent).

### VERIFY-DL-16 — Repair write boundaries are derived from the resolved scope

- **Status:** accepted with the scope-fidelity audit (task `task-9`).
- **Decision:** a repair step's `writes` boundary must equal the scope its command actually operates
  on, and a write outside that declared boundary is a typed violation (the guard's existing
  fail-closed check). **Changed in this branch: Rust only.** Rust `cargo fmt -p`/`clippy --fix`
  boundaries now derive from the resolved package scope (`pkg/**/*.rs`; a root package is narrowed to
  its own source trees with member directories excluded); `**/*.rs` remains only for the explicit
  workspace scope. The other stacks are unchanged by this decision and are recorded here honestly
  rather than as a claim: Swift repair is already exact Target Files; Go `gofmt -w` writes exact
  targets while `golangci-lint --fix` is package-scoped; Node repair argv receives explicit Target
  Files, but its declared boundary is still project-wide (`sourceWrites`/`formatWrites`), so the
  declared boundary cannot prove a script stayed inside the selection — a pre-existing gap left for
  a follow-up that can verify the script-forwarding contract. The guard already fails closed on a
  write outside a declared boundary; this decision removes the _silent_ allow of over-broad
  boundaries where the declaration was made truthful. An unknown Rust member widens conservatively
  rather than rejecting a legitimate repair, and tools that cannot be file-constrained (clippy
  `--fix`) are allowed only at package level.
- **Why:** the Rust preset declared `**/*.rs` while its commands were package-scoped, so a tool that
  leaked into a sibling package would have been silently accepted. Scope fidelity must be a property
  of the declaration, not of reviewer attention; where the declaration cannot yet be truthful, that
  gap is recorded instead of asserted closed.
- **Rejected alternatives:** leaving broad globs as "defense is unnecessary because cargo doesn't
  leak"; narrowing the command to files when cargo has no file-scoped interface; and restoring
  out-of-scope writes silently instead of reporting paths.

### VERIFY-CP-1 — Evidence/Receipt operator checkpoint

- **Status:** **ACKED; embedded rules/snapshot integration and corrective UV-22 boundary precede
  UV-12E, then all three block UV-13.**
- **Decision:** after task identity and exact writable log target validation, every SDD Verify
  attempt owns one append-only ticket `EXECUTION_LOG` entry created before planning/readiness/spawn.
  It atomically moves from `RUNNING` to
  `PASS|FAIL|BLOCKED|ENV_FAIL|TIMEOUT|VIOLATION|CANCELLED`; deterministic recovery alone marks orphan
  `RUNNING` as `INTERRUPTED`. Failure before a valid log identity is a CLI diagnostic with no false
  persistence claim. Active runner ownership blocks a second attempt without changing the first;
  only proven dead/stale ownership permits INTERRUPTED recovery. The compact human line is limited
  to run/phase/selector/state, steps `x/y`,
  per-test-step minimum counts and duration; bounded/redacted detail remains in the CLI report.
- **Machine identity:** the structured entry contains run id/timestamps, exact HEAD,
  uncommitted-state-aware worktree/scope digest, plan digest, preset/config provenance digest and
  rules digest. Relevant drift invalidates a prior pass. Human/machine scalar projections are
  bounded and fail closed on controls, absolute paths or secret-like material; the journal never
  stores unsafe authored provenance while reporting a terminal VIOLATION.
- **Stats:** each test step declares `required|optional|none`; built-in unit/integration default to
  required. Missing required capability blocks readiness; missing/malformed promised stats after
  execution is a violation. Normalized minimum is executed/passed/failed/skipped plus
  protocol/runner provenance.
- **Trust:** ordinary local selectors accept explicit `local-runner`; final `ci` requires U5 remote
  provider proof for exact pushed SHA and immutable pipeline identity. Local evidence is
  deterministic runner-owned validation, not cryptographic/tamper-proof.
- **Legacy boundary:** runtime byte projection is removed; the current journal never infers legacy
  command/order semantics.
- **Implementation gate:** UV-12E owns evidence model, local SDD facade journal, stats, freshness and
  trust projection. UV-13 starts only after embedded RuleRegistry/PhaseFacts/RuleSnapshot integration,
  corrective UV-22 boundary and UV-12E land and pass review.

</details>

<!--/SECTION:MODULE_DECISION_LOG-->

<!--SECTION:INTER_MODULE_DEPENDENCIES-->

## 10. Inter-Module Dependencies

- **Depends on:** None (перенесённый код пока изолирован — см. Overview, §2)
- **Scope Reference (cross-scope):** None
- **Provides to:** [sdd-verify](../sdd-verify/sdd-verify.spec.md) (node, anystack, golang и swift presets подключены к фазовой/full модели), [sdd-state](../sdd-state/sdd-state.spec.md) (общий stack detection/readiness), `testcov` (Swift xccov adapter)

```mermaid
graph TD
  verify["verify"] -- "V-08: anystack preset + config gates" --> sdd-verify["sdd-verify"]
  verify -- "V-09: Go preset/readiness/environment" --> sdd-verify
  verify -- "V-11: Swift preset/readiness/xccov" --> sdd-verify
  verify -- "V-03/V-04/V-04a/V-07: gate contracts/config preflight" --> sdd-verify
  verify -- "V-05: STACK=/STACK_SOURCE=" --> sdd-state["sdd-state"]
```

_Кто подключит `verify` к своему ладдеру и какая задача проведёт это ребро._

<!--/SECTION:INTER_MODULE_DEPENDENCIES-->

<!--SECTION:HANDOFF-->

## 11. Handoff to Tasks

- **Node target files created by UV-04:** `plugins/node/{node-project.logic,node-script.logic,node-target.logic,node-plugin,node-planner}.ts`
  plus zero-YAML tests; Go/Swift provide the same target facet. UV-07 connects all three through
  `resolve-multistack.ts`; U3 owns execution and legacy remains unchanged through U4 parity.
- **UV-07 planner tests:** `shared/verify/__tests__/multistack-planner.test.ts` cover conservative
  scope, detected intersection/order, cross-plugin closure, policy and anystack fallback.
- **U4 batch queue:** corrective UV-22 keeps declarative selectors/mapping but moves task flags to
  the SDD facade. Embedded RuleRegistry/header parser, PhaseFacts, deterministic RuleResolver and
  SDD RuleSnapshot integration follow before UV-12E. UV-12E implements the facade-owned journal,
  stats, freshness, trust and active-owner serialization; only then UV-13 may cut phase-agent/
  directive surfaces over, and UV-14 may remove the compatibility ladder.
- **Required boundary tests:** standalone Verify rejects `--task`/`--sdd-phase` and leaves a ticket
  byte-identical; the SDD facade persists success, failure and retained attempt history from the
  same report; live owner blocks unchanged and proven orphan alone becomes INTERRUPTED. Mixed
  TS+Go+CSS/Bash facts select every available provider and visibly block a missing required one;
  identical facts keep one RuleSnapshot digest across rules resolve, dispatch, report and sink.
- **Target config files created by UV-03:** `shared/verify/config/**` and
  `shared/verify/planning/compose-presets.ts`; the existing stack loader/runtime is unchanged.
- **Config contract tests:** `shared/verify/__tests__/verify-config.test.ts`;
  UV-04 owns `npmScript` materialization with detected package-manager facts, UV-22 connects custom
  steps/selectors and SDD mapping, and UV-24 removes the migration adapter.
- **Target planner files created by UV-02:** `shared/verify/planning/{validate-plan,resolve-dependencies,select-phase}.ts`
  plus typed `verify-plan.error.ts`; no executor/config/preset conversion is part of this task.
- **Planner contract tests:** `shared/verify/__tests__/verify-planning.test.ts`; later preset tasks
  UV-04..06 must supply their own zero-YAML slice fixtures.
- **Stack dependencies:**
  - Language: `typescript` (резолвится в `ai/directives/coding/typescript-rules.xml`)
  - Test framework: `node:test` (резолвится в `ai/directives/testing/baseline-testing.xml`)
- **Module Rules Additions:** None

  | Rule | Category | Source |
  | ---- | -------- | ------ |
  | None | —        | —      |

- **Open risks & validation needs:**
  - Legacy `StackRun`/`VerifyReport` (§6) remain distinct from target `VerifyRunReport`. UV-11 deleted
    the transient `VerifyPlanDocument` facade instead of adopting these unused MAIN-era shapes;
    remove them with compatibility cleanup if U4 parity finds no real consumer.
  - `validateStackConfig`/`ConfigSectionLoad`/`allOf` (§6) — **закрыто по факту V-07:** подключение `loadStackConfig` не добавило новую текстовую ссылку на эти три символа (только исполняет их на реальном CLI-пути, доказано e2e); владелец не назначен — снимается, когда появится прямой второй call site.
  - `unmatchedGateOverrides` (§6) остаётся без владельца; `applyStackConfig` снят с waiver после реального D-64 вызова из assembled full-profile.
  - `C`/`I`/`Bad` (§6) — структурный false-positive source-policy `yagni` на `e2e/fixtures/**`; если V-09 не даст реального второго упоминания, нужна отдельная задача на сужение `yagni` (вне этой волны).

<!--/SECTION:HANDOFF-->
