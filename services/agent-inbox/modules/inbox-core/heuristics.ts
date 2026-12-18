// @file: Diff-smell heuristic catalog — surface-reads ADDED lines and turns "smells" (magic tokens,
//   hardcoded UI text, magic numbers, secrets…) into per-track REVIEW OBLIGATIONS (not findings).
//   Includes project-capability detection (e.g. i18n presence) so requirements suggest the RIGHT fix.
// @consumers: inbox-core/context-builder (buildTrackContext), inbox-review-plan (scaffold + validate)
// @tasks: dynamic track-enrichment (agent-inbox)

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** @purpose Track that must answer a requirement. `review` = inline combined track. */
export type HeuristicTrack =
  | 'docs'
  | 'logic'
  | 'ui'
  | 'tests'
  | 'config'
  | 'contract'
  | 'security'
  | 'review';

/** @purpose Detected project capabilities that change how a requirement is phrased. */
export type ProjectCapabilities = {
  /** @purpose true when the project has i18n infrastructure (locales dir or an i18n dependency). */
  i18n: boolean;
  /** @purpose true when the project looks Local First (local DB / offline / sync dependencies). */
  localFirst: boolean;
};

/** @purpose One review obligation injected into a track's task file. The worker must answer it. */
export type InjectedRequirement = {
  /** @purpose Stable rule id, e.g. `DYN-TOKEN-TIME` (used by the validation coverage gate). */
  id: string;
  /** @purpose Track that must answer. */
  track: string;
  /** @purpose Repo-relative file path of the sniffed added line. */
  file: string;
  /** @purpose New-file line number of the sniffed added line. */
  line: number;
  /** @purpose Trimmed added line (evidence, ≤140 chars). */
  snippet: string;
  /** @purpose What to verify. */
  requirement: string;
  /** @purpose How to fix it correctly (loaded as extra guidance). */
  guidance: string;
  /** @purpose False-positive exemption to check before reporting. */
  counterCheck: string;
  /** @purpose Severity if the worker turns this into a finding. */
  severity: 'blocker' | 'major' | 'minor' | 'trivial';
};

type HeuristicRule = {
  id: string;
  /** @purpose Tracks the rule belongs to; `review` inline matches any list. */
  tracks: HeuristicTrack[];
  /** @purpose File glob (tested against repo-relative path). */
  glob: RegExp;
  /** @purpose Added-line pattern. */
  added: RegExp;
  /** @purpose Exemptions — if any matches, the rule does not fire. */
  not?: RegExp[];
  requirement: string;
  guidance: string;
  /** @purpose i18n-style fallback when the project lacks the capability. */
  requirementWhenUnsupported?: string;
  guidanceWhenUnsupported?: string;
  /** @purpose False-positive exemption to check before reporting. */
  counterCheck: string;
  severity?: InjectedRequirement['severity'];
};

const TS_OR_UI = /\.(?:svelte|tsx?|jsx?|vue)$/;
const TS_ONLY = /\.(?:tsx?|jsx?)$/;
const STYLE = /\.(?:css|scss|sass|less|svelte)$/;
const TEST = /(?:\.test\.|\.spec\.|__tests__|fixtures?\/)/;

const TOKEN_GUIDANCE =
  'UI-значения (тайминги/цвета/отступы/слои) — через CSS-токены `var(--…)`, не литералом; код не несёт презентационные константы.';
const I18N_GUIDANCE =
  'В коде — абстрактное семантическое состояние/ключ; текст рендерится в UI по нему, а не inline-литералом.';

/**
 * @purpose Declarative catalog of diff smells → review obligations.
 * @invariant Each rule is a QUESTION to verify, never an automatic finding; the worker proves/refutes.
 */
export const HEURISTIC_RULES: HeuristicRule[] = [
  // ── 1. Design tokens (ui) ────────────────────────────────────────────────
  {
    id: 'DYN-TOKEN-TIME',
    tracks: ['ui', 'review'],
    glob: STYLE,
    added:
      /\b(?:transition|animation|animation-duration|transition-duration|transition-delay)\b[^;{}]*\b\d+(?:\.\d+)?m?s\b/i,
    not: [/var\(--/, /--[\w-]+\s*:/],
    requirement: 'Длительность анимации задана литералом — проверить CSS-токен.',
    guidance: TOKEN_GUIDANCE,
    counterCheck:
      'Одноразовое значение вне дизайн-системы? Обосновать в спеке; иначе — находка (не хардкод).',
    severity: 'minor',
  },
  {
    id: 'DYN-TOKEN-COLOR',
    tracks: ['ui', 'review'],
    glob: STYLE,
    added: /(?:#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\()/i,
    not: [/var\(--/],
    requirement: 'Цвет задан литералом — проверить токен палитры.',
    guidance: TOKEN_GUIDANCE,
    counterCheck:
      'Значение из существующего токена/динамическое (из данных)? Объяснить; иначе — находка.',
    severity: 'minor',
  },
  {
    id: 'DYN-TOKEN-SPACE',
    tracks: ['ui', 'review'],
    glob: STYLE,
    added:
      /\b(?:margin|padding|gap|row-gap|column-gap|top|right|bottom|left|inset|z-index|box-shadow)\b[^;{}]*\b\d+(?:\.\d+)?(?:px|rem|em)\b/i,
    not: [/var\(--/, /\b(?:0|100%|auto)\b/],
    requirement: 'Отступ/слой/тень заданы литералом — проверить токен spacing/z-index/shadow.',
    guidance: TOKEN_GUIDANCE,
    counterCheck: 'Значение вычислено или одноразовое по дизайну? Обосновать; иначе — находка.',
    severity: 'minor',
  },
  {
    id: 'DYN-TOKEN-IN-CODE',
    tracks: ['ui', 'review'],
    glob: TS_ONLY,
    added: /(?:#[0-9a-f]{3,8}\b|\b\d+(?:\.\d+)?m?s\b|\brgba?\()/i,
    not: [/var\(--/, /^\s*(?:\/\/|\*)/, /(?:test|spec)\./],
    requirement:
      'UI-значение (цвет/тайминг) задано в коде — проверить, не должно ли оно быть токеном.',
    guidance: TOKEN_GUIDANCE,
    counterCheck: 'Это не презентационное значение (данные/парсер)? Объяснить; иначе — находка.',
    severity: 'minor',
  },
  // ── 2. i18n / UI text (ui/review) ────────────────────────────────────────
  {
    id: 'DYN-I18N-TEXT',
    tracks: ['ui', 'review'],
    glob: TS_OR_UI,
    added: /(['"])(?=[^'"]*[A-Za-zА-Яа-яЁё]{2})(?=[^'"]*\s)[^'"]{3,}\1/,
    not: [
      /(?:console\.|logger\.|throw new|new Error|import\s|from\s|require\(|\bt\(|i18n|translate)/,
      /\b(?:px|rem|rgb|rgba|hsl|https?:|application\/|text\/|utf-8)\b/i,
      /(?:^|\/)e2e\//,
      /(?:mock|seed|fixture)/i,
      TEST,
    ],
    requirement: 'Пользовательский текст зашит — вынести в i18n-ключ, UI рендерит по ключу.',
    guidance: I18N_GUIDANCE,
    requirementWhenUnsupported:
      'Пользовательский текст зашит, а i18n в проекте НЕ обнаружен — не хардкодить: вынести семантическое состояние/ключ в код, текст рендерить в UI.',
    guidanceWhenUnsupported:
      'Предложи конкретный путь: (а) ввести i18n отдельным шагом (не блокирует MR); (б) минимум — enum/ключ состояния + маппинг UI→текст. Не зашивать строку и не требовать i18n вслепую.',
    counterCheck:
      'Техническая строка (лог/ошибка/идентификатор/формат)? Тогда исключение; UI-текст — находка.',
    severity: 'major',
  },
  {
    id: 'DYN-I18N-ARIA',
    tracks: ['ui', 'review'],
    glob: TS_OR_UI,
    added:
      /\b(?:aria-label|aria-description|alt|title|placeholder)\s*[:=]\s*['"][^'"]*[A-Za-zА-Яа-яЁё]{2}/,
    not: [/\bt\(|i18n|translate/],
    requirement: 'aria-label/alt/title/placeholder задан литералом — i18n + доступность.',
    guidance: I18N_GUIDANCE,
    requirementWhenUnsupported:
      'aria-label/alt/title литералом, i18n в проекте нет — вынести текст в состояние/ключ, UI рендерит по нему.',
    guidanceWhenUnsupported: I18N_GUIDANCE,
    counterCheck: 'Значение из данных/перевода? Тогда исключение; UI-литерал — находка.',
    severity: 'minor',
  },
  // ── 3. Config / flags / magic numbers (logic/config) ─────────────────────
  {
    id: 'DYN-MAGIC-NUM',
    tracks: ['logic', 'config', 'review'],
    glob: TS_OR_UI,
    added:
      /\b(?:setTimeout|setInterval|timeout|delay|ttl|retry|retries|backoff|limit|max[A-Z]\w*|min[A-Z]\w*|slice\(|pageSize|batchSize|threshold)\b[^\n]*\b\d{2,}\b/,
    not: [/\bconst\s+[A-Z][A-Z0-9_]+\s*=/, /_MS\b|_SECONDS\b|_LIMIT\b/],
    requirement: 'Магическое число в таймауте/ретрае/лимите — именованная константа/конфиг.',
    guidance: 'Значение — в конфиг/именованную константу; к UI-зависимым таймингам — CSS-токен.',
    counterCheck:
      'Значение уже именовано или это тривиальный 0/1? Тогда исключение; голый литерал — находка.',
    severity: 'minor',
  },
  {
    id: 'DYN-FLAG',
    tracks: ['logic', 'config', 'review'],
    glob: TS_OR_UI,
    added: /\b(?:FEATURE_[A-Z0-9_]+|featureFlag|isFeatureEnabled|flags?\.[a-zA-Z])\b/,
    requirement:
      'Новое поведение завязано на флаг/ветку — проверить необходимость флага, rollout и диагностируемость выбора (почему ветка включилась).',
    guidance:
      'Флаг — из общего реестра; поведение за ним, а не размазано по коду; выбор ветки оставляет след в штатном logger/метриках (ветка + причина/вход), без секретов/PII.',
    counterCheck:
      'Флаг уже есть и покрыт? Тогда исключение; новый rollout без флага — повод для находки.',
    severity: 'minor',
  },
  {
    id: 'DYN-CONFIG-ENV',
    tracks: ['config', 'logic', 'review'],
    glob: TS_OR_UI,
    added: /(?:https?:\/\/[^\s'"]+|\b(?:host|endpoint|baseUrl|apiUrl|apiHost)\b\s*[:=]\s*['"])/,
    not: [/\/\/\s*(?:example|test|todo)/i, /\.test\./],
    requirement: 'URL/host/endpoint задан литералом — вынести в конфиг/окружение.',
    guidance: 'Боевые адреса — из конфига/env; литерал в коде — хардкод.',
    counterCheck:
      'Ссылка в документации/комментарии или тестовая фикстура? Тогда исключение; боевой хардкод — находка.',
    severity: 'major',
  },
  // ── 4. Security / a11y / tests ───────────────────────────────────────────
  {
    id: 'DYN-SECRET',
    tracks: ['security', 'logic', 'config', 'review'],
    glob: TS_OR_UI,
    added:
      /\b(?:token|secret|api[_-]?key|password|passwd|private[_-]?key)\b\s*[:=]\s*['"][^'"]{8,}/i,
    not: [/['"]\s*['"]/, /process\.env|import\.meta\.env/],
    requirement: 'Похоже на зашитый секрет/ключ — проверить немедленно.',
    guidance: 'Секреты — только из env/секрет-хранилища, никогда литералом в коде.',
    counterCheck:
      'Это имя переменной или ссылка на env? Тогда исключение; литерал-секрет — blocker.',
    severity: 'blocker',
  },
  {
    id: 'DYN-A11Y',
    tracks: ['ui', 'review'],
    glob: TS_OR_UI,
    added: /\b(?:role\s*=|tabindex\s*=|aria-[a-z-]+\s*=|on:keydown|addEventListener\(\s*['"]key)/,
    requirement: 'Затронута доступность (роль/фокус/клавиатура) — проверить a11y-инварианты.',
    guidance: 'role/aria/focus — по гайду доступности; интерактив клавиатурно достижим.',
    counterCheck:
      'aria/role из существующего компонента? Тогда исключение; новый интерактив без a11y — находка.',
    severity: 'minor',
  },
  {
    id: 'DYN-TEST-SLEEP',
    tracks: ['tests', 'review'],
    glob: /(?:\.test\.|\.spec\.|\.e2e\.|__tests__|fixtures?\/)/,
    added: /\b(?:sleep|waitForTimeout|setTimeout)\s*\(/,
    not: [/fakeTimers|useFakeTimers|vi\.useFakeTimers|jest\.useFakeTimers/],
    requirement: 'Тест использует реальную паузу — проверить детерминизм (фейк-таймеры/событие).',
    guidance: 'Детерминизм: событие/фейк-таймеры вместо sleep.',
    counterCheck:
      'Это интеграционный e2e, где реальная пауза оправдана? Обосновать; unit — находка.',
    severity: 'minor',
  },
  {
    id: 'DYN-TEST-DATA',
    tracks: ['tests', 'security', 'review'],
    glob: TEST,
    added: /\b(?:[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|(?:\+?\d[\s-]?){10,})/,
    requirement: 'Тестовые данные похожи на реальный PII/контакт — проверить синтетичность.',
    guidance: 'Фикстуры — синтетические (example.com), без прод-PII.',
    counterCheck:
      'example.com/очевидно-синтетический адрес? Тогда исключение; прод-подобный PII — находка.',
    severity: 'major',
  },
  {
    id: 'DYN-LOG',
    tracks: ['logic', 'ui', 'review'],
    glob: TS_OR_UI,
    added: /\bconsole\.(?:log|warn|error|debug|info)\s*\(/,
    requirement:
      'Прямой console.* — проверить общий logger (структурные логи, категории, контекст решения).',
    guidance:
      'Логи — через общий logger с категорией, не console.* в продуктовом коде; логика выбора/переключения фиксирует ветку и причину.',
    counterCheck:
      'Тест/CLI-вывод/отладка за флагом? Тогда исключение; продуктовый код — повод для находки.',
    severity: 'minor',
  },
  {
    id: 'DYN-DATA-MIGRATION',
    tracks: ['logic', 'config', 'review'],
    glob: /(?:migration|migrations|schema|\.sql$)/i,
    added:
      /\b(?:ALTER\s+TABLE|CREATE\s+TABLE|DROP\s+(?:COLUMN|TABLE)|ADD\s+COLUMN|RENAME|schema_version|user_version|migrate|backfill)\b/i,
    requirement: 'Изменение схемы/миграции — проверить обратную совместимость и rollback.',
    guidance: 'Миграции вперёд+назад без потери данных; старые записи читаются; поэтапный rollout.',
    counterCheck: 'Пустая/тестовая миграция без эффекта? Обосновать; иначе — находка.',
    severity: 'major',
  },
  {
    id: 'DYN-CONCURRENCY',
    tracks: ['logic', 'review'],
    glob: TS_OR_UI,
    added:
      /\b(?:Mutex|Semaphore|AbortController|AbortSignal|Promise\.race|Promise\.allSettled|lock\(|unlock\(|concurren|in-flight|reentran)/i,
    requirement: 'Затронута конкурентность/отмена — проверить гонки, отмену, lost update.',
    guidance: 'Один писатель/лок; идемпотентность; отмена через AbortSignal; не терять обновления.',
    counterCheck: 'Код очевидно последовательный? Объяснить; иначе — анализ гонок.',
    severity: 'major',
  },
  {
    id: 'DYN-PERF-N1',
    tracks: ['logic', 'review'],
    glob: TS_OR_UI,
    added:
      /\b(?:for|while|\.map|\.forEach)\b[^\n]*\b(?:await|find|query|fetch|request|getHistory|getMessages)\b/i,
    requirement: 'Запрос/await в цикле — возможный N+1; проверить batch/один проход.',
    guidance: 'Батчить запросы; один проход; кэш; ранний выход вместо запроса на элемент.',
    counterCheck: 'Набор малый/ограниченный по контракту? Обосновать; иначе — находка.',
    severity: 'major',
  },
  {
    id: 'DYN-API-COMPAT',
    tracks: ['contract', 'logic', 'review'],
    glob: TS_OR_UI,
    added: /\b(?:@deprecated|BREAKING|deprecated|semver)\b|\bexport\s+(?:type|interface)\s+\w+/,
    requirement: 'Публичная поверхность/контракт изменён — проверить semver и совместимость.',
    guidance: 'Не ломать публичный API; deprecation вместо удаления; обновить спеки/типы.',
    counterCheck: 'Символ внутренний (не публичный)? Тогда n/a; публичный — сравнить с релизом.',
    severity: 'minor',
  },
  {
    id: 'DYN-PII',
    tracks: ['security', 'logic', 'tests', 'review'],
    glob: TS_OR_UI,
    added:
      /\b(?:email|phone|passport|snils|inn|cardNumber)\b\s*[:=]\s*['"]|logger\.(?:info|warn|error)\([^)]*(?:email|phone|token|password)/i,
    requirement: 'PII в данных/логах — проверить маскирование и отсутствие утечки.',
    guidance: 'PII не логировать; маскировать; фикстуры синтетические; не в открытом виде.',
    counterCheck: 'Уже маскировано/синтетика? Тогда n/a; иначе — находка.',
    severity: 'major',
  },
  {
    id: 'DYN-SPEC-DRIFT',
    tracks: ['contract', 'logic', 'review'],
    glob: /(?:^|\/)specs\/.*\.md$/,
    added:
      /\b(?:status\s*:|implemented|TO-BE|D-\d{3}|✅|🟡|❌|источник|source|обеща|сохраня|прежн|previous)\b/i,
    requirement:
      'Спека изменена — проверить, что действующий контракт (статус/решение) соответствует коду на head.',
    guidance:
      'Спека = действующий контракт; статусы implemented/TO-BE/✅🟡❌ не врут; D-XXX уникальны; сверь spec:строка ↔ код:строка.',
    counterCheck: 'Это proposal/история, а не действующий контракт? Тогда n/a; иначе — сверка.',
    severity: 'major',
  },
  {
    id: 'DYN-TEST-TAUTOLOGY',
    tracks: ['tests', 'review'],
    glob: /(?:\.test\.|\.spec\.|__tests__)/,
    added:
      /(?:expect\([^)]*\)\.(?:toBeTruthy|toBeDefined|toBeInTheDocument|toHaveBeenCalled)|data-[a-z-]+=|snapshot)/,
    requirement:
      'Тест ассертит атрибут/мок/self-baseline — проверить, ловит ли он наблюдаемый эффект и падает на исходном коде.',
    guidance:
      'Ассерт на эффект; RED→GREEN; visual baseline не снимать с того же сломанного компонента.',
    counterCheck:
      'Атрибут и есть контракт, либо мок — единственный наблюдаемый эффект? Обосновать; иначе — находка.',
    severity: 'major',
  },
  {
    id: 'DYN-TEST-CLAIM-REAL',
    tracks: ['tests', 'docs', 'review'],
    glob: /(?:\.md$|\.test\.|\.spec\.|__tests__)/,
    added: /(?:e2e\s*\(\s*real|покрыт[оа]?\s*e2e|real-only|live-кейс|живой\s+бэкенд)/i,
    requirement:
      'Заявлено «real e2e» — проверить, что это живой backend/офлайн/перезапуск, а не reload/mock.',
    guidance: 'real = реальный backend и восстановление; mock-кейс помечен mock; укажи job/trace.',
    counterCheck: 'Кейс явно помечен mock → n/a; иначе — доказательство прогона.',
    severity: 'major',
  },
  {
    id: 'DYN-STATE-INVALIDATION',
    tracks: ['logic', 'review'],
    glob: TS_OR_UI,
    added:
      /\b(?:delete|remove|mutate)\w*\([^)]*\)[^\n]*(?:cache|counter|count|cursor|receipt|last|total)|\b(?:cache|counter|cursor|receipt)\b[^\n]*\b(?:set|update|invalidate|remove)\b/i,
    requirement: 'Мутация + производное состояние — проверить инвалидацию/пересчёт.',
    guidance:
      'Производное состояние инвалидируется; удалённый последний X не остаётся; нет устаревших счётчиков.',
    counterCheck: 'Пересчёт на каждом рендере? Обосновать; иначе — находка.',
    severity: 'major',
  },
  {
    id: 'DYN-LATE-RESPONSE',
    tracks: ['logic', 'review'],
    glob: TS_OR_UI,
    added:
      /\bawait\b[^\n]*(?:current|active|session|epoch|chatId|generation)|\b(?:epoch|generation|sessionId|requestId)\b[^\n]*\b(?:guard|stale|current|abort)/i,
    requirement:
      'Поздний ответ может прийти после смены контекста — проверить generation/epoch guard.',
    guidance:
      'Поздний ответ отбрасывается по generation/epoch; не применять к изменившемуся состоянию.',
    counterCheck: 'Строго последовательный код без смены контекста? n/a; иначе — guard.',
    severity: 'major',
  },
  {
    id: 'DYN-OPTIMISTIC-NORETRY',
    tracks: ['logic', 'review'],
    glob: TS_OR_UI,
    added: /\b(?:optimistic|pending|tempId|localId)\b[^\n]*\b(?:await|send|mutation|request)/i,
    requirement: 'Оптимистичный апдейт + серверный вызов — проверить reconcile/retry/rollback.',
    guidance: 'При отказе сервера — откат/ретрай; UI не показывает успех преждевременно.',
    counterCheck: 'Fire-and-forget обоснован (телеметрия)? n/a; иначе — reconcile.',
    severity: 'major',
  },
  {
    id: 'DYN-DUAL-KEY-STATE',
    tracks: ['logic', 'review'],
    glob: TS_OR_UI,
    added:
      /\b(?:localId|local_id)\b[^\n]*\b(?:remoteId|remote_id)\b|\b(?:remoteId|remote_id)\b[^\n]*\b(?:localId|local_id)\b/,
    requirement:
      'Одно состояние под двумя ключами (localId/remoteId) — проверить единый источник истины.',
    guidance:
      'Один владелец состояния; не дублировать локальный и серверный id без правила слияния.',
    counterCheck: 'Ключи — разные сущности? n/a; иначе — один источник.',
    severity: 'minor',
  },
  {
    id: 'DYN-ENV-WIRED',
    tracks: ['config', 'logic', 'review'],
    glob: TS_OR_UI,
    added: /(?:hidden\s*=|process\.env\.|import\.meta\.env\.)/,
    requirement: 'env/флаг объявлен — проверить, что код реально читает его (не мёртвый контракт).',
    guidance: 'Grep чтения переменной; флаг без чтения — мёртвый контракт; дефолт осознан.',
    counterCheck: 'Дефолт сознательно выключен? Обосновать; иначе — нет чтения.',
    severity: 'minor',
  },
  {
    id: 'DYN-TERM-LEAK',
    tracks: ['docs', 'ui', 'review'],
    glob: /(?:^|\/)specs\/.*\.md$|\.md$/,
    added: /\b(?:store|VM|viewModel|DTO|BLoC|saga|reducer|pack-leaf)\b/i,
    requirement:
      'В продуктовой спеке/сценарии внутренний термин — проверить, что написано человеческим языком или есть глоссарий.',
    guidance: 'Продуктовые сценарии — без жаргона; термин либо расшифровать, либо в глоссарий.',
    counterCheck: 'Термин уже в глоссарии/это технический раздел? n/a; иначе — находка.',
    severity: 'minor',
  },
  {
    id: 'DYN-VISUAL-BASELINE',
    tracks: ['ui', 'review'],
    glob: TS_OR_UI,
    added: /(?:class:|data-state=|variant\s*:|theme\b|dark\b|selected\b)/i,
    requirement:
      'Новое/изменённое визуальное состояние — проверить story + visual baseline + сверку с Figma.',
    guidance:
      'Новый вид закреплён story и baseline; baseline не снимать с того же сломанного компонента; сверить с Figma.',
    counterCheck: 'Чисто логическая правка без визуального состояния? n/a; иначе — baseline.',
    severity: 'minor',
  },
  {
    id: 'DYN-ERROR-UX',
    tracks: ['ui', 'logic', 'review'],
    glob: TS_OR_UI,
    added: /(?:toast|snackbar|setError|errorText|showError|errorMessage)\b/i,
    requirement:
      'Ветка ошибки — проверить, что отказ объяснён пользователю и восстановим (retry/повтор).',
    guidance: 'Ошибка видима, человекочитаема и восстановима; не молчаливый null/console.',
    counterCheck: 'Технический невидимый отказ/фон? n/a; иначе — UX ошибки.',
    severity: 'minor',
  },
  {
    id: 'DYN-RUNTIME-PERCEPTUAL',
    tracks: ['ui', 'review'],
    glob: TS_OR_UI,
    added:
      /(?:preserveWhitespace|white-space|trim\(|caret|scrollTop|measure|opacity|skeleton|layout\()/i,
    requirement:
      'Затронут runtime/perceptual (отступы/рендер/скролл/размеры) — проверить на живом приложении или скриншоте.',
    guidance:
      'Запусти приложение, сравни до/после; whitespace/скролл/размеры — измеримо, а не «на глаз».',
    counterCheck: 'Чистая логика без UI-эффекта? n/a; иначе — визуальный/ручной проход.',
    severity: 'major',
  },
  {
    id: 'DYN-DERIVED-UI-CONTEXT',
    tracks: ['ui', 'logic', 'review'],
    glob: TS_OR_UI,
    added:
      /(?:caption|label|title|preview|subtitle|placeholder)[^\n]*(?:from|source|entry|route|origin|nav|context)/i,
    requirement:
      'Производная UI-подпись зависит от источника/точки входа — проверить единообразие.',
    guidance: 'Один источник истины для подписи; не зависеть от способа открытия.',
    counterCheck: 'Значение не зависит от входа? n/a; иначе — сверь точки входа.',
    severity: 'major',
  },
  {
    id: 'DYN-DESIGN-DELTA',
    tracks: ['docs', 'ui', 'contract', 'review'],
    glob: /(?:^|\/)specs\/.*\.md$|\.md$/,
    added: /(?:UIKit|дизайн|design|figma|visual|baseline|story|визуальн)/i,
    requirement:
      'Новый сценарий/спека — проверить обязательную дельту дизайна/UIKit и visual baseline.',
    guidance:
      'Новый вид/сценарий → story + baseline + Figma; иначе объяснить, почему не визуально.',
    counterCheck: 'Сценарий не визуальный? n/a; иначе — дельта дизайна.',
    severity: 'minor',
  },
  {
    id: 'DYN-WIRING',
    tracks: ['logic', 'ui', 'review'],
    glob: /(?:handler|component|controller|widget|\.svelte)/i,
    added: /export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const)\s+[A-Za-z_$]/,
    requirement:
      'Новый экспорт в handler/component — проверить регистрацию/использование (не orphan/мёртвый код).',
    guidance:
      'Найди, где символ импортируется/монтируется/регистрируется (в диффе или репозитории); нет — находка (ORPHAN/TEST).',
    counterCheck: 'Изолированный util с прямыми тестами? n/a; иначе — wiring/достижимость.',
    severity: 'major',
  },
];

const capsCache = new Map<string, ProjectCapabilities>();

/**
 * @purpose Detect project capabilities that change requirement wording (i18n presence).
 * @invariant Cheap and bounded: existsSync on a few dirs + package.json deps; memoized per worktree.
 * @param worktreePath Repository root (or worktree) to inspect.
 * @returns Capabilities snapshot; i18n=false when no locale dir/infra and no i18n dependency.
 */
export function detectCapabilities(worktreePath: string): ProjectCapabilities {
  const cached = capsCache.get(worktreePath);
  if (cached) return cached;
  const caps: ProjectCapabilities = {
    i18n: detectI18n(worktreePath),
    localFirst: detectLocalFirst(worktreePath),
  };
  capsCache.set(worktreePath, caps);
  return caps;
}

function detectI18n(root: string): boolean {
  const dirs = [
    'locales',
    'i18n',
    'src/i18n',
    'src/locales',
    'src/translations',
    'translations',
    'messages',
  ];
  if (dirs.some((d) => existsSync(join(root, d)))) return true;
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    return Object.keys(deps).some((d) =>
      /i18n|intl|svelte-i18n|next-intl|react-intl|vue-i18n|i18next/.test(d)
    );
  } catch {
    return false;
  }
}

function detectLocalFirst(root: string): boolean {
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    return Object.keys(deps).some((d) =>
      /(?:^|[-/])(?:sqlite|sqlite3|better-sqlite3|libsql|dexie|idb|indexeddb|pouchdb|realm|localforage|rxdb|yjs|automerge|electric-sql)(?:$|[-/])/i.test(
        d
      )
    );
  } catch {
    return false;
  }
}

/**
 * @purpose Match the catalog against a track's parsed diff files; return review obligations.
 * @invariant Deterministic and side-effect free; one entry per (rule, file, line); capped per track.
 * @param track Current track (`review` matches rules for any track).
 * @param files Parsed diff files with their added entries (path + new line number + raw text).
 * @param [caps] Project capabilities — toggles i18n "supported/unavailable" wording.
 * @returns Deduped obligations; empty when nothing fires.
 */
export function matchHeuristics(
  track: string,
  files: { path: string; addedEntries: { lineNo: number; text: string }[] }[],
  caps: ProjectCapabilities = { i18n: true, localFirst: true }
): InjectedRequirement[] {
  const out: InjectedRequirement[] = [];
  const seen = new Set<string>();
  const cap = 40;
  for (const rule of HEURISTIC_RULES) {
    const applies = rule.tracks.includes(track as HeuristicTrack) || track === 'review';
    if (!applies) continue;
    const unsupported = rule.requirementWhenUnsupported !== undefined && !caps.i18n;
    const requirement = unsupported ? rule.requirementWhenUnsupported! : rule.requirement;
    const guidance = unsupported ? (rule.guidanceWhenUnsupported ?? rule.guidance) : rule.guidance;
    for (const file of files) {
      if (!rule.glob.test(file.path)) continue;
      for (const entry of file.addedEntries) {
        const text = entry.text.trim();
        if (!text || !rule.added.test(text)) continue;
        if (rule.not?.some((re) => re.test(text) || re.test(file.path))) continue;
        const key = `${rule.id}:${file.path}:${entry.lineNo}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          id: rule.id,
          track,
          file: file.path,
          line: entry.lineNo,
          snippet: text.slice(0, 140),
          requirement,
          guidance,
          counterCheck: rule.counterCheck,
          severity: rule.severity ?? 'minor',
        });
        if (out.length >= cap) return out;
      }
    }
  }
  return out;
}

type StandingRule = {
  id: string;
  tracks: HeuristicTrack[];
  requirement: string;
  requirementWhenUnsupported?: string;
  guidance: string;
  counterCheck: string;
  severity: InjectedRequirement['severity'];
};

const STANDING_RULES: StandingRule[] = [
  {
    id: 'DYN-LOCAL-FIRST',
    tracks: ['logic', 'config', 'ui', 'review'],
    requirement:
      'Проект Local First — доказать, что решение сохраняет локальный источник истины (offline, очередь/синк, локальное хранилище).',
    requirementWhenUnsupported:
      'По умолчанию новые решения Local First — доказать сохранение (локальный источник истины, offline, очередь/синк) или объяснить, почему здесь иначе.',
    guidance:
      'Если базовый сценарий требует сеть или обходит локальный слой — это нарушение; нужно объяснение автора или переделка через локальное состояние + синк.',
    counterCheck:
      'Решение явно серверное/вне local-first скоупа? Обосновать в спеке; иначе — находка.',
    severity: 'major',
  },
  {
    id: 'DYN-REACHABILITY',
    tracks: ['logic', 'ui', 'tests', 'review'],
    requirement:
      'Проверить достижимость и реалистичность: изменение реально достигается от точки входа (wiring/mount/flag/route), не synthetic и не мёртвый код; тест проверяет честный продуктовый сценарий и воспроизводит проблему через реалистичную подготовку/окружение, а не через внутренний API/отладочные интерфейсы среды исполнения/тест-хуки/невозможное состояние.',
    guidance:
      'Проследи entry → … → наблюдаемый результат. Нет пути/регистрации/флага, тест synthetic или локальный зелёный держится на нереалистичной подготовке/эмуляции проблемы → находка (TEST/ORPHAN); подгоняй окружение под реальный сценарий, а не тест под задачу.',
    counterCheck:
      'Явно изолированный util с прямыми тестами? n/a с причиной; иначе — достижимость и честность сценария.',
    severity: 'major',
  },
  {
    id: 'DYN-YAGNI',
    tracks: ['logic', 'ui', 'contract', 'config', 'tests', 'review'],
    requirement:
      'YAGNI: каждая НОВАЯ сущность (const/function/method/type/interface/property/enum) имеет >1 потребителя (тесты НЕ считаются) ИЛИ обоснование (сокращает код / держит функцию <200 строк / убирает реальное дублирование).',
    guidance:
      'Для каждой новой сущности посчитай потребителей вне тестов (git grep). 1 потребитель без причины или абстракция ради сокрытия/размазывания сложности → находка (YAGNI).',
    counterCheck:
      'Сущность — публичный контракт/расширение точки входа с обоснованием в спеке? Тогда justified, иначе находка.',
    severity: 'major',
  },
  {
    id: 'DYN-JIRA-SCOPE',
    tracks: ['logic', 'ui', 'review'],
    requirement:
      'Если в MR есть Jira key/ссылка — получить задачу (`jira issue view <KEY> --plain`) и сверить: решение закрывает задачу, не раздувает радиус, не теряет требования.',
    guidance:
      'Нет Jira в MR → ➖ n/a. Есть → (1) закрытие задачи целиком; (2) лишние файлы/категории/поведение вне задачи; (3) упущенные/искажённые требования. Расхождение радиуса → находка (ARCH/BIZ).',
    counterCheck:
      'Задача не про этот MR (упомянута как контекст)? Объясни и не блокируй; иначе — сверка обязательна.',
    severity: 'major',
  },
  {
    id: 'DYN-INDUSTRY-PRACTICE',
    tracks: ['logic', 'review'],
    requirement:
      'Оценить соответствие индустриальным практикам/рынку: есть ли OSS/эталонные решения со схожим механизмом и более оптимальный подход?',
    guidance:
      'Ищи стандарты/OSS по механизму (очередь, синк, кэш, ретраи); если есть лучший паттерн — предложи с обоснованием, не навязывай.',
    counterCheck:
      'Механизм локальный и тривиальный, стандартов нет? Тогда n/a с причиной; иначе — сравнение.',
    severity: 'minor',
  },
];

/**
 * @purpose Standing obligations injected for a track regardless of specific added lines.
 * @param track Current track (`review` matches rules for any track).
 * @param caps Project capabilities — sharpens Local First wording.
 * @returns Obligations (file `/`, line 0) for the track; empty when none apply.
 */
export function matchStandingHeuristics(
  track: string,
  caps: ProjectCapabilities
): InjectedRequirement[] {
  const out: InjectedRequirement[] = [];
  for (const rule of STANDING_RULES) {
    const applies = rule.tracks.includes(track as HeuristicTrack) || track === 'review';
    if (!applies) continue;
    const unsupported = rule.requirementWhenUnsupported !== undefined && !caps.localFirst;
    out.push({
      id: rule.id,
      track,
      file: '/',
      line: 0,
      snippet: '',
      requirement: unsupported ? rule.requirementWhenUnsupported! : rule.requirement,
      guidance: rule.guidance,
      counterCheck: rule.counterCheck,
      severity: rule.severity,
    });
  }
  return out;
}

/**
 * @purpose Suggest EXISTING tracks that should be present to answer fired smells (no new track names).
 * @invariant Reuses the fixed track set only; prioritized, capped at 3 — avoids track sprawl and token cost.
 * @param files Parsed diff files (whole changeset, not scoped to one track).
 * @returns Ordered existing track names; empty when nothing fires.
 */
export function suggestTracks(
  files: { path: string; addedEntries: { lineNo: number; text: string }[] }[]
): HeuristicTrack[] {
  const found = new Set<HeuristicTrack>();
  for (const rule of HEURISTIC_RULES) {
    const owner = rule.tracks.find((t) => t !== 'review');
    if (!owner) continue;
    for (const file of files) {
      if (!rule.glob.test(file.path)) continue;
      for (const entry of file.addedEntries) {
        const text = entry.text.trim();
        if (!text || !rule.added.test(text)) continue;
        if (rule.not?.some((re) => re.test(text))) continue;
        found.add(owner);
      }
    }
  }
  if (files.length > 0) {
    for (const rule of STANDING_RULES) {
      const owner = rule.tracks.find((t) => t !== 'review');
      if (owner) found.add(owner);
    }
  }
  const priority: HeuristicTrack[] = ['security', 'tests', 'ui', 'config', 'contract', 'logic'];
  return [...found].sort((a, b) => priority.indexOf(a) - priority.indexOf(b)).slice(0, 3);
}

/**
 * @purpose Map a rule id to its on-demand guidance section in review-guidance.md.
 * @param id Rule id, e.g. `DYN-I18N-TEXT`.
 * @returns Anchor like `review-guidance.md#i18n`.
 */
export function guidanceDocFor(id: string): string {
  if (/TOKEN/.test(id)) return 'review-guidance.md#design-tokens';
  if (/I18N/.test(id)) return 'review-guidance.md#i18n';
  if (/MAGIC|FLAG|CONFIG/.test(id)) return 'review-guidance.md#config-flags';
  if (/SECRET/.test(id)) return 'review-guidance.md#security';
  if (/A11Y/.test(id)) return 'review-guidance.md#a11y';
  if (/TEST/.test(id)) return 'review-guidance.md#tests';
  if (/LOG/.test(id)) return 'review-guidance.md#observability';
  if (/LOCAL-FIRST/.test(id)) return 'review-guidance.md#local-first';
  if (/INDUSTRY-PRACTICE/.test(id)) return 'review-guidance.md#industry-practice';
  if (/DATA-MIGRATION/.test(id)) return 'review-guidance.md#data-migration';
  if (/CONCURRENCY/.test(id)) return 'review-guidance.md#concurrency';
  if (/PERF/.test(id)) return 'review-guidance.md#performance';
  if (/API-COMPAT/.test(id)) return 'review-guidance.md#api-compat';
  if (/PII/.test(id)) return 'review-guidance.md#privacy';
  if (/SPEC-DRIFT/.test(id)) return 'review-guidance.md#spec';
  if (/STATE-INVALIDATION|LATE-RESPONSE|OPTIMISTIC|DUAL-KEY/.test(id))
    return 'review-guidance.md#state';
  if (/TEST-TAUTOLOGY|TEST-CLAIM-REAL/.test(id)) return 'review-guidance.md#tests';
  if (/ENV-WIRED/.test(id)) return 'review-guidance.md#config-flags';
  if (/TERM-LEAK/.test(id)) return 'review-guidance.md#human';
  if (/VISUAL-BASELINE/.test(id)) return 'review-guidance.md#visual';
  if (/ERROR-UX/.test(id)) return 'review-guidance.md#errors';
  if (/RUNTIME-PERCEPTUAL/.test(id)) return 'review-guidance.md#runtime';
  if (/DERIVED-UI-CONTEXT/.test(id)) return 'review-guidance.md#state';
  if (/DESIGN-DELTA/.test(id)) return 'review-guidance.md#visual';
  if (/REACHABILITY|WIRING/.test(id)) return 'review-guidance.md#reachability';
  if (/YAGNI/.test(id)) return 'review-guidance.md#yagni';
  if (/JIRA-SCOPE/.test(id)) return 'review-guidance.md#jira-scope';
  return 'review-guidance.md';
}

/**
 * @purpose Render obligations as the dynamic-requirements markdown body (one bullet per rule).
 * @param items Matched review obligations for one track.
 * @returns Markdown bullet list, or an empty string when there are none.
 */
export function renderDynamicRequirements(items: InjectedRequirement[]): string {
  return items
    .map((r) => {
      const where = r.line > 0 ? ` \`${r.file}:${r.line}\`` : '';
      return `- [${r.id}]${where} — ${r.requirement} · как правильно: ${r.guidance} · детали: \`${guidanceDocFor(r.id)}\` · контрпроверка: ${r.counterCheck} → 🔲 (✅ met | ❗ finding | ➖ n/a + причина)`;
    })
    .join('\n');
}
