# Privacy and local data

Sleeper Draft Assistant is local-first, but it processes fantasy-league and optional AI-provider data. This document describes the current behavior.

## Network requests

The application may contact:

- Sleeper's public, tokenless API for users, leagues, rosters, drafts, picks, players, and NFL state;
- a locally installed Codex app-server when that provider is selected;
- a locally installed Claude Code CLI when that provider is selected;
- a locally installed Antigravity CLI (`agy`) when that provider is selected;
- public NFL.com and ESPN news through Codex hosted web search, Claude Code WebSearch, or Antigravity `search_web` when the AI requests a player-news lookup;
- external websites when the user follows an allowlisted link.

The default no-provider mode makes no external AI request and does not show local pick recommendations. FantasyPros files are selected and imported by the user; the app does not download rankings or redistribute their contents. When Codex strategy is enabled, the local app-server receives a compact draft packet and may query an immutable in-memory available-player snapshot through the app's read-only search tool.

Player-news lookups send a separate Codex context containing only public player identity, topic, and time. They do not receive league identifiers, roster history, imported values, or the original user question. Hosted searches are handled by OpenAI and may retrieve external public pages. This can add latency and account usage. Source links and summaries may appear in chat and persisted draft decisions; no separate news database is created. Read-only sandboxing does not itself disable hosted search: ordinary threads explicitly disable it and isolated research threads enable it. Strategy, question and research threads disable all user-configured MCP servers through per-thread overrides. If the effective MCP configuration cannot be read and validated, the request stops before thread creation. Your Codex configuration and credentials are unchanged. Retrieved content remains untrusted.

With Claude Code, the same compact packets reach the local `claude` CLI over stdin, and its prompts and model requests go to Anthropic under the user's Claude account. The app's read-only tools are served to it from a loopback-only MCP server protected by a bearer token generated for each Claude Code session and kept in an owner-only temporary file. Each run loads no user or project settings, hooks, `CLAUDE.md` files, or MCP servers, saves no session transcript, and stops before the model acts if Claude Code reports any other tool or server. News lookups run in a separate Claude Code process with only WebSearch and the same public-only prompt. Searches are handled by Anthropic. Your Claude Code configuration and credentials are unchanged.

With Antigravity, the same compact packets reach the local `agy` CLI over stdin, and its prompts and model requests go to Google under the user's Antigravity account or Gemini API key. The app's read-only tools are served from the same loopback-only MCP server, with a bearer token kept in an owner-only file inside a private temporary workspace. Each run uses an app-owned custom agent with no built-in tools beyond what it needs, denies shell, file, and URL tools, and denies every MCP server from the user's agy configuration. The app stops the process if agy reports any other tool step. News lookups run in a separate `agy` process with only `search_web`, every MCP server denied, and the same public-only prompt. Searches are handled by Google. agy writes each conversation to its local history while the session is open; the app runs a best-effort `agy conversations clean --yes <id>` after the session exits, though an abrupt crash or forced termination can leave entries behind that you can remove with `agy conversations clean`. The app reads the names of MCP servers in `~/.gemini/config/mcp_config.json` but does not change your Antigravity configuration or credentials.

Web search defaults on and can be disabled in Assistant settings. Saving a change closes active provider/research sessions and resets chat context. Disabling it prevents further news lookups but does not delete sources already saved in draft decision history or erase data held by external providers.

## Local data

The local SQLite database may contain:

- settings and provider selection;
- Sleeper league, roster, user, and draft identifiers needed for app state;
- imported ranking values and import summaries;
- imported weekly projection values and import summaries;
- recommendation and decision snapshots.
- the latest AI draft plan for each draft team and provider.

The packaged app writes its substantive records beneath Electron's per-user application-data directory, in a `data` subdirectory. Renderer convenience preferences, including the remembered Sleeper username, are stored separately in Electron's Chromium profile beneath the same application-data directory. Development writes database records to repository `data/` unless `SLEEPER_AI_DATA_DIR` is set.

POSIX directories/files are created with owner-only `0700`/`0600` permissions. Windows uses the current profile's ACLs; chmod-style guarantees do not apply there.

## Authentication material

The supported Codex app-server, Claude Code, and Antigravity providers rely on the user's separate local installation and login. Sleeper Draft Assistant does not persist Codex, Claude, or Antigravity credentials itself. The Claude Code status check reads only whether the CLI is signed in; it does not store or display the account details the CLI reports. The Antigravity status check reads only the model names that `agy models` lists. On first launch after upgrading from a development build that offered the removed direct-backend experiment, the app resets that provider setting to deterministic mode and deletes its obsolete local token file.

The local API capability token is generated for each launch and kept in process memory plus renderer session storage so a renderer reload can recover. It is not written to local storage or SQLite and is not intended to persist across application sessions.

## Diagnostics

The **Copy diagnostics** action excludes provider tokens and raw imported rankings. The downloadable support report adds redacted decision-event metadata such as timestamps, triggers, pick counts, confidence, and aggregate assumption/risk counts. It excludes draft, league, roster, team, snapshot, and player identifiers; names; recommendation text; imported values; configured executable paths; and provider credentials.

Diagnostics and support reports can still contain versions, provider and model names, storage counts, and runtime details. They also include up to 20 recent news-lookup outcomes and elapsed milliseconds from the current provider session. These entries contain no player names, prompts, source URLs, article contents, local paths, or raw errors. They are held in memory and discarded when the provider is replaced or the app closes. Review the JSON before sharing it, and redact anything you consider sensitive.

Never post unredacted database files, ranking exports, screenshots with league identifiers, or provider-auth material to public issues.

## Deleting data

The **Local data** line in Settings opens controls to clear all ranking imports, weekly projections, or recommendation history. **Delete all local app data** resets those records, provider settings, and renderer connection preferences, then returns to the connection screen. The reset requires explicit typed confirmation. The database portion is committed as one local action. Failure before file replacement preserves prior data. If the file was replaced but durability could not be confirmed, the app keeps the new state and asks you to retry. Active AI work is closed when reset begins; pending requests cannot repopulate imports, settings, plans, or recommendation history afterward.

For manual removal of substantive records, close the app completely, locate Electron's per-user directory for **Sleeper Draft Assistant**, and delete its `data` directory. Delete the entire application-data directory if you also want to remove Chromium-backed convenience preferences. In development, delete repository `data/` or the directory assigned to `SLEEPER_AI_DATA_DIR`.

Deletion is local and immediate; the app has no cloud account to erase. It cannot delete data held independently by Sleeper, FantasyPros, OpenAI, or other providers.

### Team Manager NFL schedule

Team Manager also contacts the tokenless, read-only `https://api.sleeper.app/schedule/nfl/regular/<season>` endpoint. Only the season is sent; the request contains no league, roster, imported rankings or credentials. The undocumented response is strictly validated and successful results are cached per season for six hours and unavailable results for two minutes in local process memory, with no new files or database records. Closing the app or **Delete all local app data** discards this cache, including pending cache entries. Schedule facts enter the normal Team Manager Codex context. If the endpoint fails, the app displays a generic unavailable note, uses imported draft byes only for current recognized NFL teams and otherwise reports unknown bye status. Raw upstream errors are not logged or returned. Demo mode does not request a schedule.

Schedule requests use a single 2.5-second attempt so an unavailable endpoint does not hold up Team Manager for long. Unknown bounded game-status strings become `unknown` without discarding the season. Free agents, teamless players and unrecognized teams have unknown bye status. Preseason and postseason views have no weekly schedule facts; an unknown phase requires an explicitly selected week.
