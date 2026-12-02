import { z } from "zod";

// Stored timestamps may omit seconds; Zod 4 requires an explicit minute-precision branch.
const UtcDateTimeSchema = z.union([z.iso.datetime(), z.iso.datetime({ precision: -1 })]);

export const PositionSchema = z.enum(["QB", "RB", "WR", "TE", "K", "DEF"]);
export type Position = z.infer<typeof PositionSchema>;

export const PlayerSignalSourceSchema = z.enum(["mock", "sleeper_search_rank", "imported", "season_projection", "weekly_projection"]);
export type PlayerSignalSource = z.infer<typeof PlayerSignalSourceSchema>;

export const DraftScoringFormatSchema = z.enum(["PPR", "Half PPR", "Standard", "Custom", "Unknown"]);
export type DraftScoringFormat = z.infer<typeof DraftScoringFormatSchema>;

export const FormatCompatibilitySchema = z.object({
  level: z.enum(["supported", "caution", "unsupported"]),
  features: z.array(z.enum(["superflex", "te_premium", "custom_scoring", "idp", "auction"])),
  warnings: z.array(z.string()),
});
export type FormatCompatibility = z.infer<typeof FormatCompatibilitySchema>;

export const SleeperPlayerStatusSchema = z.object({
  rosterStatus: z.string().nullable(),
  injuryStatus: z.string().nullable(),
  injuryStartDate: z.string().nullable(),
  practiceParticipation: z.string().nullable(),
  depthChartPosition: z.string().nullable(),
  depthChartOrder: z.number().int().positive().nullable(),
  newsUpdatedAt: UtcDateTimeSchema.nullable(),
});
export type SleeperPlayerStatus = z.infer<typeof SleeperPlayerStatusSchema>;

export const PlayerSchema = z.object({
  id: z.string(),
  sleeperId: z.string(),
  name: z.string(),
  team: z.string(),
  position: PositionSchema,
  projectedPoints: z.number(),
  projectionSource: PlayerSignalSourceSchema,
  adp: z.number().nullable(),
  tier: z.number().nullable(),
  riskTags: z.array(z.string()),
  sleeperStatus: SleeperPlayerStatusSchema.optional(),
  importedRank: z.number().nullable().optional(),
  importedPositionRank: z.number().nullable().optional(),
  importedSource: z.string().nullable().optional(),
  schedule: z.object({
    season: z.string().nullable(), week: z.number().int().min(1).max(18).nullable(),
    source: z.enum(["sleeper", "draft_import", "unknown"]), onBye: z.boolean().nullable(),
    opponent: z.string().nullable(), homeAway: z.enum(["home", "away"]).nullable(), gameStatus: z.string().nullable(),
  }).optional(),
  byeWeek: z.number().nullable().optional(),
  ecrVsAdp: z.number().nullable().optional(),
  seasonProjectedPoints: z.number().nullable().optional(),
  seasonProjectionSource: z.string().nullable().optional(),
  seasonProjectionSeason: z.string().nullable().optional(),
  seasonProjectionCoverage: z.enum(["league_scored", "provider_approximation"]).nullable().optional(),
  adpSource: z.string().nullable().optional(),
  realTimeAdp: z.number().nullable().optional(),
  weeklyProjectedPoints: z.number().nullable().optional(),
  weeklyProjectionSource: z.string().nullable().optional(),
  weeklyProjectionSeason: z.string().nullable().optional(),
  weeklyProjectionWeek: z.number().nullable().optional(),
  rosRank: z.number().nullable().optional(),
  rosPositionRank: z.number().nullable().optional(),
  rosBestRank: z.number().nullable().optional(),
  rosWorstRank: z.number().nullable().optional(),
  rosAverageRank: z.number().nullable().optional(),
  rosStdDev: z.number().nullable().optional(),
  rosSource: z.string().nullable().optional(),
  rosSeason: z.string().nullable().optional(),
  rosScoring: DraftScoringFormatSchema.optional(),
});
export type Player = z.infer<typeof PlayerSchema>;

export const RankingImportSourceSchema = z.enum(["fantasypros"]);
export type RankingImportSource = z.infer<typeof RankingImportSourceSchema>;

export const RankingImportRequestSchema = z.object({
  source: RankingImportSourceSchema.default("fantasypros"),
  scoring: DraftScoringFormatSchema.default("Unknown"),
  csvText: z.string().min(1),
});
export type RankingImportRequest = z.infer<typeof RankingImportRequestSchema>;

export const AiProviderIdSchema = z.enum(["noop", "codex-app-server", "claude-code", "antigravity"]);
export type AiProviderId = z.infer<typeof AiProviderIdSchema>;

export function isLiveAiProvider(id: AiProviderId | null | undefined): boolean {
  return id === "codex-app-server" || id === "claude-code" || id === "antigravity";
}
export const AutomaticAiAuditModeSchema = z.enum(["off", "on_turn", "on_deck"]);
export type AutomaticAiAuditMode = z.infer<typeof AutomaticAiAuditModeSchema>;

export const AiDraftPlanSchema = z.object({
  updatedAtPick: z.number().int().positive(),
  approach: z.string().min(1).max(400),
  currentPickFocus: z.array(PositionSchema).max(3).default([]),
  nextTurnPriorities: z.array(PositionSchema).max(3).default([]),
  positionsThatCanWait: z.array(PositionSchema).max(6).default([]),
  rosterGoals: z.array(z.string().min(1).max(200)).min(1).max(5),
  watchItems: z.array(z.string().min(1).max(200)).max(5).default([]),
  changeSummary: z.string().min(1).max(300),
});
export type AiDraftPlan = z.infer<typeof AiDraftPlanSchema>;

export const DraftStrategyInstructionScopeSchema = z.enum(["next-pick", "draft"]);
export type DraftStrategyInstructionScope = z.infer<typeof DraftStrategyInstructionScopeSchema>;
export const DraftStrategyInstructionSourceSchema = z.enum(["manual", "ai-chat"]);
export type DraftStrategyInstructionSource = z.infer<typeof DraftStrategyInstructionSourceSchema>;
export const DraftStrategyProposalSchema = z.object({
  text: z.string().trim().min(1).max(280),
  scope: DraftStrategyInstructionScopeSchema,
});
export type DraftStrategyProposal = z.infer<typeof DraftStrategyProposalSchema>;
export const DraftStrategyInstructionSchema = DraftStrategyProposalSchema.extend({
  id: z.string().min(1).max(100),
  source: DraftStrategyInstructionSourceSchema,
  createdAtPick: z.number().int().positive(),
  createdAt: UtcDateTimeSchema,
});
export type DraftStrategyInstruction = z.infer<typeof DraftStrategyInstructionSchema>;

export const NEWS_SOURCE_HOSTS: readonly string[] = Object.freeze(["nfl.com", "www.nfl.com", "amp.nfl.com", "espn.com", "www.espn.com",
  "www.azcardinals.com",
  "www.atlantafalcons.com",
  "www.panthers.com",
  "www.chicagobears.com",
  "www.dallascowboys.com",
  "www.detroitlions.com",
  "www.packers.com",
  "www.therams.com",
  "www.vikings.com",
  "www.neworleanssaints.com",
  "www.giants.com",
  "www.philadelphiaeagles.com",
  "www.49ers.com",
  "www.seahawks.com",
  "www.buccaneers.com",
  "www.commanders.com",
  "www.baltimoreravens.com",
  "www.buffalobills.com",
  "www.bengals.com",
  "www.clevelandbrowns.com",
  "www.denverbroncos.com",
  "www.houstontexans.com",
  "www.colts.com",
  "www.jaguars.com",
  "www.chiefs.com",
  "www.raiders.com",
  "www.chargers.com",
  "www.miamidolphins.com",
  "www.patriots.com",
  "www.newyorkjets.com",
  "www.steelers.com",
  "www.tennesseetitans.com",
  "www.nbcsports.com",
]);

export function isNewsSourceUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.port
      && NEWS_SOURCE_HOSTS.includes(url.hostname);
  } catch { return false; }
}
// Known rolling routes seen in research, not dated /news/ articles.
export function isUndatedNewsListing(value: string): boolean {
  try {
    const url = new URL(value);
    if (!NEWS_SOURCE_HOSTS.includes(url.hostname)) return false;
    const path = decodeURIComponent(url.pathname).toLowerCase().replace(/\/+$/, "");
    if (["nfl.com", "www.nfl.com", "amp.nfl.com"].includes(url.hostname)) {
      return path === "/news" || /^\/(injuries|transactions|players)(\/|$)/.test(path)
        || /^\/teams\/[^/]+\/(roster|depth-chart|injuries)(\/|$)/.test(path);
    }
    if (["espn.com", "www.espn.com"].includes(url.hostname)) {
      return /^\/nfl\/(player|players|injuries|depth|transactions)(\/|$)/.test(path)
        || /^\/nfl\/team\/(roster|depth|injuries)(\/|$)/.test(path);
    }
    if (url.hostname === "www.nbcsports.com") {
      return /^\/nfl\/players?(\/|$)/.test(path)
        || /^(?:\/nfl)?\/[^/]+\/(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/(?:news|stats))?$/.test(path)
        || path === "/fantasy/football/player-news"
        || /^\/nfl\/profootballtalk(?:\/rumor-mill(?:\/[^/]+)?)?$/.test(path);
    }
    return path === "/news"
      || (url.hostname === "www.49ers.com" && /^\/news\/(?:morning-report|roster-news)$/.test(path))
      || /^\/(?:team\/)?(?:injury-report|app-injury-report|roster|players-roster|depth-chart|transactions)(\/|$)/.test(path);
  } catch { return false; }
}
export const NewsSourceSchema = z.object({
  title: z.string().trim().min(1).max(200),
  url: z.string().max(2000).refine(isNewsSourceUrl),
  reportedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  checkedAt: UtcDateTimeSchema.optional(),
});
export type NewsSource = z.infer<typeof NewsSourceSchema>;

export const AI_REASON_LINE_MAX_LENGTH = 120;

export const AiDraftDecisionSchema = z.object({
  basedOnPick: z.number().int().positive(),
  recommendedPlayerId: z.string().min(1),
  alternativePlayerIds: z.array(z.string().min(1)).max(4).default([]),
  verdict: z.enum(["strong", "reasonable", "avoid"]),
  confidence: z.enum(["high", "medium", "low"]),
  headline: z.string().min(1).max(120),
  summary: z.string().min(1).max(600),
  // The summary still carries the full call, so a bad line falls back to it rather than discarding a valid decision.
  reasonLine: z.string().trim().min(1).max(AI_REASON_LINE_MAX_LENGTH).optional().catch(undefined),
  reasons: z.array(z.string().min(1).max(240)).min(1).max(5),
  risks: z.array(z.string().min(1).max(240)).max(4).default([]),
  plan: AiDraftPlanSchema,
  newsSources: z.array(NewsSourceSchema).max(6).optional(),
});
export type AiDraftDecision = z.infer<typeof AiDraftDecisionSchema>;

function executableName(value: string): string | undefined {
  return value.trim().split(/[\\/]/).pop()?.toLowerCase();
}

export function isCodexExecutableReference(value: string): boolean {
  const name = executableName(value);
  return name === "codex" || name === "codex.exe" || name === "codex.cmd";
}

export function isClaudeExecutableReference(value: string): boolean {
  const name = executableName(value);
  return name === "claude" || name === "claude.exe" || name === "claude.cmd";
}

export function isAntigravityExecutableReference(value: string): boolean {
  const name = executableName(value);
  return name === "agy" || name === "agy.exe" || name === "agy.cmd";
}

export const DEFAULT_CODEX_MODEL = "gpt-5.6-terra";
export const CODEX_EXECUTABLE_REFERENCE_MESSAGE = "Enter codex or a path ending in codex, codex.exe, or codex.cmd.";
export const CodexServiceTierSchema = z.enum(["default", "fast"]);
export type CodexServiceTier = z.infer<typeof CodexServiceTierSchema>;
export const DEFAULT_CLAUDE_MODEL = "sonnet";
export const CLAUDE_EXECUTABLE_REFERENCE_MESSAGE = "Enter claude or a path ending in claude, claude.exe, or claude.cmd.";
export const DEFAULT_ANTIGRAVITY_MODEL = "gemini-4-neon-medium";
export const ANTIGRAVITY_EXECUTABLE_REFERENCE_MESSAGE = "Enter agy or a path ending in agy, agy.exe, or agy.cmd.";

export const AppSettingsSchema = z.object({
  aiProvider: AiProviderIdSchema.default("noop"),
  codexBin: z.string().trim().min(1).max(4_096).refine(isCodexExecutableReference, {
    error: CODEX_EXECUTABLE_REFERENCE_MESSAGE,
  }).default("codex"),
  codexModel: z.string().trim().min(1).default(DEFAULT_CODEX_MODEL),
  codexServiceTier: CodexServiceTierSchema.default("fast"),
  codexWebSearch: z.boolean().default(true),
  codexTimeoutMs: z.number().int().min(5_000).max(300_000).default(60_000),
  claudeBin: z.string().trim().min(1).max(4_096).refine(isClaudeExecutableReference, {
    error: CLAUDE_EXECUTABLE_REFERENCE_MESSAGE,
  }).default("claude"),
  claudeModel: z.string().trim().min(1).default(DEFAULT_CLAUDE_MODEL),
  claudeWebSearch: z.boolean().default(true),
  claudeTimeoutMs: z.number().int().min(5_000).max(300_000).default(60_000),
  antigravityBin: z.string().trim().min(1).max(4_096).refine(isAntigravityExecutableReference, {
    error: ANTIGRAVITY_EXECUTABLE_REFERENCE_MESSAGE,
  }).default("agy"),
  antigravityModel: z.string().trim().min(1).default(DEFAULT_ANTIGRAVITY_MODEL),
  antigravityWebSearch: z.boolean().default(true),
  antigravityTimeoutMs: z.number().int().min(5_000).max(300_000).default(60_000),
  automaticAiAudit: AutomaticAiAuditModeSchema.default("off"),
  aiSetupAcknowledged: z.boolean().default(false),
});
export type AppSettings = z.infer<typeof AppSettingsSchema>;

export function activeAiWebSearch(settings: {
  aiProvider: AiProviderId;
  codexWebSearch: boolean;
  claudeWebSearch: boolean;
  antigravityWebSearch: boolean;
}): boolean {
  if (settings.aiProvider === "claude-code") return settings.claudeWebSearch;
  if (settings.aiProvider === "antigravity") return settings.antigravityWebSearch;
  return settings.codexWebSearch;
}

export const AppSettingsUpdateSchema = z.object({
  aiProvider: AppSettingsSchema.shape.aiProvider.unwrap().optional(),
  codexBin: AppSettingsSchema.shape.codexBin.unwrap().optional(),
  codexModel: AppSettingsSchema.shape.codexModel.unwrap().optional(),
  codexServiceTier: AppSettingsSchema.shape.codexServiceTier.unwrap().optional(),
  codexWebSearch: AppSettingsSchema.shape.codexWebSearch.unwrap().optional(),
  codexTimeoutMs: AppSettingsSchema.shape.codexTimeoutMs.unwrap().optional(),
  claudeBin: AppSettingsSchema.shape.claudeBin.unwrap().optional(),
  claudeModel: AppSettingsSchema.shape.claudeModel.unwrap().optional(),
  claudeWebSearch: AppSettingsSchema.shape.claudeWebSearch.unwrap().optional(),
  claudeTimeoutMs: AppSettingsSchema.shape.claudeTimeoutMs.unwrap().optional(),
  antigravityBin: AppSettingsSchema.shape.antigravityBin.unwrap().optional(),
  antigravityModel: AppSettingsSchema.shape.antigravityModel.unwrap().optional(),
  antigravityWebSearch: AppSettingsSchema.shape.antigravityWebSearch.unwrap().optional(),
  antigravityTimeoutMs: AppSettingsSchema.shape.antigravityTimeoutMs.unwrap().optional(),
  automaticAiAudit: AppSettingsSchema.shape.automaticAiAudit.unwrap().optional(),
  aiSetupAcknowledged: AppSettingsSchema.shape.aiSetupAcknowledged.unwrap().optional(),
} satisfies Record<keyof typeof AppSettingsSchema.shape, z.ZodOptional>);
export type AppSettingsUpdate = z.infer<typeof AppSettingsUpdateSchema>;

export const RankingImportSummarySchema = z.object({
  source: RankingImportSourceSchema,
  rowsParsed: z.number(),
  matched: z.number(),
  unmatched: z.array(
    z.object({
      row: z.number(),
      name: z.string(),
      team: z.string().nullable(),
      position: PositionSchema.nullable(),
    }),
  ),
  ambiguous: z.array(
    z.object({
      row: z.number(),
      name: z.string(),
      team: z.string().nullable(),
      position: PositionSchema.nullable(),
      candidates: z.array(z.string()),
    }),
  ),
  scoring: DraftScoringFormatSchema.optional(),
  appliedAt: z.string(),
});
export type RankingImportSummary = z.infer<typeof RankingImportSummarySchema>;

export const SeasonProjectionImportRequestSchema = z.object({
  source: z.literal("fantasypros").default("fantasypros"),
  season: z.string().trim().min(4),
  files: z.array(z.object({
    position: PositionSchema,
    csvText: z.string().min(1),
  })).min(1).max(6),
});
export type SeasonProjectionImportRequest = z.infer<typeof SeasonProjectionImportRequestSchema>;

export const SeasonProjectionImportSummarySchema = z.object({
  source: z.literal("fantasypros"),
  season: z.string(),
  scoring: z.string(),
  positions: z.array(PositionSchema),
  rowsParsed: z.number(),
  matched: z.number(),
  unmatched: z.array(z.object({
    row: z.number(),
    name: z.string(),
    team: z.string().nullable(),
    position: PositionSchema.nullable(),
  })),
  ambiguous: z.array(z.object({
    row: z.number(),
    name: z.string(),
    team: z.string().nullable(),
    position: PositionSchema.nullable(),
    candidates: z.array(z.string()),
  })),
  approximatePositions: z.array(PositionSchema),
  warnings: z.array(z.string()),
  appliedAt: z.string(),
});
export type SeasonProjectionImportSummary = z.infer<typeof SeasonProjectionImportSummarySchema>;

export const AdpImportRequestSchema = z.object({
  source: z.literal("fantasypros").default("fantasypros"),
  season: z.string().trim().min(4),
  csvText: z.string().min(1),
});
export type AdpImportRequest = z.infer<typeof AdpImportRequestSchema>;

export const AdpImportSummarySchema = z.object({
  source: z.literal("fantasypros"),
  market: z.literal("Sleeper"),
  season: z.string(),
  rowsParsed: z.number(),
  matched: z.number(),
  unmatched: z.array(z.object({
    row: z.number(),
    name: z.string(),
    team: z.string().nullable(),
    position: PositionSchema.nullable(),
  })),
  ambiguous: z.array(z.object({
    row: z.number(),
    name: z.string(),
    team: z.string().nullable(),
    position: PositionSchema.nullable(),
    candidates: z.array(z.string()),
  })),
  includesRealTime: z.boolean(),
  appliedAt: z.string(),
});
export type AdpImportSummary = z.infer<typeof AdpImportSummarySchema>;

export const SeasonValueRankingImportRequestSchema = z.object({
  source: z.literal("fantasypros").default("fantasypros"),
  season: z.string().trim().min(4),
  scoring: DraftScoringFormatSchema,
  csvText: z.string().min(1),
});
export type SeasonValueRankingImportRequest = z.infer<typeof SeasonValueRankingImportRequestSchema>;

export const SeasonValueRankingTypeSchema = z.enum(["ros-ecr", "draft-ecr-fallback"]);
export type SeasonValueRankingType = z.infer<typeof SeasonValueRankingTypeSchema>;
export const SeasonValueRankingOriginSchema = z.enum(["team-import", "draft-import"]);
export type SeasonValueRankingOrigin = z.infer<typeof SeasonValueRankingOriginSchema>;

export const SeasonValueRankingImportSummarySchema = z.object({
  source: z.literal("fantasypros"),
  rankingType: SeasonValueRankingTypeSchema.default("ros-ecr"),
  rankingOrigin: SeasonValueRankingOriginSchema.default("team-import"),
  season: z.string(),
  scoring: DraftScoringFormatSchema,
  rowsParsed: z.number(),
  matched: z.number(),
  unmatched: z.array(z.object({
    row: z.number(),
    name: z.string(),
    team: z.string().nullable(),
    position: PositionSchema.nullable(),
  })),
  ambiguous: z.array(z.object({
    row: z.number(),
    name: z.string(),
    team: z.string().nullable(),
    position: PositionSchema.nullable(),
    candidates: z.array(z.string()),
  })),
  appliedAt: z.string(),
});
export type SeasonValueRankingImportSummary = z.infer<typeof SeasonValueRankingImportSummarySchema>;

export const WeeklyProjectionImportSourceSchema = z.enum(["fantasypros"]);
export type WeeklyProjectionImportSource = z.infer<typeof WeeklyProjectionImportSourceSchema>;

export const WeeklyProjectionImportRequestSchema = z.object({
  source: WeeklyProjectionImportSourceSchema.default("fantasypros"),
  season: z.string().trim().min(4),
  week: z.number().int().min(1).max(22),
  position: PositionSchema.nullable().optional(),
  csvText: z.string().min(1),
});
export type WeeklyProjectionImportRequest = z.infer<typeof WeeklyProjectionImportRequestSchema>;

export const WeeklyProjectionBatchImportRequestSchema = z.object({
  source: WeeklyProjectionImportSourceSchema.default("fantasypros"),
  season: z.string().trim().min(4),
  week: z.number().int().min(1).max(22),
  files: z.array(z.object({
    position: PositionSchema,
    csvText: z.string().min(1),
  })).min(1).max(6),
});
export type WeeklyProjectionBatchImportRequest = z.infer<typeof WeeklyProjectionBatchImportRequestSchema>;

export const WeeklyProjectionPositionResultSchema = z.object({
  position: PositionSchema,
  rowsParsed: z.number(),
  matched: z.number(),
  unmatched: z.number(),
  ambiguous: z.number(),
  appliedAt: z.string(),
});
export type WeeklyProjectionPositionResult = z.infer<typeof WeeklyProjectionPositionResultSchema>;

export const WeeklyProjectionImportSummarySchema = z.object({
  source: WeeklyProjectionImportSourceSchema,
  season: z.string(),
  week: z.number(),
  position: PositionSchema.nullable(),
  positions: z.array(PositionSchema),
  positionResults: z.array(WeeklyProjectionPositionResultSchema),
  rowsParsed: z.number(),
  matched: z.number(),
  unmatched: z.array(
    z.object({
      row: z.number(),
      name: z.string(),
      team: z.string().nullable(),
      position: PositionSchema.nullable(),
    }),
  ),
  ambiguous: z.array(
    z.object({
      row: z.number(),
      name: z.string(),
      team: z.string().nullable(),
      position: PositionSchema.nullable(),
      candidates: z.array(z.string()),
    }),
  ),
  appliedAt: z.string(),
});
export type WeeklyProjectionImportSummary = z.infer<typeof WeeklyProjectionImportSummarySchema>;

export const TeamSchema = z.object({
  id: z.string(),
  name: z.string(),
  draftSlot: z.number(),
  roster: z.array(z.string()),
});
export type Team = z.infer<typeof TeamSchema>;

export const PickSchema = z.object({
  pickNo: z.number(),
  round: z.number(),
  draftSlot: z.number(),
  teamId: z.string(),
  playerId: z.string(),
  isKeeper: z.boolean().optional(),
});
export type Pick = z.infer<typeof PickSchema>;

export const DraftPickOrderEntrySchema = z.object({
  pickNo: z.number(),
  round: z.number(),
  draftSlot: z.number(),
  teamId: z.string(),
  originalTeamId: z.string(),
  isTraded: z.boolean(),
});
export type DraftPickOrderEntry = z.infer<typeof DraftPickOrderEntrySchema>;

export const DraftPickOrderSchema = z.object({
  source: z.enum(["sleeper", "normal_snake_fallback", "unsupported"]),
  entries: z.array(DraftPickOrderEntrySchema),
});
export type DraftPickOrder = z.infer<typeof DraftPickOrderSchema>;

export const DraftSettingsSchema = z.object({
  teams: z.number(),
  rounds: z.number(),
  scoring: z.string(),
  scoringSettings: z.record(z.string(), z.number()).optional(),
  rosterSlots: z.record(z.string(), z.number()),
  formatCompatibility: FormatCompatibilitySchema.optional(),
});
export type DraftSettings = z.infer<typeof DraftSettingsSchema>;

export const DraftStateSchema = z.object({
  id: z.string(),
  leagueId: z.string().nullable().optional(),
  name: z.string(),
  status: z.enum(["pre_draft", "drafting", "complete"]),
  currentPick: z.number(),
  userTeamId: z.string(),
  settings: DraftSettingsSchema,
  teams: z.array(TeamSchema),
  players: z.array(PlayerSchema),
  picks: z.array(PickSchema),
  pickOrder: DraftPickOrderSchema.optional(),
  updatedAt: z.string(),
});
export type DraftState = z.infer<typeof DraftStateSchema>;

export function draftStateRevision({ updatedAt: _updatedAt, ...state }: DraftState): string {
  return JSON.stringify(state);
}


export const TeamRosterSlotSchema = z.object({
  slot: z.string(),
  eligiblePositions: z.array(z.string()),
  player: PlayerSchema.nullable(),
});
export type TeamRosterSlot = z.infer<typeof TeamRosterSlotSchema>;

export const SeasonPhaseSchema = z.enum(["preseason", "regular", "postseason", "unknown"]);
export type SeasonPhase = z.infer<typeof SeasonPhaseSchema>;

export const TeamManagerStateSchema = z.object({
  scheduleStatus: z.object({ available: z.boolean(), week: z.number().nullable() }).optional(),
  league: z.object({
    id: z.string(),
    name: z.string(),
    season: z.string().nullable(),
    status: z.string(),
    teams: z.number(),
    scoring: z.string(),
    rosterSlots: z.record(z.string(), z.number()),
    formatCompatibility: FormatCompatibilitySchema.optional(),
  }),
  userTeam: z.object({
    rosterId: z.string(),
    ownerId: z.string().nullable(),
    name: z.string(),
  }),
  roster: z.object({
    starters: z.array(TeamRosterSlotSchema),
    bench: z.array(PlayerSchema),
    injuredReserve: z.array(PlayerSchema),
    taxi: z.array(PlayerSchema),
    positionCounts: z.partialRecord(PositionSchema, z.number()),
  }),
  seasonPhase: SeasonPhaseSchema,
  week: z.number().nullable(),
  updatedAt: z.string(),
  dataQuality: z.object({
    playerValueSource: z.string(),
    limitations: z.array(z.string()),
  }),
});
export type TeamManagerState = z.infer<typeof TeamManagerStateSchema>;

export const TeamDataReadinessSchema = z.object({
  status: z.enum(["ready", "partial", "limited"]),
  confidence: z.enum(["low", "medium", "high"]),
  headline: z.string(),
  activeSeason: z.string().nullable(),
  activeWeek: z.number().nullable(),
  importedAt: z.string().nullable(),
  relevantPositions: z.array(PositionSchema),
  loadedPositions: z.array(PositionSchema),
  missingPositions: z.array(PositionSchema),
  importMatchRate: z.number().min(0).max(1).nullable(),
  rosterProjectionCoverage: z.number().min(0).max(1),
  projectedRosterPlayers: z.number().int().nonnegative(),
  eligibleRosterPlayers: z.number().int().nonnegative(),
  facts: z.array(z.string()),
  warnings: z.array(z.string()),
});
export type TeamDataReadiness = z.infer<typeof TeamDataReadinessSchema>;
export const TeamWeekPlayerSchema = z.object({
  playerId: z.string(),
  name: z.string(),
  team: z.string(),
  position: PositionSchema,
  slot: z.string().nullable(),
  points: z.number().nullable(),
});
export type TeamWeekPlayer = z.infer<typeof TeamWeekPlayerSchema>;

export const TeamWeekContextSchema = z.object({
  week: z.number(),
  matchupId: z.number().nullable(),
  status: z.enum(["scheduled", "in_progress", "final", "unknown"]),
  userRosterId: z.string(),
  opponentRosterId: z.string().nullable(),
  userTeamName: z.string(),
  opponentTeamName: z.string().nullable(),
  userPoints: z.number().nullable(),
  opponentPoints: z.number().nullable(),
  userStarters: z.array(TeamWeekPlayerSchema),
  opponentStarters: z.array(TeamWeekPlayerSchema),
  facts: z.array(z.string()),
  limitations: z.array(z.string()),
  updatedAt: z.string(),
});
export type TeamWeekContext = z.infer<typeof TeamWeekContextSchema>;
export const TeamActivityPlayerSchema = z.object({
  player: PlayerSchema,
  count: z.number().nullable(),
  direction: z.enum(["add", "drop"]),
});
export type TeamActivityPlayer = z.infer<typeof TeamActivityPlayerSchema>;

export const TeamTransactionItemSchema = z.object({
  id: z.string(),
  type: z.string(),
  status: z.string(),
  createdAt: z.string().nullable(),
  rosterIds: z.array(z.string()),
  addedPlayers: z.array(PlayerSchema),
  droppedPlayers: z.array(PlayerSchema),
  waiverBid: z.number().nullable(),
  description: z.string(),
});
export type TeamTransactionItem = z.infer<typeof TeamTransactionItemSchema>;

export const TeamActivitySummarySchema = z.object({
  headline: z.string(),
  week: z.number().nullable(),
  recentTransactions: z.array(TeamTransactionItemSchema),
  trendingAdds: z.array(TeamActivityPlayerSchema),
  trendingDrops: z.array(TeamActivityPlayerSchema),
  facts: z.array(z.string()),
  limitations: z.array(z.string()),
  updatedAt: z.string(),
});
export type TeamActivitySummary = z.infer<typeof TeamActivitySummarySchema>;
export const DraftOptionSchema = z.object({
  player: PlayerSchema,
  rosterFit: z.enum(["need", "depth", "luxury"]),
  evidence: z.array(z.string()),
  orderSource: z.enum(["ecr", "projection", "sleeper_adp", "real_time_adp", "sleeper_rank", "name"]),
  orderLabel: z.string(),
  requiredToCompleteLineup: z.boolean(),
});
export type DraftOption = z.infer<typeof DraftOptionSchema>;

export const DraftRecommendationSchema = z.object({
  headline: z.string(),
  recommendedPlayerId: z.string().nullable(),
  confidence: z.enum(["low", "medium", "high"]),
  candidates: z.array(DraftOptionSchema),
  summary: z.string(),
  risks: z.array(z.string()),
  assumptions: z.array(z.string()),
});
export type DraftRecommendation = z.infer<typeof DraftRecommendationSchema>;

export const DraftEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("snapshot"),
    state: DraftStateSchema,
    recommendation: DraftRecommendationSchema,
  }),
  z.object({
    type: z.literal("pick"),
    pick: PickSchema,
    state: DraftStateSchema,
    recommendation: DraftRecommendationSchema,
  }),
  z.object({
    type: z.literal("heartbeat"),
    at: z.string(),
  }),
]);
export type DraftEvent = z.infer<typeof DraftEventSchema>;
