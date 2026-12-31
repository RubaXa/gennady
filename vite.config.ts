// @file: Vite build configuration — lib mode, node22 target, external deps
// @spec: INFRA-BASE
// @consumers: npm run build, npm run build:publish
import { defineConfig, type Plugin } from 'vite';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { builtinModules } from 'node:module';
import { chmodSync, readFileSync } from 'node:fs';

const __dirname = dirname(fileURLToPath(import.meta.url));

const pkg = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf-8')) as {
  version: string;
};

const nodeBuiltins = (() => {
  const entries = new Set<string>();

  for (const name of builtinModules) {
    entries.add(name);
    if (name.startsWith('node:')) {
      entries.add(name.slice('node:'.length));
    } else {
      entries.add(`node:${name}`);
    }
  }

  const subpathBuiltins = [
    'node:fs/promises',
    'fs/promises',
    'node:timers/promises',
    'timers/promises',
    'node:stream/promises',
    'stream/promises',
  ] as const;

  for (const name of subpathBuiltins) {
    entries.add(name);
  }

  return [...entries];
})();

/**
 * @purpose Restore the executable bit on the CLI entry after each build — Vite writes 644, which breaks `npm link` / direct execution.
 */
function executableBin(): Plugin {
  return {
    name: 'gennady:executable-bin',
    writeBundle(output) {
      chmodSync(resolve(output.dir ?? resolve(__dirname, 'dist'), 'gennady.js'), 0o755);
    },
  };
}

/**
 * @purpose Vite build configuration for the gennady CLI — lib mode, node22 target, chunked output.
 */
export default defineConfig({
  plugins: [executableBin()],
  define: {
    __GENNADY_VERSION__: JSON.stringify(pkg.version),
  },
  build: {
    lib: {
      entry: {
        cli: resolve(__dirname, 'cli/gennady.ts'),
        index: resolve(__dirname, 'services/agent-mon/index.ts'),
        'providers/claude': resolve(__dirname, 'services/agent-mon/providers/claude/index.ts'),
        'providers/opencode': resolve(__dirname, 'services/agent-mon/providers/opencode/index.ts'),
        stack: resolve(__dirname, 'shared/verify/plugin-api.ts'),
        'selection-reporter': resolve(__dirname, 'plugins/node/selection-reporter.mjs'),
        'update-check-worker': resolve(__dirname, 'cli/cmd/_shared/update-check-worker.ts'),
      },
      formats: ['es'],
      fileName: (_, name) => (name === 'cli' ? 'gennady.js' : `${name}.js`),
    },
    rollupOptions: {
      // mermaid + jsdom are browser-oriented libs with mixed CJS/ESM internals (jsdom uses
      // require(__dirname) to resolve its default stylesheet asset). Bundling them produces a
      // chunk with both require() and top-level await, which Node refuses to load ("Cannot
      // determine intended module format"). Externalizing keeps them as real node_modules
      // deps, loaded lazily (see shared/mermaid/mermaid.ts) only when a diagram is validated.
      external: [
        ...nodeBuiltins,
        'node:test/reporters',
        'node:sqlite',
        'tree-sitter',
        'tree-sitter-typescript',
        'mermaid',
        'jsdom',
      ],
      output: {
        chunkFileNames: 'chunks/[name]-[hash].js',
        entryFileNames: (chunkInfo) =>
          chunkInfo.name === 'selection-reporter'
            ? 'chunks/selection-reporter.mjs'
            : chunkInfo.name === 'cli'
              ? 'gennady.js'
              : chunkInfo.name === 'index'
                ? 'index.js'
                : chunkInfo.name === 'update-check-worker'
                  ? 'chunks/update-check-worker.js'
                  : '[name].js',
        manualChunks(id) {
          // Only the startup check needs a stable location next to update-check-worker.js.
          // Grouping every */shared/ or */services/ file by path also matched _shared/,
          // eagerly importing both product trees (and their cycle) even for --version.
          if (id.endsWith('/cli/cmd/_shared/update-check.ts')) return 'update-check';
          return undefined;
        },
      },
    },
    outDir: 'dist',
    // emptyOutDir defaults true, which would recursively wipe `dist/inbox-serve` (the dashboard
    // SPA's own build output, a sibling directory under this same `dist/`) on every CLI build —
    // silently breaking `gennady inbox serve` until the SPA is manually rebuilt. Chunk filenames
    // are content-hashed, so leaving stale CLI chunks around is harmless.
    emptyOutDir: false,
    target: 'node22',
  },
});
