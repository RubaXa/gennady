// @file: Diff-smell heuristic catalog — surface-reads ADDED lines and turns "smells" (magic tokens,
//   hardcoded UI text, magic numbers, secrets…) into per-track REVIEW OBLIGATIONS (not findings).
// @consumers: inbox-core/context-builder (buildTrackContext), inbox-review-plan (scaffold + validate)
// @tasks: dynamic track-enrichment (agent-inbox)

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
  counterCheck: string;
  severity?: InjectedRequirement['severity'];
};

const TS_OR_UI = /\.(?:svelte|tsx?|jsx?|vue)$/;
const STYLE = /\.(?:css|scss|sass|less|svelte)$/;
const TEST = /(?:\.test\.|\.spec\.|__tests__|fixtures?\/)/;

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
    requirement:
      'Длительность анимации задана литералом — проверить, есть ли CSS-токен/переменная и применить его.',
    counterCheck:
      'Одноразовое значение вне дизайн-системы? Тогда обосновать в спеке; иначе — находка (не хардкод).',
    severity: 'minor',
  },
  {
    id: 'DYN-TOKEN-COLOR',
    tracks: ['ui', 'review'],
    glob: STYLE,
    added: /(?:#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\()/i,
    not: [/var\(--/],
    requirement: 'Цвет задан литералом — проверить токен палитры и применить его.',
    counterCheck:
      'Значение из существующего токена/динамическое (из данных)? Тогда объяснить; иначе — находка.',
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
    counterCheck: 'Значение вычислено или одноразовое по дизайну? Обосновать; иначе — находка.',
    severity: 'minor',
  },
  // ── 2. i18n (ui/review) ──────────────────────────────────────────────────
  {
    id: 'DYN-I18N-TEXT',
    tracks: ['ui', 'review'],
    glob: TS_OR_UI,
    added: /(['"])(?=[^'"]*[A-Za-zА-Яа-яЁё]{2})(?=[^'"]*\s)[^'"]{3,}\1/,
    not: [
      /(?:console\.|logger\.|throw new|new Error|import\s|from\s|require\(|\bt\(|i18n|translate)/,
      /\b(?:px|rem|rgb|rgba|hsl|https?:|application\/|text\/|utf-8)\b/i,
      TEST,
    ],
    requirement:
      'Строковый литерал похож на пользовательский текст — проверить, должен ли он идти через i18n/интерфейс, а не быть зашитым.',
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
    requirement: 'aria-label/alt/title/placeholder задан литералом — проверить i18n и доступность.',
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
    requirement:
      'Магическое число в таймауте/ретрае/лимите — проверить, нужна ли именованная константа/конфиг.',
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
      'Новое поведение завязано на фича-флаг/ветку — проверить, нужен ли флаг и rollout.',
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
    requirement:
      'URL/host/endpoint задан литералом — проверить, должен ли он идти из конфига/окружения.',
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
    counterCheck:
      'Это имя переменной или ссылка на env? Тогда исключение; литерал-секрет — blocker.',
    severity: 'blocker',
  },
  {
    id: 'DYN-A11Y',
    tracks: ['ui', 'review'],
    glob: TS_OR_UI,
    added: /\b(?:role\s*=|tabindex\s*=|aria-[a-z-]+\s*=|on:keydown|addEventListener\(\s*['"]key)/,
    requirement:
      'Изменение затрагивает доступность (роль/фокус/клавиатура) — проверить a11y-инварианты.',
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
    requirement:
      'Тест использует реальную паузу — проверить детерминизм (фейк-таймеры/событие вместо sleep).',
    counterCheck:
      'Это интеграционный e2e, где реальная пауза оправдана? Обосновать; unit — находка.',
    severity: 'minor',
  },
  {
    id: 'DYN-TEST-DATA',
    tracks: ['tests', 'security', 'review'],
    glob: TEST,
    added: /\b(?:[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|(?:\+?\d[\s-]?){10,})/,
    requirement:
      'В тестовых данных похоже на реальный PII/контакт — проверить синтетичность фикстуры.',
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
      'Прямой console.* в коде — проверить, не нужен ли общий logger (структурные логи, категории).',
    counterCheck:
      'Это тест/CLI-вывод/отладка за флагом? Тогда исключение; продуктовый код — повод для находки.',
    severity: 'minor',
  },
];

/**
 * @purpose Match the catalog against a track's parsed diff files; return review obligations.
 * @invariant Deterministic and side-effect free; one entry per (rule, file, line); capped per track.
 * @param track Current track (`review` matches rules for any track).
 * @param files Parsed diff files with their added entries (path + new line number + raw text).
 * @returns Deduped obligations; empty when nothing fires.
 */
export function matchHeuristics(
  track: string,
  files: { path: string; addedEntries: { lineNo: number; text: string }[] }[]
): InjectedRequirement[] {
  const out: InjectedRequirement[] = [];
  const seen = new Set<string>();
  const cap = 40;
  for (const rule of HEURISTIC_RULES) {
    const applies = rule.tracks.includes(track as HeuristicTrack) || track === 'review';
    if (!applies) continue;
    for (const file of files) {
      if (!rule.glob.test(file.path)) continue;
      for (const entry of file.addedEntries) {
        const text = entry.text.trim();
        if (!text || !rule.added.test(text)) continue;
        if (rule.not?.some((re) => re.test(text))) continue;
        const key = `${rule.id}:${file.path}:${entry.lineNo}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          id: rule.id,
          track,
          file: file.path,
          line: entry.lineNo,
          snippet: text.slice(0, 140),
          requirement: rule.requirement,
          counterCheck: rule.counterCheck,
          severity: rule.severity ?? 'minor',
        });
        if (out.length >= cap) return out;
      }
    }
  }
  return out;
}

/**
 * @purpose Render obligations as the dynamic-requirements markdown body (one bullet per rule).
 * @param items Matched review obligations for one track.
 * @returns Markdown bullet list, or an empty string when there are none.
 */
export function renderDynamicRequirements(items: InjectedRequirement[]): string {
  if (items.length === 0) return '';
  return items
    .map(
      (r) =>
        `- [${r.id}] \`${r.file}:${r.line}\` — ${r.requirement} · контрпроверка: ${r.counterCheck} → 🔲 (✅ met | ❗ finding | ➖ n/a + причина)`
    )
    .join('\n');
}
