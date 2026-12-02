# Sleeper Draft Assistant

An unofficial, local-first fantasy football draft and team-management assistant for Sleeper.

> [!WARNING]
> This is early, unofficial software. Validate every recommendation yourself and keep backups of anything important. Releases before 1.0 may still change stored data or behavior between versions.

![Sleeper Draft Assistant demo using synthetic data](docs/images/app-demo.png)

## What it does

- Connects to Sleeper's tokenless, read-only API by username, league, or draft.
- Tracks live and completed draft boards.
- Checks active Sleeper drafts for picks every two seconds. During transient failures, it keeps the last valid board visible, shows its sync age, and retries with bounded backoff.
- Keeps imported ECR, projections, and ADP as grounding evidence for AI strategy rather than presenting a local ranking as draft advice.
- Requires current ECR, season projections, Sleeper ADP, and a local Assistant (Codex, Claude Code, or Antigravity) before opening the normal AI draft workspace.
- Imports user-downloaded FantasyPros draft rankings, season projections, and Sleeper ADP exports; no third-party data is bundled or redistributed.
- Imports user-downloaded FantasyPros season value rankings and weekly projection CSVs for team-management analysis. Draft ECR remains a labeled fallback until ROS ECR is available.
- Stops weekly projection evidence from reaching the Assistant after the three-day freshness window and follows Sleeper automatically when the active fantasy week advances.
- Gives the Assistant the live roster, inferred availability, weekly projections, ROS ECR or labeled draft ECR fallback, Sleeper injury/practice/depth-chart status, matchup state, and league activity as separate evidence for team-management advice.
- Opens Team Manager on whether the lineup is OK. An attention box lists facts about starters and lineup data, such as a bye, a Sleeper injury status, an empty slot, or missing projections, and each one is a control that goes to the row or to the right place in **Manage data**. With nothing to report it says **Lineup looks set** and the fact that supports it, and it makes no such claim in preseason, postseason, or when the week is unknown. The app only reports these facts. The Assistant remains the strategist, and lineup changes are still made in Sleeper.
- Distinguishes preseason from regular-season fantasy weeks so future matchups are not presented as current.
- Refreshes visible Team Manager data from Sleeper every 60 seconds and when the app regains focus.
- Runs the Assistant locally through the Codex app-server integration, the Claude Code CLI, or the Antigravity CLI, with app-owned tools and fail-closed tool isolation.
- Lets the Assistant check public NFL.com, ESPN, official team-site and NBC Sports injury, practice, or role reporting when useful, with dated source links and bounded lookups. News supplements Sleeper state and imported values.
- Keeps a local conversation per draft or team while the app is running: one Codex process with a temporary thread per scope, or one Claude Code or Antigravity process per recent scope. Follow-up questions keep their context without the UI resending earlier messages.
- Uses the Assistant as the primary draft strategist near your turn. It reasons from neutral draft evidence and can search the full read-only available-player snapshot.
- Leads the draft room with one ranked shortlist near your turn and the board between turns. A player who gets picked is struck through and the Assistant's next choice moves up while a new call loads. Picks are still made in Sleeper.
- Labels recommendations as contingent targets until your team is on the clock, and shows the exact wait, turn pairing, elite fallers, and turn-range contingencies under **Why this call**.
- Keeps comparisons, candidate questions, and what-if analysis in one contextual draft conversation that remains grounded in the latest board.
- Carries a validated living draft plan across AI turns so current-pick focus, next-turn priorities, roster goals, and board changes stay coherent throughout the draft.
- Lets users add next-pick or rest-of-draft guidance, and lets AI chat propose guidance that is persisted only after explicit user confirmation.
- Shows explicit AI loading, unavailable, and not-configured states instead of substituting a local pick recommendation.
- Stores settings, imported rankings and projections, and decision history locally in SQLite.
- Shows a compact strategy-update timeline that keeps the latest living plan prominent, collapses repeated same-pick runs, and preserves older AI changes for review.

Sleeper is currently the only supported fantasy platform. Sleeper search rank is placeholder evidence only; import current draft data before relying on real-draft recommendations.

## League format support

| Format | Support |
| --- | --- |
| Standard, half-PPR, and PPR redraft | Supported |
| FLEX (including RB/WR and WR/TE flex) and superflex roster construction | Supported |
| Custom scoring and TE premium | Limited; the app warns when imported values may not match |
| IDP | Unsupported; defensive players are excluded from recommendations |
| Auction/salary drafts | Unsupported; budgets and nomination strategy are not modeled |
| Dynasty and keeper valuation | Not yet modeled as a dedicated strategy |

Roster slots, team count, rounds, and supported scoring settings come from Sleeper. FantasyPros draft and ROS ECR imports must match the league scoring format. Weekly `FPTS` are provider-scored, so users must export FantasyPros projections using the same scoring format as their Sleeper league.

Automatic draft Assistant calls skip live news to stay inside a pick clock, using supplied Sleeper status metadata. Typed questions and **Retry** still check news when material and Web search is enabled. Model response time can still exceed a short pick clock.

## Try the demo in about a minute

Requires Node.js 22.12 or later and npm.

```bash
git clone https://github.com/itsreverence/sleeper-draft-assistant.git
cd sleeper-draft-assistant
npm ci
npm run dev
```

Open `http://127.0.0.1:5173`, then choose **Try a demo draft**. The demo uses synthetic data and requires no Sleeper account or AI provider. Other teams pick every 4.5 seconds; it holds on your pick for 45 seconds before making the scripted selection.

## Use your Sleeper league

1. Enter your Sleeper username or user ID.
2. If needed, paste a Sleeper league URL or league ID.
3. Select the draft and confirm your team or draft slot.
4. Select Codex, Claude Code, or Antigravity, then export rankings for your scoring format from FantasyPros and import the CSV as the required ECR and tier signal.
5. Export the season projection files for QB, RB, WR, TE, K, and DST and import them together. The FLX file is not needed because it duplicates players from RB, WR, and TE.
6. Export FantasyPros Overall ADP and import it for the Sleeper and Real-Time market columns. A separate Real-Time ADP download is not required.
7. In Team Manager, use the connected draft ECR as provisional season-value evidence or import an Overall Draft ECR CSV. Replace it with the scoring-specific Overall ROS ECR CSV once FantasyPros publishes it; ROS always takes precedence.
8. Export the six weekly projection files for QB, RB, WR, TE, K, and DST, then import them together from Team Manager.
9. Enter the draft room after all three draft sources and the Assistant are ready, then review the recommendation evidence before making a pick or changing your team. If an active draft has already started before setup can be completed, emergency board-only access preserves live pick tracking without AI advice.

The app reads Sleeper data but does not submit picks, change lineups, or modify your Sleeper account.

## AI providers

A local Assistant provider, Codex, Claude Code, or Antigravity, is required for the normal draft-assistant workspace. Draft tracking and data imports do not themselves make AI requests, and an active draft can use emergency board-only recovery when the Assistant is unavailable. That recovery mode never presents pick recommendations or draft questions.

The Codex integration runs a locally installed Codex CLI through `codex app-server`. The Claude Code integration runs a locally installed `claude` CLI signed in with `claude auth login`, with only the app's read-only tools enabled. The Antigravity integration runs a locally installed `agy` CLI as a custom workspace agent with only the app's read-only tools. Provider communication stays in the local API process rather than the renderer. No provider credentials are stored by Sleeper Draft Assistant.

For Codex, Fast responses are enabled by default for lower live-draft latency and can be disabled in Settings. On GPT-5.6, Fast uses 2.5× ChatGPT credits. Claude Code defaults to the `sonnet` model alias, and Antigravity defaults to `gemini-4-neon-medium`.

See [AI providers](docs/AI_PROVIDERS.md) for setup and limitations.

## Desktop builds

```bash
npm run desktop          # Electron development
npm run desktop:package  # unpacked build for the current OS
npm run desktop:make     # distributable targets
```

Release builds are currently unsigned. Windows may display a SmartScreen warning, and macOS packaging/signing is not yet supported. Only install artifacts from this repository's Releases page once releases are published.

See [Installing on Windows](docs/INSTALLING.md) for artifact choices, checksum verification, local-data cleanup, updates, and rollback.

## Local data and privacy

The packaged app stores data beneath Electron's per-user application-data directory. Development uses `data/` in the repository unless `SLEEPER_AI_DATA_DIR` is set. Stored data can include league and draft identifiers, imported draft and season-value rankings, season and weekly projections, ADP, settings, user strategy guidance, and recommendation history.

Settings shows aggregate local-data counts, can download a redacted support report, and provides controls to clear imports, recommendation history, or all local app data.

The API binds only to `127.0.0.1` and protects non-health routes with a random per-launch capability token. On POSIX systems, local data directories and files are created with owner-only permissions. Windows uses its normal per-user profile ACLs; POSIX mode bits are not a Windows security guarantee.

Read [Privacy and local data](docs/PRIVACY.md) before sharing diagnostics or deleting local state.

## Development

```bash
npm ci
npm run check
npm test
npm run build
```

Useful docs:

- [Architecture](docs/ARCHITECTURE.md)
- [Development workflow](docs/WORKFLOW.md)
- [Browser verification](docs/VERIFICATION.md)
- [Roadmap](docs/ROADMAP.md)
- [Release process](docs/RELEASING.md)
- [Installing on Windows](docs/INSTALLING.md)
- [Contributing](CONTRIBUTING.md)
- [Security policy](SECURITY.md)

## Status and support

This is actively developed early software. Use [GitHub Issues](https://github.com/itsreverence/sleeper-draft-assistant/issues) for reproducible bugs and scoped feature requests. Do not post tokens, private league data, imported rankings, or unredacted diagnostics.

## Unofficial project notice

Sleeper Draft Assistant is an independent project and is not affiliated with, endorsed by, or sponsored by Sleeper, FantasyPros, OpenAI, ChatGPT, Anthropic, or Google. Sleeper, FantasyPros, OpenAI, ChatGPT, Codex, Anthropic, Claude, Claude Code, Google, Gemini, Antigravity, and related marks belong to their respective owners.

## License

[MIT](LICENSE)

### Team Manager NFL schedule

Team Manager reads Sleeper's public, tokenless NFL schedule to show selected-week BYE markers and opponents and supply the Assistant with schedule facts. This undocumented endpoint is cached only in local process memory for six hours on success or two minutes on failure. If unavailable, imported draft CSV byes are used only for current recognized NFL teams; other bye status remains unknown. See [Privacy](docs/PRIVACY.md) for network and deletion details.

Schedule requests use a single 2.5-second attempt so an unavailable endpoint does not hold up Team Manager for long. Unknown bounded game-status strings become `unknown` without discarding the season. Free agents, teamless players and unrecognized teams have unknown bye status. Preseason and postseason views have no weekly schedule facts; an unknown phase requires an explicitly selected week.
