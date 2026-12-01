import { PositionSchema } from "@sleeper-draft-assistant/shared";
import { z } from "zod";

import { normalizeName } from "../rankings-import";
import type { AiTool, TeamAiContext } from "./types";

const SearchAvailablePlayersInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  position: PositionSchema.optional(),
  limit: z.number().int().min(1).max(10).default(10),
}).strict();

export function createTeamTools(context: TeamAiContext): AiTool[] {
  const players = structuredClone(context.availablePlayerSearchEvidence ?? context.availablePlayerEvidence);
  return [{
    definition: {
      type: "function",
      name: "search_available_players",
      description: "Search the captured league's available players by name, with optional position. Returns raw evidence, not recommendations. Availability is captured when the question is asked.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          name: { type: "string", minLength: 1, maxLength: 80 },
          position: { type: "string", enum: PositionSchema.options },
          limit: { type: "integer", minimum: 1, maximum: 10, default: 10 },
        },
        required: ["name"],
      },
    },
    async execute(argumentsValue) {
      const parsed = SearchAvailablePlayersInputSchema.safeParse(argumentsValue);
      if (!parsed.success) throw new Error("Invalid available-player search. Supply a name, an optional supported position, and a limit from 1 to 10.");
      const { name, position, limit } = parsed.data;
      const query = normalizeName(name);
      if (!query) throw new Error("Invalid available-player search. Supply a player name with letters or numbers.");
      const matches = players.filter((player) =>
        normalizeName(player.name).includes(query) && (!position || player.position === position))
        .sort((a, b) => a.name.localeCompare(b.name) || a.playerId.localeCompare(b.playerId));
      return { totalMatches: matches.length, players: matches.slice(0, limit) };
    },
  }];
}
