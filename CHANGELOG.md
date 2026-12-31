# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.10.12] - 2026-12-31

### Fixed

- Fixed macOS menu bar quota menu dismissing on in-menu interactions by preventing `settings:updated` from stealing window focus (`activateWindow: false`), marking the native `ProviderSwitcherView` menu item non-activating (`isEnabled: false`), deferring status button readout updates past `mouseUp`, converting pointer coordinates across windows, and keeping the Refresh (`Cmd+R`) menu row open with live in-place updates while tracking.

## [0.10.11] - 2026-12-31

### Changed

- Offloaded single-session Markdown export into the isolated export worker process with NDJSON streaming progress, async disk writes, end-to-end cancellation, spinning header status with a non-blocking progress and cancel bar, and session-switch isolation.
- Replaced linear gradient fills in `UsageChart` and `Sparkline` with flat solid colors while keeping `BarStack` rounded top corners intact.
- Audited and refined UI copy across all eight locales (`en`, `zh-CN`, `zh-TW`, `ja`, `ko`, `fr`, `de`, `es`), replacing awkward labels such as `Cancel sync` (`Stop`), `Backend connection interrupted` (`Connection lost`), and macOS-only file reveal wording (`Show in folder`), standardizing terminology and punctuation, and pruning 118 unused keys.

## [0.10.10] - 2026-12-31

### Fixed

- Fixed width and layout jumps when toggling between All and Custom turn ranges in `SessionExportPopover` by locking the popover to a constant `w-96` width inside a `scrollbar-gutter: stable` scroll container and preventing the range toggle from shrinking.
- Stabilized `TimeRangePicker` popover panel width and calendar view height across date/time edits and day, month, and year view switches, and added `scrollbar-gutter: stable` to `SessionUsagePopover` to prevent scrollbar width shifts across tabs.

## [0.10.9] - 2026-12-30

### Fixed

- Fixed inconsistent rounded and square top corners and drifted stack ordering in stacked bar charts (`UsageChart` and `ExplorePage`) by wrapping stacked `<Bar>` series in Recharts `BarStack` with a shared `[4, 4, 0, 0]` clip radius and remounting `ExplorePage` bar stacks whenever series order changes.

## [0.10.8] - 2026-12-29

### Added

- Added hidden left and right drag handles along the conversation column edges in session detail so reading width can be resized symmetrically without an upper limit (keeping a 320px defensive minimum), persisted in `localStorage`, and double-clicked to reset to the preset.

### Changed

- Updated macOS native menu bar quota refresh timestamps (`desktop/native-menu.ts`) to use locale-aware relative time (`just now`, `3 minutes ago`, hours ago) within 24 hours, matching the WebView tray popover.
- Defaulted session cost and token displays across Overview recent sessions, Sessions list rows (when children are collapsed or hidden), the session detail rail, and search results to include descendant subagent and review usage via new `subagentTotals`, `combinedTotals`, and `subagentCount` fields on `SessionSummary`, while keeping raw parent `totals` unchanged to prevent double-counting in group subtotals and expanded trees.

## [0.10.7] - 2026-12-29

### Changed

- Shortened and tightened Settings sidebar navigation titles, search placeholders, and awkward literal translations (such as display layers, resident/background suffixes, and overly verbose menu bar labels) across all eight locales (`en`, `zh-CN`, `zh-TW`, `ja`, `ko`, `fr`, `de`, `es`) so sidebar items fit cleanly without truncation.

## [0.10.6] - 2026-12-27

### Added

- Added cross-platform launch-at-login support (`launchAtLogin` setting localized across all eight languages) using native macOS `SMAppService.mainApp` (with LaunchAgents plist fallback), Windows Registry `Run` key, and Linux XDG autostart `.desktop` entry, starting silently in the menu bar or system tray when launched at login.

### Fixed

- Fixed titlebar double-click maximize failing across non-interactive header areas and rapid trackpad clicks by removing `no-drag` from wrapper containers, dividers, and the session detail title, stopping Electrobun drag initiation on the second click of a double-click, and adding a jitter-tolerant `mouseup` fallback deduplicated against `dblclick`.
- Restored desktop webpage zoom via Electrobun's native `setPageZoom` API, adding a macOS `View` menu (`Actual Size`, `Zoom In`, `Zoom Out`), desktop-only keyboard shortcuts (`Cmd/Ctrl+=`, `Cmd/Ctrl++`, `Cmd/Ctrl+-`, `Cmd/Ctrl+0`), `Cmd/Ctrl+scroll` zooming, `/api/window/zoom` endpoints, and persisted `pageZoom` setting across restarts.

## [0.10.5] - 2026-12-24

### Fixed

- Fixed daily activity heatmap cells shifting through green and cyan in light mode by switching `ContributionHeatmap` color interpolation and its legend gradient from polar `oklch` to Cartesian `oklab` (`app/components/charts/heatmap.tsx`).

## [0.10.4] - 2026-12-22

### Changed

- Rebuilt the session full-text search index (`fts_session_text`) with SQLite FTS5 `trigram` (`case_sensitive 0 remove_diacritics 1`) via database migration v15, paired with key-only substring lookup for 1-2 character queries (such as two-character CJK terms) and increased per-session indexed text length to 500,000 characters.
- Refactored session search candidate selection to evaluate metadata with three-valued AST logic and resolve body hits per term, fixing missed matches on mid-sentence CJK text, mid-word code substrings, cross-field `AND` queries spanning metadata and transcript bodies, and negative-only queries.
- Forwarded `includeInternal` from both the global command search dialog and the Sessions page search bar to `/api/search` and `/api/sessions/search`, and increased the default command search session limit to 15 (max 50).

### Fixed

- Classified Antigravity `step_type = 101` envelopes by `sender`, promoting parent/agent prompts inside subagent transcripts to turn-starting `user` messages (so they appear in main view, subagent inspector, and all export levels) and marking incoming agent replies inside parent transcripts as `agent_message` items instead of hidden system noise.
- Expanded inter-agent message extraction, Markdown export, and UI `<ChatMarkdown>` rendering to include outgoing subagent dispatch tools (`invoke_subagent`, `spawn_agent`, `delegate_task`, `invoke_agent`, `sessions_spawn`, `new_task`, `subagent`, `agent`, `task`, and `swarm` `add`) with full untruncated task prompts across harnesses.

## [0.10.3] - 2026-12-20

### Added

- Cross-harness inter-agent message recognition, rendering, and Markdown export (`src/tools/agent-message.ts`), recognizing `send_message`, `post_message`, `SendMessage`, `send_input`, `agent_report`, and related tools across harnesses.
- Standalone `includeAgentMessages` export toggle across single-session and batch Markdown export popovers/dialogs, persisted settings (`singleExportIncludeAgentMessages` and `batchExportIncludeAgentMessages`), HTTP API, and CLI (`--include-agent-messages` and `--no-agent-messages`), letting `chat_compact` and `chat` exports include full inter-agent message bodies while `chat_tools`, `agent`, and `agent_full` always export them in full readable Markdown.
- Improved UI rendering for inter-agent message tool calls with a send icon, localized message labels across all eight locales, recipient and preview row metadata, and rendered Markdown message bodies inside `StructuredOpBody`.

## [0.10.2] - 2026-12-19

### Changed

- Replaced the macOS `hideDockIcon` setting with `alwaysHideDockIcon` (defaulting to `false`), so the Dock icon now follows main window visibility automatically when resident in the menu bar and hides only when closed unless always-hidden mode is enabled. Updated the macOS-only Settings switch across all eight locales.
- Standardized the tray popover and native menu window action to a consistent `Open Main Window` label (`quotas.popover.openWindow` across all eight locales) instead of alternating between show and hide.

### Fixed

- Unified macOS activation policy and window focus synchronization through `syncAppActivation` in `desktop/QuotaMenu.swift`, recreated or restored the main window reliably on menu and `reopen` actions, and exited fullscreen gracefully before hiding the main window to the menu bar.

## [0.10.1] - 2026-12-19

### Added

- Default-hidden macOS Dock icon when resident in the menu bar (`hideDockIcon` setting defaulting to `true`, `LSUIElement` patched via `scripts/patch-macos-plist.ts` in the `electrobun.config.ts` `postWrap` hook), safe fallback showing the Dock icon when the tray is unavailable, Dock visibility sync on `reopen` and window lifecycle events, foreground activation on menu actions in `desktop/QuotaMenu.swift`, and a macOS-only Settings switch localized in all eight languages.

### Changed

- Refactored native macOS menu bar quota cards in `desktop/QuotaMenu.swift` to SwiftUI views hosted in `NSMenu` via `NSHostingView` (keeping the AppKit tab switcher), and aligned the webview tray popover width, heading scale, metadata sizing, and row spacing in `app/pages/tray-popover.tsx` and `app/components/quota-meter-bar.tsx`.
- Restored minimized main windows via `unminimize()` before showing and activating across platforms, and switched Linux to the native AppIndicator tray menu fallback (`usePopover: false`).
- Refined menu bar and tray popover typography and spacing across `desktop/QuotaMenu.swift`, `app/pages/tray-popover.tsx`, and `app/components/quota-meter-bar.tsx`, including wider horizontal insets, an inset hairline divider below provider headings, balanced font sizes and weights with tabular numerals, baseline-aligned metric rows, more open vertical spacing, and tighter action row height.

### Fixed

- Aligned the native macOS quota menu note and forecast row side by side, switched the selected provider tab indicator bar to white for contrast, and synced card horizontal padding and dynamic width with the native `NSMenu` frame (`desktop/QuotaMenu.swift`).

## [0.10.0] - 2026-12-18

### Added

- Standalone reasoning inclusion toggle (`includeReasoning`) across single-session and batch Markdown export, HTTP API (`POST /api/sessions/:harness/:sessionId/export` and `POST /api/sessions/export`), persisted settings (`singleExportIncludeReasoning` and `batchExportIncludeReasoning`), core exporter (`selectItemsForDetail` and `renderSessionMarkdown`), and CLI (`--include-reasoning` and `--no-reasoning`), letting exports include or omit reasoning blocks independently of the selected detail level (localized as "包含思考过程" in Simplified Chinese).
- Configurable subagent range scoping (`scopeSubagentsToRange`, persisted `singleExportScopeSubagentsToRange` setting, and CLI `--scope-subagents` / `--no-scope-subagents` flags, defaulting to enabled) across the session export popover (with matched-in-range subagent count), `POST /api/sessions/:harness/:sessionId/export`, `/api/settings`, and `coding-tokens export`.
- Single-session turn-range Markdown export across the CLI (`coding-tokens export --session <id> --turns` accepting `N`, `N-M`, `N-`, or `-M`), HTTP API (`POST /api/sessions/:harness/:sessionId/export` with `turnStart` and `turnEnd`), and session detail export popover (All vs. Custom range with quick presets, searchable turn pickers, and timestamp-overlap filtering for included subagents).
- Inspectable quota cycle correlation ledger and session drilldown across the `/quotas` dashboard, HTTP endpoints (`GET /api/quotas/value/cycles` and `GET /api/quotas/value/cycles/sessions`), and CLI (`coding-tokens quotas value --cycles --pool --window --model --limit`).
- Simultaneous subagent Markdown export across single-session, batch, HTTP API, and CLI (`includeSubagents`, `--include-subagents`, and `--no-subagents`, defaulting to off), exporting recursive subagent descendants as separate `.md` files under `subagents/` alongside their parent session (or packaged into a `.zip` archive on single-session browser downloads when subagents exist) while excluding internal review sessions, guarding against parent-child cycles, and retaining per-message token statistics on subagent assistant messages.
- Quota multiplier and subscription value analytics correlating quota percentage deltas with local API-priced usage to estimate 5h/weekly/monthly window capacities (USD, tokens, requests, sessions with median and P25–P75 distributions), plan vs. realized multipliers, editable monthly subscription pricing, and persistent historical capacity/multiplier tracking (`/api/quotas/value` and `/quotas` dashboard).
- Agent-friendly CLI transcript inspection and search controls (`coding-tokens show --turns --tail --only --match --context --max-chars` with subagent lineage display), paginated `sessions` / `search --offset`, dedicated `coding-tokens help query` syntax guide, layered `-h` vs. `--help` output, structured JSON error responses for `--format json`, and quota CLI subcommands (`quotas value`, `quotas config`, `quotas import-codexbar`).
- Pan and zoom the remaining quota chart with drag, horizontal scrolling and pinch gestures. Keep the viewport across provider and page changes. Follow new samples only at the right edge.
- Import local macOS quota history from CodexBar in quota settings. Imported points stay separate from live polling and automatic pruning.

- Subscription quota tracking (`src/quotas/`) with SQLite `quota_snapshots` persistence, a `/quotas` dashboard and historical utilization chart, CodexBar-style pace/reserve/headroom/session-equivalent forecasts, reset credit expiry countdowns, `/api/quotas*` endpoints, and the `coding-tokens quotas` CLI command.
- Electrobun menu bar and system tray resident mode (`desktop/tray.ts`, `desktop/tray-popover.ts`, `/tray-popover`) with 29 Retina monochrome provider brand icons, per-provider menu bar window selection (such as Antigravity `G W` weekly quota), a CodexBar-style floating popover card with Overview and provider switcher tabs, and Settings menu bar configuration with live preview.
- Support for 21 additional coding harnesses (Gemini CLI, Qwen Code, Kimi CLI, Mistral Vibe, Zed, Crush, Hermes Agent, Pi, Oh My Pi, Kilo, OpenClaw, Codebuff, ForgeCode, gptme, iFlow CLI, Mux, Factory Droid, Amp, Kiro, Junie, and Augment Code) across discovery, usage accounting, transcripts, and tool normalization.

### Changed

- Persisted `/quotas` dashboard UI state (search query, value period, selected pool/account, weekly trend view/cadence/models, model breakdown disclosure, and cycle ledger filters/pagination) and single-session export turn-range selection (`exportRanges`) in `useAppStore` across route switches and popover reopens.
- Simplified Quota Value formatting and progressive disclosure across the `/quotas` dashboard and `coding-tokens quotas` CLI, rounding USD amounts, multipliers, percentages, and compact capacities to human-scale precision while keeping per-model breakdowns collapsed by default.
- Anchored the `TurnMinimap` hover and keyboard-focus preview popover dynamically to the active dot or group vertically and clamped it within viewport bounds.
- Redesigned Quota × Usage value analytics with a per-pool and per-model non-negative Ridge regression solver (`QUOTA_VALUE_LOGIC_VERSION = 3`), weekly denoised capacity and multiplier trend aggregation, and multi-pool double-counting prevention when combining independent and shared quota pools.
- Unified desktop tray and native menu localization onto the shared `app/lib/locales/` catalogs, aligned Antigravity quota pool labels with CodexBar (`Claude/GPT` and `Gemini` with localized cadences), and consolidated duplicated provider metadata and tray setting helpers into `shared/`.
- Hardened CodexBar quota history import with status inspection and atomic clear (`GET`/`DELETE /api/quotas/import-codexbar` and `coding-tokens quotas import-codexbar --status` / `--clear`), persisted logic-version self-healing (`codexbar_import_logic_version` and `quota_value_logic_version`), synthetic `backfill` filtering with `source` provenance, out-of-transaction file parsing that distinguishes corrupt files from missing history, superseded Codex UUID cleanup, and `"default"` native Codex history linking.
- Simplified menu bar icon style settings into independent icon shape (Tool logo or Progress bar) and readout text controls, and expanded CodexBar quota history import across all supported providers with resilient parsing and up-to-date status feedback.
- Retain all valid Antigravity quota windows, show unused quotas and prioritize exhausted windows in automatic mode.

- Fix stretched ends on the thin quota bars below macOS menu tabs.

- Simplify quota and menu bar labels in all eight languages.

- Choose which tools appear in the menu bar without disabling quota tracking. The preview follows the selected tools and quota periods.

- Keep the macOS menu anchored to its status item and switch the icon and quota readout as soon as a tab is selected.

- Join older Antigravity quota records with their current windows and use distinct colors for history lines.

- Use a native macOS menu for quota tabs, reset times, credits and commands. Focus quota charts on the recorded range.

- Unified the Electrobun desktop app database location with the CLI and standalone web server under the standard application data directory (`coding-tokens/coding-tokens.sqlite`) instead of writing per-channel Electrobun user data copies.
- Bound the desktop app's embedded local server to a stable preferred port (`4318`, falling back to an ephemeral port if occupied) so WebKit does not create a new storage origin on every launch or drop local UI preferences.
- Removed legacy path migration fallbacks (`~/.cache/coding-tokens` and `harness-token-usage`) along with unused parallel service wrappers (`src/services/`, `server/services/`) and redundant source re-exports (`src/sources/`).
- Decoupled core CLI and data modules in `src/` and `server/data/` from `bun:sqlite` and Bun-specific process APIs in favor of standard `node:sqlite`, `node:child_process`, and `node:fs`, trimmed unused frontend dependencies, and added optional native CLI compilation via `scriptc` (`bun run build:cli -- --compiler scriptc`).

## [0.9.0] - 2026-12-02

### Added

- Automatic desktop updates via Electrobun (`desktop/updater.ts`) with startup and periodic background checks, automatic background downloads by default, and one-click restart-to-install handoff.
- Configurable update preferences (`autoUpdateMode`: auto-download, notify only, or off), live download progress over `/api/events`, and an Updates section in Settings plus sidebar status indicators.
- Retained `stable-*-update.json` manifests and `stable-*.tar.zst` bundles in the GitHub Release workflow so packaged desktop builds can self-update from `releases/latest/download`.

## [0.8.0] - 2026-12-02

### Added

- Structured message quote parsing (`MessageQuote` and `MessageSegment`) across Antigravity (inline quotes, side questions, and file review comments), Codex (multiline response annotations and `t3-citation` quotes), and OpenCode (`opencodeComment` quotes with synthetic tool dump filtering and duplicate file-part deduplication), including live session watcher updates.
- Dedicated `MessageQuoteBlock` rendering in session transcripts with collapsible long quotes, syntax-highlighted code snippets, and clickable file and line-range links that open directly in the right inspector sidebar.
- Unified Markdown blockquote formatting (`formatSegmentsMarkdown`) for transcript exports containing structured quotes.

### Changed

- Simplified the Settings sidebar footer to display status only while saving instead of showing a persistent "Saved locally" badge.

## [0.7.1] - 2026-12-01

### Fixed

- Removed the unselectable Auto option from the Explore interval selector and stopped falling back to legacy persisted Explore interval settings so changing the active date range always adapts the interval automatically (`hour`, `day`, `month`).

## [0.7.0] - 2026-12-01

### Added

- Three-pane session detail workspace with an expanded left session rail, clean turn minimap, collapsible right inspector sidebar, and full-width frameless window drag header with global back and forward history navigation.
- Cross-harness subagent parsing and in-sidebar drilldown, clickable subagent popovers without raw link context menus, nested inspection history navigation, and local `file://`, workspace-relative, and `conversation://` link previews with highlighted target lines and Reveal in Finder.
- Configurable model pricing alias merging (`mergeUsage` enabled by default) to fold aliased models directly into canonical target model totals, harnesses, and sparklines without double-counting sessions.
- Widescreen split Settings layout with sidebar search, single-section category panes, configurable conversation reading width (`narrow`, `standard`, `wide`, `full`), and an expanded categorized Keyboard Shortcuts reference.
- Read-only local file preview API (`GET /api/files/preview`) and native Cocoa `NSWindow` minimum window dimensions (`920 x 620`) paired with a timer-free resize guard.

### Changed

- Unified directory toolbars, full-width search bars, and shared `SortControl` / `ColumnSortButton` sorting across Sessions, Projects, Models, and Harnesses, removing redundant desktop sort dropdowns, model alias pills, edit icons, and duplicate harness links.
- Automatic Explore chart bucket resolution (`hour`, `day`, `month`) matching the active date range by default, alongside cleaner borderless summary metrics in the session usage popover and Overview tiles without resting cell borders.
- Desktop-native text selection defaults keeping UI chrome, headings, charts, and column headers unselectable while explicitly enabling selection across transcripts, code, diffs, paths, and data values.

### Fixed

- Eliminated duplicate command-palette modal overlays that froze sidebar and header pointer interactions, guarded drag regions on interactive controls, added HTTP request timeouts and cancellation propagation, throttled background tab prefetching, and surfaced non-blocking reconnect banners when the local server drops.
- Prevented getting trapped in the empty unpriced models filter across date range switches, fixed `Explore` range-change URL race conditions, resolved Top Projects session count wrapping, and improved Antigravity and Codex transcript parsing and generation throughput metrics.

## [0.6.1] - 2026-11-30

### Added

- Added an export options popover for single-session Markdown export on the session detail page, supporting detail level, timestamp inclusion, and token statistics toggles.

### Changed

- Redesigned exported Markdown token and model usage templates to place conversation totals under the title and inline model/token metadata in the `[ASSISTANT]` message header instead of `[TOKENS]` and `[MODEL]` tags.
- Changed default export behavior across the GUI, server API, and CLI to omit token statistics unless explicitly enabled.
- Removed the `<!-- generated by harness-token-usage -->` marker from all exported Markdown files and `_index.md`.
- Replaced the detail level dropdown in both single-session and batch export controls with a slider control and live level descriptions.

## [0.6.0] - 2026-11-25

### Added

- Subcommand-based CLI architecture with progressive-disclosure help, version flag (`--version` / `-v`), fuzzy typo suggestions, and shell completions (`completion zsh|bash|fish`).
- Unified CLI data layer backed by the local SQLite incremental index and custom pricing engine, with `--no-index` fallback for direct raw log scans.
- New CLI commands for full-text boolean session search and transcript inspection (`sessions`, `search`, `show --stats`), model and project breakdowns (`models`, `projects`), flexible Markdown and ZIP batch export (`export --zip --org --template --session --query`), pricing catalog and custom rule management (`pricing status|search|refresh|rules|set|remove`), and environment diagnostics (`harnesses`, `doctor`).
- Adaptive wide-character terminal tables, TTY-aware spinners and semantic coloring, time range presets (`--range`), model filtering, sorting, and row limits.

### Changed

- Empty report queries now show actionable guidance instead of rendering an all-zero Total table, while keeping full backward compatibility for existing top-level report and `--export-dir` flags.

## [0.5.0] - 2026-11-24

### Added

- Google-style boolean query support across all search inputs, including explicit and implicit `AND`, uppercase `OR` or `|`, prefix `-` or `NOT` exclusion, and parentheses `()` for expression grouping.
- Lenient query parsing that gracefully tolerates incomplete syntax such as unclosed parentheses, trailing boolean operators, and stray punctuation without interrupting search results.
- Comprehensive search ranking model that scores sessions by hierarchical field specificity (exact ID and title matches over partial or body matches), multi-term coverage bonuses for `OR` queries, and recency boosts for recent sessions.
- Relevance-first ranking in the command palette search for projects, models, and harnesses before sorting by usage cost.

## [0.4.1] - 2026-11-20

### Added

- Unified global UI state management (`zustand`) persisting filters, search queries, sorting, grouping, expanded groups, progressive reveal limits, and per-route scroll positions across page navigation and tab switches.
- Custom overlay scrollbars (`OverlayScrollbars`) across the app shell, modals, and scrollable panels without layout shift.

### Changed

- Redesigned the `TimeRangePicker` popover with presets, dual-month range calendar, editable time inputs, timezone indicator, and clean custom range labels.
- Overhauled the Explore stacked area chart with smooth monotone curves, X-interval clipped active strokes, vibrant dark/light categorical palette contrast, active-only hover dots, and an ordered Tooltip with restored color swatches and totals.
- Refined Overview usage chart metric/unit controls, weekly Monday-to-Sunday bucketing, week/month axis formatting, and Models page table readability.

### Fixed

- Hardened local API origin/CORS checks, worker serialization, FTS5 search sanitization, atomic SQLite source state sync, and hour/week bucketing edge cases.
- Unified provider pricing enrichment, reasoning/streaming deduplication, empty-state handling, and UI/server test suite isolation.

## [0.4.0] - 2026-11-19

### Added

- Cache-first cold hydration and isolated `index-worker` background indexing so the desktop window and web UI load immediately without blocking on harness scans or SQLite locks.
- Transparent, configurable model pricing (`PricingCatalogManager`, SQLite migration v5 preserving `raw_model` and `raw_cost_usd`, custom 5-rate rules including `$0` free tiers, catalog alias mapping, JSON rule import/export, custom catalog URL, cache TTL, and offline mode).
- Multi-token non-contiguous catalog search (e.g. matching `Gemini 4 Neon` from `Gemini Neon`) and hover-to-edit pricing directly from the Models cost column.

### Changed

- Simplified the Models page and Model Pricing modal by removing redundant source pills, overview stat cards, raw cache paths, and fetch history logs.
- Improved session transcript formatting, tool call normalization, and batch export cancellation via isolated export worker.

### Fixed

- Preserve catalog canonical display names when applying custom pricing rules so rules keyed by display names remain matched across re-indexing.
- Lowered readonly SQLite retry/lock defaults and deduplicated concurrent `models.dev` catalog fetches to prevent startup stalls.

## [0.3.1] - 2026-11-17

### Changed

- Hide Windows and Linux application menu bars and remove macOS traffic-light left padding when not running in the macOS desktop shell.
- Hide harnesses with zero sessions and zero records from the Sessions sidebar, Explore harness filter, and Harnesses page.
- Strip Electrobun internal auto-updater artifacts from GitHub Releases so only platform GUI installers, CLI binaries, and `SHA256SUMS.txt` are published.

### Fixed

- Ensure SQLite migration v2/v3 creates `session_texts` before indexing FTS5 so upgrading from older `v0.2.0` local databases no longer stalls on `Opening local index 0/15`.
- Move database initialization inside `DataStore.refresh()` error handling so database errors report cleanly instead of leaving indexing stuck.

## [0.3.0] - 2026-11-17

### Added

- Support for 15 coding harnesses across macOS, Windows, and Linux via dynamic provider registration and cross-platform path resolution.
- Batch Markdown export for filtered sessions from the Sessions explorer (`POST /api/sessions/export`).
- Generation performance metrics per session, turn, and tool call, including TTFT, output throughput (tokens/s), model duration, tool execution duration, and active time split.
- Multi-language localization for English, Simplified Chinese, Traditional Chinese, Japanese, Korean, Spanish, French, and German with natural localized quantifiers.
- Standalone cross-platform CLI executable builds (`bun run build:cli`) and macOS Developer ID signing setup helper (`bun run setup:signing`).
- Deterministic colors for chart series and legends: the same harness, project or model keeps the same color regardless of sort order or filters.
- Current activity streak in the contribution heatmap header.
- CI now packages unsigned builds and standalone CLI binaries for macOS (arm64 and x64), Windows x64 and Linux x64; releases build the full platform matrix.
- macOS releases sign and notarize automatically when Apple Developer ID secrets are configured, falling back cleanly to unsigned builds otherwise.

### Changed

- Heatmap tiles use a continuous usage-proportional color mix instead of five fixed buckets, and the legend is a gradient.

### Fixed

- Zero-token assistant and attempt rows no longer become usage records, sessions or report rows.
- Recorded `$0` costs are re-estimated when the resolved model has real pricing, so proxies, reseller ids and missing providers no longer hide usage behind a zero cost.
- Canonical model ids let reseller-only entries resolve correctly, and Codex rollouts use their first turn model for early requests instead of `Unrecorded model`.
- The index version was bumped so existing local indexes re-scan and pick up the new pricing and filtering rules.
- Remaining hardcoded UI labels and ARIA text now go through the translation catalog; language changes update formatting and the document language consistently.

## [0.2.0] - 2026-10-24

### Added

- Desktop app for macOS with overview, explore, sessions, projects, models and harnesses views.
- Local usage index with cost estimates, token breakdowns and per-session detail.
- Conversation export to Markdown at six detail levels.
- CLI reports grouped by harness, project, model, day or session.
- App icon in `.icns`, `.ico` and `.png` variants.

### Changed

- Token totals include uncached input, output, cache read and cache write.
- Reasoning tokens are reported as a breakdown of output.
