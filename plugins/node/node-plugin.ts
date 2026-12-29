// @file: Symmetric Node StackPlugin with target Verify and historical receipt-validation facets.
// @consumers: built-in plugin registry, node target planner
// @spec: CLI-VERIFY

import type { StackDetection, StackPlugin } from 'gennady/stack';
import { detectNodeProject } from './node-project.logic.ts';
import { createNodeVerifyPreset, evaluateNodeReadiness } from './node-target.logic.ts';

/**
 * @purpose Node participates in the same built-in registry and target-preset contract as every stack.
 * @invariant The legacy facet remains empty in UV-04; existing resolvePreset/sdd-verify owns legacy
 *   behavior until U4 cutover, while target planning uses `target` exclusively.
 */
export const nodePlugin: StackPlugin = {
  id: 'node',
  filterTests(argv, filter) {
    const index = argv.indexOf('--test');
    if (
      argv[0]?.split('/').at(-1) !== 'node' ||
      index < 1 ||
      argv.some((x) => /^--test-(?:name-pattern|reporter|skip-pattern|only)/.test(x))
    )
      return;
    return {
      argv: [
        ...argv.slice(0, index + 1),
        '--test-name-pattern=' + filter,
        '--test-reporter=' +
          new URL(/* @vite-ignore */ './selection-reporter.mjs', import.meta.url).href,
        ...argv.slice(index + 1),
      ],
      executed: (output) => /^# passed cases [1-9]\d*\s*$/m.test(output),
    };
  },
  marker: 'package.json',
  description: 'Node package scripts as one target VerifyPreset DAG with selected-slice readiness',
  gateIds: [],
  detect(root): StackDetection | null {
    const facts = detectNodeProject(root);
    if (facts === null) return null;
    return {
      stack: 'node',
      root,
      // Keep the legacy detection projection byte-compatible; target readiness owns package facts.
      summary: ['marker:     package.json'],
      diagnostics: [],
      details: facts,
    };
  },
  verify: {
    resolveScope(_detection, request) {
      return {
        mode: request.mode,
        note: 'legacy Node planning remains owned by resolvePreset until U4 cutover',
        details: null,
      };
    },
    planGates() {
      return [];
    },
  },
  target: {
    affectsScope(_detection, scope) {
      if (scope.mode === 'all' || scope.files.length === 0) return true;
      return scope.files.some(
        (file) =>
          /\.(?:[cm]?[jt]sx?|jsonc?|mdx?|ya?ml|css|scss|html)$/.test(file) ||
          /^(?:package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|tsconfig(?:\.[^/]+)?\.json|eslint\.config\.[cm]?[jt]s|\.eslintrc(?:\.[^/]+)?|\.prettierrc(?:\.[^/]+)?)$/.test(
            file
          )
      );
    },
    createPreset: createNodeVerifyPreset,
    evaluateReadiness: evaluateNodeReadiness,
  },
};
