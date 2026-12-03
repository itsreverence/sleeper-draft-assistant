# AI providers

A local Codex, Claude Code, or Antigravity CLI powers the core draft and Team Manager assistant experience. Every model decision is grounded in locally computed Sleeper state and imported evidence.

## No-provider mode

This is the default before a local provider is configured. It makes no external AI request and requires no account, API key, or model installation. Data import and demo surfaces remain available, but real drafts cannot enter the normal assistant workspace. If Sleeper reports that a draft is already active, the user may explicitly open emergency board-only mode for live pick tracking; the renderer does not mount recommendation or draft-question features in that mode. A narrow backend fallback contract remains for offline reliability and tests; it is not a product strategy surface.

## Local Codex app-server

This provider runs a user-installed Codex CLI as a local subprocess and sends it a compact context prompt. The API reuses one app-server process for the active provider configuration and one ephemeral thread per draft/team scope while the app is running.

1. Install Codex CLI through its official instructions.
2. Run `codex login` or `codex login --device-auth` separately.
3. Open app **Settings**.
4. Select **Codex (local)** and save.

The app verifies the provider by starting the configured Codex session. Selecting Codex alone does not mean it is ready. If the CLI cannot start, the app shows **Needs attention** with actions to retry or open Settings. Known startup, login, model, and timeout failures return short recovery guidance without exposing local paths, configuration contents, or raw provider errors.

The executable setting accepts `codex`, `codex.exe`, `codex.cmd`, or a full path ending in one of those names. Arbitrary subprocess commands are rejected.

On Windows, a bare `codex` or npm `codex.cmd` launcher is resolved to the installed npm Codex JavaScript entry point and an explicit `node.exe`. If `codex.cmd` is not on the PATH the app inherited from Windows, even though a terminal finds it, the backend also checks npm's default global launcher at `%APPDATA%\npm\codex.cmd`. Other install locations need the full path in Settings. The backend does not enable shell execution. A configured Microsoft Store `codex.exe` path remains usable when Windows permits direct subprocess execution.

Development defaults are optional:

```bash
SLEEPER_AI_PROVIDER=codex-app-server \
SLEEPER_AI_CODEX_MODEL=gpt-5.6-terra \
SLEEPER_AI_CODEX_SERVICE_TIER=fast \
SLEEPER_AI_CODEX_TIMEOUT_MS=60000 \
CODEX_BIN=/path/to/codex \
npm run dev
```

The default model is `gpt-5.6-terra`, which balances intelligence and cost for repeated live-draft turns. Users can select `gpt-5.6-luna` for greater efficiency or `gpt-5.6-sol` for frontier capability. Model access still depends on the locally authenticated Codex account.

Fast responses are enabled by default because live draft turns are time-sensitive. OpenAI documents Fast as about 1.5× faster; GPT-5.6 and GPT-5.5 consume 2.5× ChatGPT credits while it is enabled. Users can switch to Standard in Settings. Changing the response speed restarts the local app-server provider and its ephemeral threads so the next turn uses the selected tier. See [Codex speed](https://learn.chatgpt.com/docs/agent-configuration/speed) for current availability and credit rates.

Codex installation, login state, model availability, subscription requirements, and provider terms remain the user's responsibility. This project is not endorsed by OpenAI.

If Codex previously worked but cannot start, update the CLI and run `codex login status` outside the app. On Windows, use `codex.cmd login status` when PowerShell execution policy blocks the npm-generated `codex.ps1` shim; the app itself resolves the npm launcher through Node without changing PowerShell policy.

## Local Claude Code

Claude Code is the second supported provider. It runs the user's installed `claude` CLI as local subprocesses and gives it the app's read-only fantasy tools through a loopback MCP server.

1. Install the official, unmodified Claude Code CLI through its official instructions.
2. Authenticate Claude Code separately using `ANTHROPIC_API_KEY` (pay-as-you-go Console API billing, recommended under Anthropic's third-party app terms), another supported Claude Code provider (Bedrock, Vertex, or Foundry), or your local `claude auth login`.
3. Open app **Settings**.
4. Select **Claude Code (local)** and save.

The app never reads, stores, or proxies OAuth tokens and never disables Claude Code's built-in authentication methods. It checks readiness with `claude auth status` (which returns `loggedIn: true` for both `ANTHROPIC_API_KEY` and `claude auth login`) and reads only its `loggedIn` field. It never stores or shows the account details that command prints. Known missing-CLI, login, model, timeout, and isolation failures return short recovery guidance that points to `claude auth status` and `claude auth login`, without local paths or raw CLI output.

The executable setting accepts `claude`, `claude.exe`, `claude.cmd`, or a full path ending in one of those names. Arbitrary subprocess commands are rejected.

On Windows, a bare `claude` resolves to a native `claude.exe` on the PATH, then `%USERPROFILE%\.local\bin\claude.exe`, then `%LOCALAPPDATA%\Programs\claude\claude.exe`. If none exists, an npm `claude.cmd` from the PATH or `%APPDATA%\npm\claude.cmd` runs as `node.exe` with the package's `@anthropic-ai/claude-code/cli.js`. Other `.cmd` wrappers are rejected, and the backend never runs `cmd.exe`.

The model setting accepts the CLI's `haiku`, `sonnet`, and `opus` aliases or any full model name the signed-in account can use. Sonnet is the default. Usage counts against the user's Claude plan or API account. Claude Code keeps its own Web search and response timeout settings, separate from Codex.

Development defaults are optional:

```bash
SLEEPER_AI_PROVIDER=claude-code \
SLEEPER_AI_CLAUDE_MODEL=sonnet \
SLEEPER_AI_CLAUDE_TIMEOUT_MS=60000 \
CLAUDE_BIN=/path/to/claude \
npm run dev
```

Claude Code installation, login state, model availability, subscription requirements, and provider terms remain the user's responsibility. This project is not endorsed by Anthropic.

### Claude Code isolation

Every Claude Code run starts in print mode with stream-json input and output. The prompt travels over stdin, so league data stays out of process listings and command-line length limits. Each run also passes:

- `--tools` with only the built-in tools that run needs, and `--allowedTools` with only those tools and the app's MCP tools;
- `--strict-mcp-config` and a private `--mcp-config` file, so user, project, and plugin MCP servers never load;
- `--setting-sources ""`, so user and project settings, hooks, permissions, and `CLAUDE.md` files never apply;
- `--permission-mode dontAsk`, `--disable-slash-commands`, `--no-session-persistence`, and an app-owned `--system-prompt`.

The process runs in a private empty temporary directory, and the app capability token is removed from its environment.

The app tools come from an in-process MCP server named `sleeper_fantasy`. It serves Streamable HTTP on an ephemeral `127.0.0.1` port and requires a random 32-byte bearer token compared in constant time. The token reaches the CLI only through an owner-only config file, never process arguments, and the file is deleted when its run ends. Tool calls keep the six-call turn limit and return redacted failures.

Each turn opens with an init event that lists the tools and MCP servers Claude Code actually loaded. The app checks it before the model acts and kills the process on any mismatch:

| Run | Built-in tools | MCP servers |
| --- | --- | --- |
| Conversation | none | `sleeper_fantasy` only, connected |
| Draft strategy | `StructuredOutput` only | `sleeper_fantasy` only, connected |
| News research | `WebSearch` only | none |

Any extra tool, extra server, missing required tool, or model output before init fails closed with `claude_isolation_failed`.

Conversations keep one process per draft or team scope, so follow-ups reuse the model's own context and omit renderer history. The app keeps the two most recent conversation processes, because an idle process measured about 190 MB on Linux. An older scope starts fresh and resends completed renderer history. Draft strategy runs a one-shot process with `--json-schema`, a draft-07 form of the decision schema without `newsSources`. The app validates `structured_output` against `AiDraftDecisionSchema` and falls back to JSON in the result text.

Run `npx tsx scripts/verify-claude-isolation.mts [model]` to check isolation against the installed CLI. In a throwaway project with a rogue `.mcp.json` server, settings that allow Bash, a prompt hook, and a `CLAUDE.md`, a control run with project settings starts the rogue server, exposes Bash, and runs the hook. The isolated runs then prove that conversation exposes only the app tool and reuses context across turns, strategy returns validated structured output, research exposes only WebSearch and completes a live search, and a real init that breaks the expected policy is killed before any model output. The isolated runs make a few small model requests with the signed-in CLI and add no project or session entries to the Claude config directory. The control run uses a throwaway config directory. Verified with Claude Code 2.1.333 and the `haiku` model.

## Local Antigravity

Antigravity is the third supported provider. It runs the user's installed Antigravity CLI, `agy`, as local subprocesses and gives it the app's read-only fantasy tools through the same loopback MCP server as Claude Code.

1. Install the Antigravity CLI through its official instructions.
2. Sign in by running `agy` once, or set `GEMINI_API_KEY` and set `modelProvider` to `gemini` in agy's settings.
3. Open app **Settings**.
4. Select **Antigravity (local)** and save.

The app never reads, stores, or proxies Antigravity credentials, and it keeps `GEMINI_API_KEY` in the CLI's environment. It checks readiness with `agy models` and reads only the model names. A signed-out CLI reports `antigravity_auth_required`, and a model missing from that list reports `antigravity_model_unavailable`. Known missing-CLI, sign-in, model, timeout, and isolation failures return short recovery guidance that points to `agy` and `agy models`, without local paths or raw CLI output.

The executable setting accepts `agy`, `agy.exe`, `agy.cmd`, or a full path ending in one of those names. Arbitrary subprocess commands are rejected.

On Windows, a bare `agy` or `agy.exe` resolves to `agy.exe` on the PATH, then `%LOCALAPPDATA%\agy\bin\agy.exe`, then `%USERPROFILE%\.local\bin\agy.exe`. The backend rejects `.cmd` wrappers and never runs `cmd.exe`.

The model setting accepts any model name that `agy models` lists for the signed-in account. `gemini-4-neon-low` is the default for live-draft responsiveness inside the 60-second response timeout. Settings suggests `gemini-4-hydrogen-medium`, `gemini-4-neon-low`, `gemini-4-neon-medium`, and `gemini-4-neon-high`; higher reasoning tiers such as Medium or High may need a longer response timeout. Antigravity keeps its own Web search and response timeout settings.

Development defaults are optional:

```bash
SLEEPER_AI_PROVIDER=antigravity \
SLEEPER_AI_ANTIGRAVITY_MODEL=gemini-4-neon-low \
SLEEPER_AI_ANTIGRAVITY_TIMEOUT_MS=60000 \
ANTIGRAVITY_BIN=/path/to/agy \
npm run dev
```

Antigravity installation, sign-in, model availability, subscription requirements, and provider terms remain the user's responsibility. This project is not endorsed by Google.

### Antigravity isolation

Every run starts `agy` with stream-json input and output, `--agent`, `--disable-slash-commands`, and `--settings`. The prompt travels over stdin. Each run gets its own private temporary directory:

- The workspace holds `.agents/agents/<agent>.md`, a custom agent with `mainAgent: true`, `subagent: false`, `commandExecutionPolicy: off`, and an explicit `tools` list. A `tools` list replaces agy's built-in toolset. For conversation and strategy runs, the agent instructions also inline the registered `sleeper_fantasy` tool descriptions and JSON input schemas because agy lazy-loads MCP schemas from disk and the isolated agent denies `read_file(*)`.
- Conversation and strategy workspaces also hold `.agents/mcp_config.json`, an owner-only file that points `sleeper_fantasy` at the app's loopback MCP server with its bearer token.
- A settings file beside the workspace sets `disableSlashCommands`, turns off `allowNonWorkspaceAccess`, and denies `command(*)`, `read_file(*)`, `write_file(*)`, `read_url(*)`, `execute_url(*)`, and `download_url(*)`.

| Run | Agent | Agent tools | MCP permissions |
| --- | --- | --- | --- |
| Conversation | `sleeper-assistant` | none | allow `sleeper_fantasy`, deny each user server |
| Draft strategy | `sleeper-assistant` | `finish` | allow `sleeper_fantasy`, deny each user server |
| News research | `sleeper-research` | `search_web` | deny `mcp(*)`, no MCP config |

The user server names come from `~/.gemini/config/mcp_config.json`. The app reads it the way agy does, with comments, trailing commas, and a byte-order mark. A missing or empty file means no user servers. A file the app cannot read or parse stops the run with `antigravity_isolation_failed` before agy starts.

agy's init event lists every built-in tool whatever the agent allows, so the app checks behavior instead. The process must open with one init event that names the expected agent. Every later tool step must match the run: conversation and strategy may only make `call_mcp_tool` calls to `sleeper_fantasy`, and research may only use `search_web`. Any other tool, another MCP server, a different agent, or model output before init kills the process with `antigravity_isolation_failed`. A signed-out CLI prints `Authentication required` and waits on stdin, so the app watches stderr and stops with `antigravity_auth_required`.

Strategy runs pass `--json-schema` with the same draft-07 decision schema as Claude Code. The structured result arrives through agy's `finish` step, which is why only strategy grants `finish`. The app validates `structured_output` and falls back to JSON in the response text.

Conversations keep one process per draft or team scope and keep the two most recent, like Claude Code. Research runs from a separate empty workspace with no MCP config. The app removes each workspace after its process exits and runs a best-effort `agy conversations clean --yes <id>` for the UUID conversation IDs that session emitted. The app capability token and a parent Antigravity session's `ANTIGRAVITY_*` connection variables are removed from the child environment.

These limits remain:

- agy writes each conversation to its local history while the session is open, and cleanup is best-effort after exit (so an abrupt crash or forced process kill can leave entries behind; run `agy conversations clean` to remove any remaining ones).
- The app does not turn off agy's user-level hooks, plugins, or global rules. A plugin's MCP server is not in the deny list, so only the tool-step check stops a call to it.
- The tool-step check reacts to agy's `ACTIVE` step event. The live check saw the kill land before the tool ran, but agy does not promise that order.

Run `npx tsx scripts/verify-antigravity-isolation.mts [model]` to check isolation against the installed CLI. It proves that a conversation uses only the app tool and reuses context across turns, that strategy returns structured output, that `command(*)` refuses an agent granted `run_command`, that the main agent has no `search_web`, that research searches with `search_web` only, that `mcp(*)` blocks an offered MCP server, and that an off-policy tool step or a mismatched init is killed. It then deletes the conversations it created from agy's history. Verified with agy 1.5.22 and `gemini-4-hydrogen-low`.

## Provider boundary

Renderer code never stores provider credentials or contacts an AI provider directly. `AiProvider` adapters live in the local API and receive a focused context packet rather than the entire player database. Provider failures must be returned as bounded, redacted application errors.

The Codex adapter uses app-server's supported JSONL-over-stdio transport rather than its experimental WebSocket listener. App-server threads, not WebSockets, provide conversation continuity. Follow-up turns reuse the scoped thread and omit duplicated UI conversation history; the newest complete draft or team snapshot is still included because live state can change between turns. Threads are process-scoped and intentionally ephemeral, so restarting the API starts fresh provider threads.

## AI-first draft strategy

When a local provider is configured, the app automatically requests strategy near the user's turn. The model receives neutral facts: league and scoring settings, current and next-pick timing, remaining selections, roster counts and open slots, recent and aggregate positional drafting, teams selecting before the next turn, user preferences, data coverage, and grouped player evidence. The primary strategy packet does not include a local strategic lean, composite score, qualitative value labels, return-probability estimate, or engine-authored strategy reasons.

Real drafts enter the AI workspace only after current ECR, season projections, Sleeper ADP, and the Assistant are ready. There is no pre-draft bypass and no reduced-evidence AI mode. After a draft becomes active, emergency board-only recovery can preserve live pick tracking, but AI strategy and draft questions remain disabled until setup is complete.

The prompt contains one alphabetically ordered, deduplicated player catalog plus separate ID groups for pinned targets, ECR leaders, season-projection leaders, Sleeper ADP leaders, Real-Time ADP leaders, Sleeper search-rank placeholders, and position coverage. A signal group contains only players with that signal. Ordering within a signal group reflects only that raw signal; catalog order is explicitly not a recommendation.

All three adapters expose the same provider-neutral, read-only tools:

- `search_available_players`: searches the immutable player pool captured at the current pick. It supports position, name, exact tier, result limit, and sorting by ECR, season projection, Sleeper ADP, Real-Time ADP, or Sleeper search-rank placeholder. Results contain raw evidence and user preference markers, not local recommendation scores.
- `compare_players`: compares two to six known player IDs and reports raw evidence plus available, drafted, or excluded status without selecting a winner.
- `inspect_position_market`: reports available counts, imported tier depth, drafted counts, and teams selecting before the next user turn for one to three positions. It labels timing as `sleeper`, `normal_snake_fallback`, or `unsupported`; the AI must qualify exact wait-or-take claims when the source is not `sleeper`.

Dynamic tools are experimental in Codex app-server, so the protocol handling remains isolated inside the experimental adapter. Claude Code and Antigravity receive the same tools through the app's loopback MCP server. Tool calls are limited to six per AI turn and twenty results per search.

The response is strict structured JSON containing one recommended player ID, alternatives, confidence, reasons, risks, next-position priorities, and a complete living draft plan. When the user is not on the clock, the recommendation is a contingent target for the next user-owned pick; the context includes the following user-owned pick and the number of intervening selections so back-to-back turns are not described ambiguously. Alternatives should mix elite fallers with credible turn-range contingencies rather than assuming every current top option survives the wait. The plan records the current approach, current and next-turn positional focus, positions that can wait, roster goals, watch items, and the material change since the prior plan. Strategy requests can run automatically near the user’s turn when entering the draft workspace or when the board, player preferences, saved guidance, or provider search setting changes. A retry also requests new strategy. Ordinary questions and opening the plan drawer do not themselves request a plan update. The latest successful plan is stored locally by draft, team, and provider and supplied to the next AI turn as advisory strategy; the current Sleeper snapshot always remains authoritative.

Sleeper draft normalization includes the draft's pick-to-roster order, for snake, linear, and third-round-reversal drafts, and traded-pick ownership. Any other format, or picks that contradict the modeled order, is marked unsupported. Keeper metadata is preserved on completed picks. Older or synthetic snapshots without that data use a labeled normal-snake fallback, while auction timing is marked unsupported.

Users can add concise `next-pick` or `draft` strategy guidance. Active guidance is included as preference-level context in strategy, conversation, and candidate-evaluation turns. It can influence a decision when reasonable, but it does not override availability, exclusions, roster feasibility, or the current Sleeper snapshot.

The backend validates each answer against the board it was asked about and rejects stale pick numbers, excluded or unavailable players, unknown IDs, lineup-infeasible choices, and plans tagged for a different pick. Alternatives receive the same validation. The renderer shows an answer the board overtook with taken players struck and its source pick named, and shows explicit thinking, unavailable, or not-configured states when no strategy exists. An overtaken answer is never stored as the plan or a decision snapshot.

AI strategy cannot submit a Sleeper pick. The Codex thread is ephemeral, read-only, uses no approval flow, and is instructed to use supplied evidence and bounded fantasy tools. Direct web search is explicitly disabled on strategy and conversation threads. Both main and research threads disable built-in apps, plugins, browser and computer automation, shell and unified execution. Research additionally disables code-mode hosting, subagents, image tools, skill discovery and installation, hooks, goals, worktrees, tool suggestions, and sleep tools. Research retains hosted web search. A live codex-cli 0.163.0 probe confirmed that the main restrictions preserve app-owned dynamic tool results. Applying the full research restriction set to main threads made those results unreadable, so the additional flags remain research-only. Main threads remain instructed to use only supplied evidence and app-owned tools. The feature keys were checked with `codex features list` on codex-cli 0.163.0 and are asserted in the provider tests. Claude Code runs follow [Claude Code isolation](#claude-code-isolation), and Antigravity runs follow [Antigravity isolation](#antigravity-isolation).

## Contextual draft conversation

**Ask about this draft**, suggested questions, and candidate-card **Ask about pick** actions use the same neutral draft evidence and draft tools as primary strategy. Candidate actions seed the shared conversation instead of creating a separate response inside each player card.

The conversation supports comparisons, challenges to the current plan, and what-if analysis. Conversation history is included only to resolve follow-up wording; the current draft snapshot remains authoritative. When the board advances, the renderer marks earlier answers as coming from an older board while new questions use the latest pick, roster, availability, and imported evidence.

When a user explicitly asks the conversation to adopt or change draft strategy, the provider may append a validated strategy proposal. Candidate-comparison actions explicitly request such a proposal when the answer overturns the primary recommendation, preventing contradictory advice from silently remaining beside the main call. The proposal is displayed separately from the answer and is not active until the user selects **Apply to strategy**. Provider tools remain read-only and cannot persist guidance directly.

Draft questions are grounded in the current roster, board, league settings, separate rank/projection/ADP evidence, and imported-data limitations. The model can search the complete immutable available-player snapshot for positional or named alternatives. Optional news lookups supplement this context without adding a local strategic lean or score.

## AI-controlled news lookup

Automatic draft strategy calls skip live news to stay inside a pick clock. Their
turn policy tells the model not to call `check_player_news`, to rely on supplied
Sleeper status metadata, and to disclose unchecked current news only when material.
If the model still calls the tool, it returns `unavailable` immediately without a
research client, lookup-limit consumption, news diagnostics, or a news phase.
Automatic turns receive no extra news tool-wait budget. The tool remains registered
on the shared draft thread: typed questions and explicit **Retry** still check
news when material, subject to the Web search setting and normal lookup limits.
This removes research latency; it does not guarantee model completion before a pick.


The Assistant may call `check_player_news` when injury, practice, or role reporting could materially change an answer or draft decision. No separate user search button is required. The tool accepts only a player ID from the current supplied evidence and one of those three topics, never arbitrary search text. The backend constructs a public-only prompt containing name, NFL team, position, topic, and current timestamp, without league identifiers, the user's question, or imported values.

**Settings > Assistant > Web search** controls this capability and defaults on, including when upgrading older settings. Codex, Claude Code, and Antigravity keep separate Web search settings, and the active provider's setting applies. Turning it off and saving immediately closes the old provider and active research clients, removes the news tool, and starts fresh draft/team conversations. Normal roster and imported-data analysis remains available. The setting persists locally; a full local-data reset restores the enabled default. Existing saved draft decisions/history are not deleted, but their news is not treated as current evidence when search is off.

With Codex, each lookup uses a separate ephemeral Codex process/thread with live hosted search restricted to NFL.com, ESPN, all 32 official NFL team sites, and NBC Sports. With Claude Code, each lookup is a separate WebSearch-only process with no MCP servers. Claude Code has no hosted domain filter or page fetch in this mode, so the prompt names the approved hosts and the app's exact-host and date checks below decide which sources count. Without page fetch, Claude research may return verified dated sources less often than Codex. With Antigravity, each lookup is a separate `sleeper-research` process with only `search_web`, every MCP server denied, and the same prompt and source checks. Research applies the full built-in tool restrictions described above, uses a read-only sandbox and never requests approval. Live hosted search and the existing news-domain filter remain enabled. At most two lookups are allowed per answer. Each gets the smaller of 45 seconds and the configured main-turn timeout, including process startup. The main generation timer pauses while dynamic tools execute, including overlapping calls. For research-enabled questions and retries, a separate wall-clock deadline bounds the turn to the configured timeout plus two lookup budgets. With the default 60-second timeout, the turn can take at most 150 seconds; a turn without tool waits still times out after 60 seconds. Closing or failing the parent turn closes research clients. Unsupported search configuration, failed retrieval, missing citations, and invalid source links return a safe evidence gap so Codex can continue. Source structure and URL allowlisting do not prove that an article or claim is accurate.

Copy diagnostics and support reports include the latest 20 lookup outcomes and elapsed milliseconds for the current provider session. Outcomes distinguish `available`, `timeout`, `cancelled`, `provider_error`, `invalid_json`, `invalid_response`, `invalid_source`, `invalid_date`, and `no_sources_returned`. An empty list means no lookup completed in that session; it does not prove search succeeded. Each entry also contains `rejectedSources`, counts by `missing_date`, `malformed_date`, `future_date`, `stale_date`, `url_date_mismatch`, `rejected_host`, `undated_listing`, and `invalid_source_shape`. Each source receives its first failing reason; at most three sources are counted per lookup. Counts are retained even when another source succeeds. `no_sources_returned` replaces the former in-memory `no_recent_sources` category; there are no stored diagnostics to migrate. Returned diagnostic copies detach the nested counts. Diagnostics retain no player identity, prompt, article, URL, or raw provider error and never launch a provider just to inspect the list.

Answers append the sources checked, report dates, and retrieval timestamps. Each source must pass the unchanged exact-host and URL checks and have a valid article publication date within the preceding seven days, not a future or unknown date. The prompt requires the article’s own publication date, never crawl time, today’s date, a practice/game date, or a generic page-updated date. Rolling injury reports, rosters, depth charts, transaction lists and player profiles are not standalone citations: research must find a dated article or return no sources. Current lookups apply conservative URL-path checks to reject known rolling routes even with a plausible date: NFL `/injuries/`, `/transactions/`, `/players/` and `/teams/<team>/{roster,depth-chart,injuries}`, ESPN `/nfl/player/`, `/nfl/players`, `/nfl/team/{roster,depth,injuries}/` and listing routes, team `/team/injury-report`, `/roster`, `/depth-chart`, `/transactions` (also directly under `/`), and NBC `[/nfl]/<slug>/<numeric-or-UUID-id>` profiles (including `/news` and `/stats`), the player-news index and PFT landing/rumor-mill indexes (including team indexes). Exact NFL and team `/news` indexes and the verified 49ers `/news/morning-report` and `/news/roster-news` indexes are also rejected; article paths beneath `/news/<slug>` remain eligible. Historical saved citations remain decodable; the new path rule applies when admitting current research, so it does not invalidate stored draft history. Before returning no sources, research searches team `/news/` injury, practice and roster-move reports, NFL `/news/`, ESPN `/nfl/story/`, and NBC/PFT articles. A dated per-game injury report is citable; a rolling report page is not. Dated articles such as `/news/nfl-week-8-injury-report-2026-season` and NBC’s dated player-news articles remain eligible. Invalid sources are dropped individually. A lookup returns an evidence gap only when no valid recent dated source remains. An empty sources array records `no_sources_returned`; sources that all fail schema or URL validation record `invalid_source`; structurally valid sources with no acceptable date record `invalid_date`. The tool warns that summary claims outside the retained sources are unverified. Current admission also extracts valid full calendar dates from URL path segments (`/YYYY-MM-DD/` or `/YYYY/MM/DD/`); a difference from `reportedAt` of more than one day rejects that source as `url_date_mismatch`. Invalid path dates and year-only slugs are not publication evidence. This check leaves stored citations decodable. Among the verified publisher URL shapes, it covers only NBC player-news citations: it would not have caught the round-2 NFL.com wrong-year citation because that URL has no publication date. The prompt asks the model to confirm year, month and day against the main article’s byline or `datePublished`, ignore sidebar, related-story and page-level dates, and use null if the year cannot be confirmed. Prompt compliance remains probabilistic; this does not independently verify article truth. Draft sources appear under **Why**. HTTPS links open externally only for the approved news hosts; in-app navigation remains blocked. News is advisory and cannot establish fantasy availability, override lineup validation, or replace rankings/projections. Old conversation reports must be rechecked before treating them as current. The request UI shows **Checking news…** during real lookups; automatic strategy stubs do not show that phase.

The research prompt uses the same exact host list as citation validation. Search domain filters may return other subdomains; the researcher must retrieve an approved-host article before citing it, never merely rewrite the returned URL.

Approved source hosts are exactly `nfl.com`, `www.nfl.com`, `amp.nfl.com`, `espn.com`, `www.espn.com`, `www.nbcsports.com`, and these official team article hosts, verified against the [NFL team directory](https://www.nfl.com/teams/) and live HTTPS article retrieval on October 29, 2026:

- `www.azcardinals.com`
- `www.atlantafalcons.com`
- `www.panthers.com`
- `www.chicagobears.com`
- `www.dallascowboys.com`
- `www.detroitlions.com`
- `www.packers.com`
- `www.therams.com`
- `www.vikings.com`
- `www.neworleanssaints.com`
- `www.giants.com`
- `www.philadelphiaeagles.com`
- `www.49ers.com`
- `www.seahawks.com`
- `www.buccaneers.com`
- `www.commanders.com`
- `www.baltimoreravens.com`
- `www.buffalobills.com`
- `www.bengals.com`
- `www.clevelandbrowns.com`
- `www.denverbroncos.com`
- `www.houstontexans.com`
- `www.colts.com`
- `www.jaguars.com`
- `www.chiefs.com`
- `www.raiders.com`
- `www.chargers.com`
- `www.miamidolphins.com`
- `www.patriots.com`
- `www.newyorkjets.com`
- `www.steelers.com`
- `www.tennesseetitans.com`

The Eagles article responses use `www.philadelphiaeagles.com` even though their canonical metadata currently points to the site homepage. ProFootballTalk’s legacy `profootballtalk.nbcsports.com` host redirects to `www.nbcsports.com/nfl/profootballtalk`. Its canonical articles use `/nfl/profootballtalk/rumor-mill/news/<slug>` with displayed publication dates and `datePublished` metadata, so they are already eligible on `www.nbcsports.com`; no extra host is needed. Other NBC subdomains remain rejected. Rotoworld redirects to NBC Sports, so no separate Rotoworld host is allowed. This is not a wildcard subdomain allowance; credentials, non-HTTPS URLs, and nonstandard ports remain rejected in source validation and Electron’s external-link handler.

## AI-first Team Manager

Team Manager follows the same ownership rule as the draft assistant: deterministic code supplies evidence and safety facts, while the Assistant owns strategic judgment. The model receives the current Sleeper starters and bench, slot eligibility, roster counts, current matchup state, league activity, readiness warnings, and inferred available players. Available players are grouped by separate raw weekly-projection, ROS ECR, draft-ECR-fallback, and positional-retrieval signals; the catalog is alphabetical and no composite score or local winner is supplied.

Team Manager also exposes `search_available_players` against the complete enriched availability snapshot captured for the question. It accepts a name and optional position, returns at most ten raw evidence records, and excludes rostered players. Positional coverage includes up to twelve players per position ordered by weekly projection, then ROS rank, then draft ECR fallback, with names breaking ties. This retrieval order is not a recommendation. The full search pool stays out of the prompt; the team brief is sent once.

The local engine does not choose lineup swaps, waiver additions, drops, weakest positions, or roster priorities. The Assistant must verify that a proposed starter is rostered and slot-eligible, that an addition appears in the inferred available-player evidence, and that a proposed drop is on the user's roster. Missing or partial weekly and season-value data must lower confidence rather than triggering rank-based fallback advice. Draft ECR fallback is always identified as provisional and never presented as ROS evidence.

The renderer calls the strategist the Assistant and names Codex, Claude Code, or Antigravity only where the user installs, signs in to, or configures them. It keeps the actual Sleeper lineup first, with the one-line Assistant composer below it. The composer opens the full conversation after a question, the top bar keeps the matchup and Manage data visible, readiness details and imports live in Manage data, and league activity is one line with a disclosure, shown only when there is activity. When the Assistant is unavailable, Team Manager does not substitute a deterministic recommendation.

## AI scheduling and progress

Each provider keeps one active main turn. User questions in either workspace and explicit
strategy retries run before queued automatic strategy refreshes; an active turn is
never preempted. Pending refreshes coalesce by draft/team scope, rejecting older
callers with a safe 409 response and keeping the highest priority among the
coalesced requests. Before execution, strategy refreshes recheck the
normalized draft revision, reset generation, and request cancellation. A turn that was already
running returns its validated answer for display only. Thread reuse and provider cleanup on
settings changes, reset, and shutdown remain in place.

The renderer polls `GET /ai/requests/:requestId` only during its active request,
using an opaque random handle in `X-AI-Request`. Like every non-health route, status
and `DELETE /ai/requests/:requestId` require the per-launch capability token.
Status returns only `queued`, `thinking`, `news`, or null after cleanup; it never
returns prompts, player names, queries, or answer text. The existing live regions
announce “Thinking…” initially, “Waiting for another Assistant request…” only when the
provider is waiting behind another operation, and “Checking news…” during news lookup.
Context changes/unmount cancel queued work and stop polling without interrupting an
already-running model turn or admitting its result into the new context.

While a question is in flight, both ask panels change the send button to
**Cancel**. Cancel aborts the renderer request, which closes the HTTP call, sends
`DELETE /ai/requests/:requestId` so queued work is skipped, and stops polling. A
model turn that already started finishes in the background; its answer is not
shown, and the renderer shows a cancelled bubble with Retry. Renderer follow-up
history includes only completed question/answer pairs, excluding both halves of
cancelled or failed turns. Reused Codex app-server threads and Claude Code and Antigravity conversation processes keep their
own context and omit renderer history, so the model may still remember a cancelled turn.

Copy diagnostics and support reports include `aiTimings`, the latest 20 completed
main operations in this provider session. Entries contain only the request kind
(`draft_strategy`, `draft_question`, `team_question`) and elapsed milliseconds:
`queueMs` includes queue wait and the preflight freshness check (a Sleeper fetch
for strategy refreshes); `modelMs` includes startup and
thread setup but excludes dynamic-tool wait, `toolMs` is the union of dynamic-tool
intervals, and `newsMs` is the news-tool subset of that wait. These are wall-clock
phase measurements, not model CPU time. Errors during turns are counted; skipped
requests and startup failures have no completed-turn entry. Provider replacement
or reset discards the in-memory history. No content or identifiers are retained.
