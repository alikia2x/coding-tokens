# Instructions for Agents

Coding Tokens is a local-first CLI, web dashboard, and Electrobun desktop app built with Bun, TypeScript, React, Tailwind CSS, Recharts, Zustand, i18next, and Biome.

## Architecture & Directory Boundaries

- `src/`: CLI, harness discovery, usage/transcript parsing, pricing, metrics, and export logic. Keep `src/` usable from the CLI without importing React or Electrobun.
- `server/`: Local SQLite index, sync/parse workers, and HTTP API consumed by the UI.
- `app/`: React UI only. Fetch data through `app/lib/api.ts`, keep shared state in global stores rather than ephemeral component state, and maintain all translation catalogs under `app/lib/locales/`.
- `desktop/`: Electrobun native window shell, menus, window constraints, and auto-updater.
- `shared/`: Cross-boundary types, search query parsing, model registries, and deterministic color helpers.

## Rules for Coding

### Version Control & Working Tree

- Both `.jj` and `.git` may be present. Prefer `jj --no-pager` when Jujutsu is available (load `.agents/skills/jujutsu-vcs/SKILL.md` first). Run `jj new` before starting unrelated edits so separate work never mixes.
- Treat existing working-tree changes as authoritative. Write imperative commit subjects (`fix: clamp empty ranges`).
- Update `CHANGELOG.md` under `## [Unreleased]` for user-facing changes. Never bump `package.json` version in regular PRs or feature commits.

### Scope, Multi-Item Prompts & Simplicity

- Keep purely conceptual or exploratory questions and explicit read-only reviews read-only. When the user reports a bug, critiques missing or broken behavior, or raises a clearly implied follow-up defect, execute the fix directly without stopping to ask permission or presenting confirmation prompts unless blocked by an irreversible high-risk action or genuine mutually exclusive ambiguity.
- When referencing how an upstream open-source tool works (such as CodexBar, Codex, Gemini CLI, or OpenCode), always clone/update its source into `.references/<name>` via `bun scripts/sync-reference.ts <name>` and read the actual source code (load `.agents/skills/upstream-source-research/SKILL.md`). Never guess from compiled `.app` bundles or web summaries.
- When a user request contains multiple items or quotes earlier messages, track and verify every single item before concluding. Never drop earlier requirements to address only the latest line.
- Extend existing UI controls, CLI flags, and abstractions before introducing new surfaces or parallel code paths. Keep functions focused, shallowly nested, and free of duplicated logic.

### Verification Gate

- Before concluding any code change, run:

```bash
bun run check && bun run typecheck && bun test && bun run build
```

- When changing CLI packaging or `desktop/`, also run `bun run build:cli` or `bun run build:app` as applicable. Follow `.agents/skills/testing/SKILL.md` whenever adding or updating tests.

## Task Skills (`.agents/skills/`)

Activate the relevant skill before starting domain work:

- `jujutsu-vcs`: Using `jj` safely for status, diffs, commits, and history.
- `code-verification`: Full repository lint, typecheck, test, and build verification.
- `testing`: Writing and auditing high-signal tests under `tests/`.
- `harness-parsing`: Adding or fixing harness providers, transcripts, tools, and fixtures.
- `pricing-and-metrics`: Token accounting boundaries, `models.dev` pricing, and metrics.
- `desktop-web-ui`: `app/` and `desktop/` UI architecture, i18n, charts, and native ergonomics.
- `release-and-packaging`: Step-by-step SOP for icons, version bumps, tagging, signing/notarization, and CI monitoring.
- `response-style`: Communication tone, abstraction level, and formatting calibration.
- `improve-instructions`: Refining `AGENTS.md` and skills from session feedback.
- `upstream-source-research`: Cloning and reading upstream open-source repositories under `.references/` via `scripts/sync-reference.ts`.

## Security & Communication

- Never read, print, or commit `.env` secrets, signing certificates, or Apple credentials.
- Strictly follow `.agents/rules/natural-language-and-ui-copy.md` (never use middle dots `·` or semicolons `;` / `；` in natural language or UI copy).
- Load `.agents/skills/response-style/SKILL.md` for multi-part explanations, reviews, and delivery summaries.
