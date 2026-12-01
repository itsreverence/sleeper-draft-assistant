import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WeeklyProjectionImportStore } from "../weekly-projections-import";
import { buildTeamAiContext } from "../ai/team-context";
import { TeamDataReadinessSchema, TeamManagerStateSchema } from "@sleeper-draft-assistant/shared";
import type { Player, TeamManagerState } from "@sleeper-draft-assistant/shared";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

import type { StoredRankingImport } from "../rankings-import";
import type { StoredSeasonValueRankingImport } from "../ros-rankings-import";
import { syntheticSchedule } from "../testing/schedule-fixture";
import { registerTeamRoutes } from "./team-routes";
import { LocalDataResetCoordinator, LocalDataResetError } from "../local-data-reset";

const player: Player = {
  id: "gibbs",
  sleeperId: "gibbs",
  name: "Jahmyr Gibbs",
  team: "DET",
  position: "RB",
  projectedPoints: 0,
  projectionSource: "sleeper_search_rank",
  adp: null,
  tier: null,
  riskTags: [],
};

const state: TeamManagerState = {
  league: {
    id: "league-1",
    name: "Fixture League",
    season: "2026",
    status: "in_season",
    teams: 8,
    scoring: "PPR",
    rosterSlots: { RB: 1, BN: 1 },
  },
  userTeam: { rosterId: "1", ownerId: "user-1", name: "Fixture Team" },
  roster: {
    starters: [{ slot: "RB", eligiblePositions: ["RB"], player }],
    bench: [],
    injuredReserve: [],
    taxi: [],
    positionCounts: { QB: 0, RB: 1, WR: 0, TE: 0, K: 0, DEF: 0 },
  },
  seasonPhase: "regular",
  week: 1,
  updatedAt: "2026-09-01T00:00:00.000Z",
  dataQuality: { playerValueSource: "Sleeper", limitations: [] },
};

const draftCsv = `RK,TIERS,PLAYER NAME,TEAM,POS,BYE WEEK,ECR VS. ADP
1,1,Jahmyr Gibbs,DET,RB1,8,-`;
const rosCsv = `RK,PLAYER NAME,TEAM,POS,SOS SEASON,SOS PLAYOFFS,ECR VS. ADP
2,Jahmyr Gibbs,DET,RB1,3 out of 5 stars,4 out of 5 stars,-`;

describe("Team Manager season value routes", () => {
  it.each(["/team", "/team/ask"])("fetches each upstream resource once for %s", async (route) => {
    vi.resetModules();
    const { SleeperClient } = await import("../sleeper");
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === "/league/league-1") return Response.json({ league_id: "league-1", season: "2026", roster_positions: ["RB", "BN"], scoring_settings: { rec: 1 } });
      if (pathname === "/league/league-1/rosters") return Response.json([{ roster_id: 1, owner_id: "user-1", players: ["gibbs"], starters: ["gibbs"] }]);
      if (pathname === "/league/league-1/users") return Response.json([{ user_id: "user-1" }]);
      if (pathname === "/players/nfl") return Response.json({ gibbs: { player_id: "gibbs", full_name: "Jahmyr Gibbs", sport: "nfl", position: "RB", team: "DET" } });
      if (pathname === "/state/nfl") return Response.json({ season: "2026", season_type: "regular", week: 1 });
      return Response.json([]);
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const app = new Hono();
      registerTeamRoutes(app, {
        localDataReset: new LocalDataResetCoordinator({} as never),
        sleeperClient: new SleeperClient("https://example.test"),
        aiProviderManager: { get: () => ({ answerTeamQuestion: async () => ({ provider: {}, answer: "Fixture answer" }) }) } as never,
        getSettingsStore: () => ({ get: () => ({}) }) as never,
        getRankingImportStore: () => ({ get: () => null }) as never,
        getSeasonProjectionImportStore: () => ({ get: () => null }) as never,
        getAdpImportStore: () => ({ get: () => null }) as never,
        getSeasonValueRankingImportStore: () => ({ get: () => null }) as never,
        getWeeklyProjectionImportStore: () => ({ get: () => null }) as never,
        handleRouteError: (context, error) => context.json({ error: String(error) }, 500),
      });
      const response = await app.request(`/leagues/league-1${route}`, route.endsWith("ask")
        ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question: "Who is available?" }) }
        : undefined);
      expect(response.status, JSON.stringify(await response.json())).toBe(200);
      for (const resource of ["/players/nfl", "/state/nfl", "/league/league-1", "/league/league-1/rosters", "/league/league-1/users", "/league/league-1/matchups/1"]) {
        expect(fetchMock.mock.calls.filter(([input]) => new URL(String(input)).pathname === resource), resource).toHaveLength(1);
      }
    } finally { vi.unstubAllGlobals(); }
  });

  it.each(["missing", "zero-match", "header-only", "matched", "legacy"] as const)(
    "reports %s weekly files truthfully through import, reload and Assistant context",
    async (kind) => {
      const dir = mkdtempSync(path.join(tmpdir(), "sda-readiness-route-"));
      try {
        const filePath = path.join(dir, "weekly.json");
        let store = new WeeklyProjectionImportStore(filePath);
        const runners = Array.from({ length: 7 }, (_, index) => ({
          ...player, id: `rb-${index}`, sleeperId: `rb-${index}`, name: `Runner ${index}`,
        }));
        const kicker: Player = { ...player, id: "k", sleeperId: "k", name: "Kicker", position: "K" };
        const currentState = structuredClone(state);
        currentState.league.rosterSlots = { RB: 1, K: 1, BN: 6 };
        currentState.roster.starters = [
          { slot: "RB", eligiblePositions: ["RB"], player: runners[0]! },
          { slot: "K", eligiblePositions: ["K"], player: kicker },
        ];
        currentState.roster.bench = runners.slice(1);
        const app = new Hono();
        registerTeamRoutes(app, {
          localDataReset: new LocalDataResetCoordinator({} as never),
          sleeperClient: {
            getNflSchedule: async () => null,
            getTeamManagerState: async () => structuredClone(currentState),
            getTeamWeekContext: async () => null,
            getTeamActivitySummary: async () => null,
            getProjectionImportPlayers: async () => [...runners, kicker],
          } as never,
          aiProviderManager: {} as never,
          getSettingsStore: () => ({} as never),
          getRankingImportStore: () => ({ get: () => null }) as never,
          getSeasonProjectionImportStore: () => ({ get: () => null }) as never,
          getAdpImportStore: () => ({ get: () => null }) as never,
          getSeasonValueRankingImportStore: () => ({ get: () => null }) as never,
          getWeeklyProjectionImportStore: () => store,
          handleRouteError: (context, error) => context.json({ error: String(error) }, 500),
        });
        const files = [{
          position: "RB",
          csvText: "Player,Team,ATT,YDS,TDS,REC,YDS,TDS,FL,FPTS\n"
            + runners.map((runner) => `${runner.name},DET,10,50,1,2,20,0,0,15`).join("\n"),
        }];
        if (kind !== "missing") files.push({
          position: "K",
          csvText: "Player,Team,FG,FGA,XPT,FPTS"
            + (kind === "header-only" ? "" : `\n${kind === "matched" ? "Kicker" : "Unknown Kicker"},DET,2,2,3,9`),
        });
        const response = await app.request("/leagues/league-1/projections/weekly/import?userRosterId=1", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ season: "2026", week: 1, files }),
        });
        expect(response.status).toBe(200);
        const imported = await response.json();
        if (kind === "legacy") {
          const saved = store.get({ leagueId: "league-1", season: "2026", week: 1 })!;
          // 0.1.1 merged summaries retained K results but dropped K from positions.
          writeFileSync(filePath, JSON.stringify({ "league-1:2026:1": {
            summary: { ...saved.summary, positions: ["RB"], position: "RB" },
            players: Array.from(saved.playersById.entries()),
          } }));
        }
        store = new WeeklyProjectionImportStore(filePath);
        const reloaded = await app.request("/leagues/league-1/team?userRosterId=1");
        expect(reloaded.status).toBe(200);
        const payload = await reloaded.json();
        const readiness = TeamDataReadinessSchema.parse(payload.dataReadiness);
        expect(readiness).toEqual(imported.dataReadiness);
        expect(readiness.status).toBe(kind === "matched" ? "ready" : "partial");
        expect(readiness.confidence).toBe(kind === "matched" ? "high" : "medium");
        expect(readiness.loadedPositions).toEqual(kind === "matched" ? ["RB", "K"] : ["RB"]);
        expect(readiness.missingPositions).toEqual(kind === "matched" ? [] : ["K"]);
        const warning = kind === "missing" ? "Missing projection files for K."
          : kind === "header-only" ? "K file has no rows." : "K file imported, but no players matched.";
        if (kind !== "matched") {
          expect(readiness.warnings).toContain(warning);
          if (kind !== "missing") expect(readiness.warnings.join(" ")).not.toContain("Missing projection files");
          const context = buildTeamAiContext(TeamManagerStateSchema.parse(payload.state), "Review my team", [], null, [], null, readiness);
          expect(JSON.stringify(context.teamBrief)).toContain(warning);
        }
        expect(payload.weeklyProjectionSummary.positions).toEqual(kind === "missing" ? ["RB"] : ["RB", "K"]);
        expect(payload.weeklyProjectionSummary.position).toBe(kind === "missing" ? "RB" : null);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it.each([
    ["rankings/ros/import", { season: "2026", scoring: "PPR", csvText: rosCsv }],
    ["projections/weekly/import", { season: "2026", week: 1, files: [{ position: "RB", csvText: "pending CSV" }] }],
  ])("rejects a pending %s import after local data reset", async (path, body) => {
    let resolveState!: (value: TeamManagerState) => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const pendingState = new Promise<TeamManagerState>((resolve) => { resolveState = resolve; });
    const set = vi.fn();
    const localDataReset = new LocalDataResetCoordinator({
      database: { batch: (action: () => void) => action() } as never,
      getResetTargets: () => ({ clearers: [], settingsStore: { reset: () => ({}) } as never }),
      restoreStores: () => {},
      closeActiveProvider: () => {},
    });
    const app = new Hono();
    registerTeamRoutes(app, {
      localDataReset,
      sleeperClient: {
        getNflSchedule: async () => null,
        getTeamManagerState: () => { markStarted(); return pendingState; },
        getTeamWeekContext: async () => null,
        getTeamActivitySummary: async () => null,
        getProjectionImportPlayers: async () => [player],
      } as never,
      aiProviderManager: {} as never,
      getSettingsStore: () => ({} as never),
      getRankingImportStore: () => ({ get: () => null }) as never,
      getSeasonProjectionImportStore: () => ({ get: () => null }) as never,
      getAdpImportStore: () => ({ get: () => null }) as never,
      getSeasonValueRankingImportStore: () => ({ get: () => null, set }) as never,
      getWeeklyProjectionImportStore: () => ({ get: () => null, set }) as never,
      handleRouteError: (context, error) => context.json({ error: String(error) }, error instanceof LocalDataResetError ? 409 : 500),
    });
    const response = app.request(`/leagues/league-1/${path}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    await started;
    localDataReset.reset();
    resolveState(state);
    expect((await response).status).toBe(409);
    expect(set).not.toHaveBeenCalled();
  });

  it("reuses connected draft ECR, upgrades to ROS, and blocks a fallback downgrade", async () => {
    const draftImport: StoredRankingImport = {
      summary: {
        source: "fantasypros",
        scoring: "PPR",
        rowsParsed: 1,
        matched: 1,
        unmatched: [],
        ambiguous: [],
        appliedAt: "2026-08-20T00:00:00.000Z",
      },
      playersById: new Map([[player.id, {
        rank: 1,
        tier: 1,
        positionRank: 1,
        byeWeek: 8,
        ecrVsAdp: null,
        sosSeasonStars: null,
      }]]),
    };
    let explicitImport: StoredSeasonValueRankingImport | null = null;
    let currentState = structuredClone(state);
    const getNflSchedule = vi.fn().mockResolvedValue(null);
    const app = new Hono();
    registerTeamRoutes(app, {
      localDataReset: new LocalDataResetCoordinator({} as never),
      sleeperClient: {
        getNflSchedule,
        getTeamManagerState: async () => structuredClone(currentState),
        getTeamWeekContext: async () => null,
        getTeamActivitySummary: async () => null,
        getAvailablePlayers: async () => [],
        getProjectionImportPlayers: async () => [player],
      } as never,
      aiProviderManager: {} as never,
      getSettingsStore: () => ({} as never),
      getRankingImportStore: () => ({ get: (draftId: string) => draftId === "draft-1" ? draftImport : null }) as never,
      getSeasonProjectionImportStore: () => ({ get: () => null }) as never,
      getAdpImportStore: () => ({ get: () => null }) as never,
      getSeasonValueRankingImportStore: () => ({
        get: () => explicitImport,
        set: (_key: unknown, value: StoredSeasonValueRankingImport) => { explicitImport = value; },
        delete: () => { explicitImport = null; return true; },
      }) as never,
      getWeeklyProjectionImportStore: () => ({ get: () => null }) as never,
      handleRouteError: (context, error) => context.json({ error: String(error) }, 500),
    });

    const fallbackResponse = await app.request("/leagues/league-1/team?userRosterId=1&draftId=draft-1");
    expect(fallbackResponse.status).toBe(200);
    const fallbackPayload = await fallbackResponse.json();
    expect(fallbackPayload.rosRankingSummary).toMatchObject({
      rankingType: "draft-ecr-fallback",
      rankingOrigin: "draft-import",
    });
    expect(fallbackPayload.state.roster.starters[0].player).toMatchObject({
      importedRank: 1,
      importedSource: "FantasyPros draft ECR fallback",
    });
    const byeResponse = await app.request("/leagues/league-1/team?userRosterId=1&draftId=draft-1&week=8");
    expect((await byeResponse.json()).state.roster.starters[0].player.schedule).toMatchObject({ onBye: true, source: "draft_import", week: 8 });
    expect(fallbackPayload.state.roster.starters[0].player.rosRank).toBeUndefined();

    getNflSchedule.mockResolvedValue(syntheticSchedule);
    const scheduleResponse = await app.request("/leagues/league-1/team?userRosterId=1&draftId=draft-1&week=9");
    const schedulePayload = await scheduleResponse.json();
    expect(schedulePayload.state.scheduleStatus).toEqual({ available: true, week: 9 });
    expect(schedulePayload.state.roster.starters[0].player).toMatchObject({ byeWeek: 9, schedule: { source: "sleeper", onBye: true, week: 9 } });
    for (const phase of ["preseason", "postseason", "unknown"] as const) {
      currentState = { ...state, seasonPhase: phase, week: null };
      for (const query of ["", "&week=9"]) {
        const response = await app.request(`/leagues/league-1/team?userRosterId=1&draftId=draft-1${query}`);
        const payload = await response.json();
        const pinnedUnknown = phase === "unknown" && query !== "";
        expect(payload.state.scheduleStatus.week).toBe(pinnedUnknown ? 9 : null);
        expect(payload.state.roster.starters[0].player.schedule).toMatchObject({
          week: pinnedUnknown ? 9 : null, onBye: pinnedUnknown ? true : null, opponent: null, homeAway: null, gameStatus: null,
        });
      }
    }
    currentState = structuredClone(state);
    getNflSchedule.mockResolvedValue(null);

    const rosResponse = await importRankings(app, rosCsv);
    expect(rosResponse.status).toBe(200);
    expect((await rosResponse.json()).summary.rankingType).toBe("ros-ecr");

    const teamResponse = await app.request("/leagues/league-1/team?userRosterId=1&draftId=draft-1");
    expect(teamResponse.status).toBe(200);
    const teamPayload = await teamResponse.json();
    expect(teamPayload.rosRankingSummary.rankingType).toBe("ros-ecr");
    expect(teamPayload.state.roster.starters[0].player).toMatchObject({
      rosRank: 2, rosPositionRank: 1, rosSource: "FantasyPros", rosBestRank: null,
    });
    expect(teamPayload.state.roster.starters[0].player.importedRank).toBeUndefined();

    const downgradeResponse = await importRankings(app, draftCsv);
    expect(downgradeResponse.status).toBe(409);
    expect(await downgradeResponse.json()).toEqual({
      error: "Current ROS ECR is already active. Draft ECR fallback cannot replace it.",
    });
    expect((explicitImport as unknown as StoredSeasonValueRankingImport).summary.rankingType).toBe("ros-ecr");

    const clearResponse = await app.request("/leagues/league-1/rankings/ros?season=2026&scoring=PPR", { method: "DELETE" });
    expect(await clearResponse.json()).toEqual({ deleted: true });
    const restoredResponse = await app.request("/leagues/league-1/team?userRosterId=1&draftId=draft-1");
    const restoredPayload = await restoredResponse.json();
    expect(restoredPayload.rosRankingSummary.rankingType).toBe("draft-ecr-fallback");
    expect(restoredPayload.state.roster.starters[0].player.rosRank).toBeUndefined();
    expect(restoredPayload.state.roster.starters[0].player.importedRank).toBe(1);
  });
});

function importRankings(app: Hono, csvText: string) {
  return app.request("/leagues/league-1/rankings/ros/import?userRosterId=1&draftId=draft-1", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source: "fantasypros", season: "2026", scoring: "PPR", csvText }),
  });
}
