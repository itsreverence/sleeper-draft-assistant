import { describe, expect, it } from "vitest";

import { createTeamTools } from "./team-tools";
import type { TeamAiContext, TeamAvailablePlayerEvidence } from "./types";

const evidence = (playerId: string, name: string, position: TeamAvailablePlayerEvidence["position"] = "WR"): TeamAvailablePlayerEvidence => ({
  schedule: null, byeWeek: null, playerId, name, team: "CIN", position,
  weeklyProjectedPoints: null, weeklyProjectionWeek: null, restOfSeasonRank: null, restOfSeasonBestRank: null,
  restOfSeasonWorstRank: null, draftEcrFallbackRank: null, draftEcrFallbackPositionRank: null, riskTags: [], sleeperStatus: null,
});

function search(players: TeamAvailablePlayerEvidence[], args: unknown) {
  const context = { availablePlayerEvidence: [], availablePlayerSearchEvidence: players } as unknown as TeamAiContext;
  return createTeamTools(context)[0]!.execute(args);
}

describe("search_available_players", () => {
  const pool = [evidence("1", "Ja'Marr Chase"), evidence("2", "Amon-Ra St. Brown"), evidence("3", "Kenneth Walker III", "RB"), evidence("4", "Devon Achane", "RB")];

  it.each([["jamarr", "1"], ["amon ra", "2"], ["Kenneth Walker", "3"], ["Kenneth Walker Jr.", "3"], ["DEVON", "4"], ["Dévon", "4"]])(
    "matches %s regardless of punctuation, case, accents and suffixes", async (name, playerId) => {
      expect(await search(pool, { name })).toMatchObject({ totalMatches: 1, players: [{ playerId }] });
    });

  it("filters by position", async () => {
    expect(await search(pool, { name: "e", position: "RB" })).toMatchObject({ totalMatches: 2 });
  });

  it("rejects a query with no letters or numbers", async () => {
    await expect(search(pool, { name: "." })).rejects.toThrow("letters or numbers");
  });
});
