# SDD artifacts

On macOS, `sdd-verify` allocates one registered private scratch for a whole CLI invocation, including
batch, wave and fallback. `GENNADY_SDD_SCRATCH` is available only to synchronous consumers during
that invocation. Background use without a separately implemented lease is unsupported. The runner
checks process groups and open files, and retains the resource if ownership, activity or cleanup is
uncertain. The stderr `[sdd-artifacts]` report separates verification from cleanup and includes
recovery counts. A retained cleanup makes the CLI nonzero without changing the recorded Verify result.

For an external one-shot Cargo experiment:

```
npx gennady sdd-artifacts run --disposable-cargo -- cargo test --locked
```

The command runs directly without a shell. If `CARGO_TARGET_DIR` is absent it points inside private
scratch; if it is already set, it is inherited and protected, not deleted. `CARGO_HOME` and downloaded
dependencies are not copied. This is a disposable build, not a shared warm cache. Existing build
scripts that hardcode `target` paths require an explicit project-owned adapter.

SwiftPM scratch and Clang module caches remain external, reusable and project-owned. SwiftPM creates
symbolic links, which managed scratch intentionally refuses to delete. Pass `--scratch-path` to a
project-controlled external location and keep `CLANG_MODULE_CACHE_PATH` external as well. Existing
WiseHubApp warm Cargo targets and its project-owned experiment wrapper remain external; when
`CARGO_TARGET_DIR` is inherited this adapter does not replace it. Do not delete other processes' build
locations or launch background consumers of managed scratch.

`npx gennady sdd-artifacts status --json` only inspects the registry and does not delete anything;
the default `npx gennady sdd-artifacts` is the same JSON diagnostic. Recovery runs before new
managed work; unknown ownership and open files are retained. Slots are limited by
`GENNADY_SDD_SCRATCH_MAX_SLOTS` (8), `GENNADY_SDD_SCRATCH_MIN_FREE_BYTES` (512 MiB), and
`GENNADY_SDD_SCRATCH_RESERVE_BYTES` (128 MiB per registered slot). Inventory is bounded by
`GENNADY_SDD_SCRATCH_MAX_ENTRIES` (200000, max 1000000). Capacity failures are nonzero.

A killed process between the pending-spawn registration and child PID registration is deliberately
retained for inspection. This is not a universal solution for arbitrary unregistered commands or
background processes. Managed cleanup is currently macOS-only; other platforms do not allocate it.
