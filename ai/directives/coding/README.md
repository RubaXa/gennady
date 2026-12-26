# Coding rules

Language-specific rules for HOW to write code: syntax preferences, naming, error handling, comment style, language idioms.

Distinct from:

- `runtimes/` — runtime SETUP (Node version, package manager).
- `quality/` — cross-language quality (binary lint severity, formatting delegation).
- `architecture/` — composition patterns.

## Currently available

- [`typescript-rules.xml`](typescript-rules.xml) — TypeScript writing conventions.
- [`svelte5-runes.xml`](svelte5-runes.xml) — Svelte 5 runes: $state, $derived, $effect, $props, template syntax. **Inherits typescript-rules.**
- [`sveltekit-rules.xml`](sveltekit-rules.xml) — SvelteKit fullstack: routing, load, form actions, hooks, $app modules. **Inherits svelte5-runes + typescript-rules.**
- [`swift-rules.xml`](swift-rules.xml) — Swift API and access control, SwiftPM boundaries, UI state when present, strict lint and shared test steps. Depends on coding-baseline.
- [`rust-rules.xml`](rust-rules.xml) — Rust idioms: `Result`/`?`, ownership over clones, minimal pub surface, `unsafe` justification discipline. **Depends on coding-baseline.**

## Planned

- `react-rules.xml` — React component patterns, hooks discipline, JSX conventions.
- `go-rules.xml` — Go idioms, error handling, package layout.
- `python-rules.xml` — Python style (PEP 8 + project-specific tightening), type hints, dataclasses vs Pydantic.
- `css-rules.xml` — CSS naming (BEM / utility-first), specificity discipline.
