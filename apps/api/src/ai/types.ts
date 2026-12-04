import type { AiDraftDecision, AiDraftPlan, AiProviderId, DraftState, DraftStrategyInstruction, DraftStrategyProposal, Player, Position, TeamActivitySummary, TeamDataReadiness, TeamManagerState, TeamWeekContext } from "@sleeper-draft-assistant/shared";

export type { AiProviderId };

export type NewsLookupOutcome = "available" | "provider_error" | "timeout" | "cancelled"
  | "invalid_json" | "invalid_response" | "invalid_source" | "invalid_date" | "no_sources_returned";
export type NewsSourceRejection = "missing_date" | "malformed_date" | "future_date" | "stale_date"
  | "url_date_mismatch" | "rejected_host" | "undated_listing" | "invalid_source_shape";
export type NewsLookupDiagnostic = {
  outcome: NewsLookupOutcome;
  elapsedMs: number;
  rejectedSources: Partial<Record<NewsSourceRejection, number>>;
};

export type AiProviderStatus = {
  id: AiProviderId;
  label: string;
  configured: boolean;
  availability?: "disabled" | "available" | "unavailable";
  experimental?: boolean;
  detail?: string;
};

export type PlayerPreferenceSummary = {
  pinned: string[];
  faded: string[];
  excluded: string[];
};

export type AiConversationMessage = {
  role: "user" | "assistant";
  content: string;
};

export type TeamAiContext = {
  availablePlayerSearchEvidence?: TeamAvailablePlayerEvidence[];
  task: "team_question";
  question: string;
  conversationHistory: AiConversationMessage[];
  teamBrief: {
    leagueFormat: string;
    teamName: string;
    week: string;
    rosterSummary: string;
    lineupStatus: string;
    dataReadinessFacts: string[];
    openStarterSlots: string[];
    matchupFacts: string[];
    activityFacts: string[];
    recentTransactions: string[];
    trendingAdds: string[];
    trendingDrops: string[];
    opponent: string | null;
    starterCandidates: string[];
    benchPlayers: string[];
    dataWarnings: string[];
    responseRules: string[];
  };
  teamState: TeamManagerState;
  dataReadiness: TeamDataReadiness | null;
  weekContext: TeamWeekContext | null;
  activitySummary: TeamActivitySummary;
  availablePlayerEvidence: TeamAvailablePlayerEvidence[];
  availablePlayerGroups: {
    weeklyProjectionLeaders: string[];
    restOfSeasonRankLeaders: string[];
    draftEcrFallbackLeaders: string[];
    positionCoverage: Record<Position, string[]>;
  };
};

export type TeamAvailablePlayerEvidence = {
  schedule: Player["schedule"] | null;
  byeWeek: number | null;
  playerId: string;
  name: string;
  team: string;
  position: Position;
  weeklyProjectedPoints: number | null;
  weeklyProjectionWeek: number | null;
  restOfSeasonRank: number | null;
  restOfSeasonBestRank: number | null;
  restOfSeasonWorstRank: number | null;
  draftEcrFallbackRank: number | null;
  draftEcrFallbackPositionRank: number | null;
  riskTags: string[];
  sleeperStatus: NonNullable<Player["sleeperStatus"]> | null;
};

export type AiAnswer = {
  provider: AiProviderStatus;
  answer: string;
  strategyProposal?: DraftStrategyProposal;
};

export type DraftPlayerEvidence = {
  playerId: string;
  name: string;
  team: string;
  position: Position;
  source: string;
  importedRank: number | null;
  importedPositionRank: number | null;
  seasonProjectedPoints: number | null;
  sleeperSearchRank: number | null;
  sleeperAdp: number | null;
  realTimeAdp: number | null;
  ecrVsAdp: number | null;
  tier: number | null;
  byeWeek: number | null;
  riskTags: string[];
  preference: "pinned" | "faded" | null;
};

export type DraftPlayerEvidenceGroups = {
  pinnedTargets: string[];
  ecrLeaders: string[];
  projectionLeaders: string[];
  sleeperAdpLeaders: string[];
  realTimeAdpLeaders: string[];
  sleeperSearchRankLeaders: string[];
  positionCoverage: Record<Position, string[]>;
};

export type DraftStrategyContext = {
  task: "draft_strategy";
  objective: string;
  previousPlan: AiDraftPlan | null;
  strategyInstructions: DraftStrategyInstruction[];
  userPreferences: PlayerPreferenceSummary;
  dataQuality: {
    availablePlayers: number;
    rankedPlayers: number;
    projectedPlayers: number;
    sleeperAdpPlayers: number;
    realTimeAdpPlayers: number;
    usesSleeperPlaceholderRanks: boolean;
    formatWarnings: string[];
  };
  draft: {
    id: string;
    name: string;
    status: DraftState["status"];
    currentPick: number;
    nextUserPick: number | null;
    picksUntilNextUserPick: number | null;
    followingUserPick: number | null;
    picksBetweenUserTurns: number | null;
    pickOrderSource: NonNullable<DraftState["pickOrder"]>["source"];
    pickOrderNote: string | null;
    remainingUserSelections: number;
    updatedAt: string;
  };
  settings: DraftState["settings"];
  roster: {
    teamId: string;
    teamName: string;
    draftSlot: number;
    positionCounts: Record<Position, number>;
    openDirectStarterSlots: Record<Position, number>;
    openFlexSlots: number;
    openSuperFlexSlots: number;
    players: Array<{
      playerId: string;
      name: string;
      team: string;
      position: Position;
      byeWeek: number | null;
    }>;
  };
  board: {
    recentPicks: Array<{
      pickNo: number;
      round: number;
      team: string;
      player: string;
      position: Position | null;
    }>;
    draftedByPosition: Record<Position, number>;
    recentDraftedByPosition: Record<Position, number>;
    availableByPosition: Record<Position, number>;
    teamsSelectingBeforeNextTurn: Array<{
      team: string;
      draftSlot: number;
      positionCounts: Record<Position, number>;
    }>;
    teamRosters: Array<{
      teamId: string;
      team: string;
      draftSlot: number;
      positionCounts: Record<Position, number>;
      players: Array<{
        name: string;
        position: Position;
      }>;
    }>;
  };
  playerEvidence: DraftPlayerEvidence[];
  playerEvidenceGroups: DraftPlayerEvidenceGroups;
};

export type DraftQuestionContext = Omit<DraftStrategyContext, "task" | "objective"> & {
  task: "draft_question";
  question: string;
  conversationHistory: AiConversationMessage[];
  focusPlayers: DraftPlayerEvidence[];
};

export type AiToolDefinition = {
  type: "function";
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

export type AiTool = {
  definition: AiToolDefinition;
  execute(argumentsValue: unknown): Promise<unknown>;
};

export type AiDraftStrategy = {
  provider: AiProviderStatus;
  decision: AiDraftDecision;
};

export type AiPhase = "queued" | "thinking" | "news";
export type AiRequestOptions = {
  automatic?: boolean;
  isCurrent?: () => boolean | Promise<boolean>;
  onPhase?: (phase: AiPhase) => void;
};
export type AiTiming = { kind: "draft_strategy" | "draft_question" | "team_question"; queueMs: number; modelMs: number; toolMs: number; newsMs: number };

export interface AiProvider {
  timingDiagnostics?(): AiTiming[];
  newsDiagnostics?(): NewsLookupDiagnostic[];
  status(): AiProviderStatus;
  checkStatus?(): Promise<AiProviderStatus>;
  strategizeDraft(context: DraftStrategyContext, tools?: AiTool[], options?: AiRequestOptions): Promise<AiDraftStrategy>;
  answerDraftQuestion(context: DraftQuestionContext, tools?: AiTool[], options?: AiRequestOptions): Promise<AiAnswer>;
  answerTeamQuestion(context: TeamAiContext, options?: AiRequestOptions): Promise<AiAnswer>;
  close?(): void;
  drainCleanup?(): Promise<void>;
}



export class AiRequestSupersededError extends Error {
  constructor() { super("AI request was superseded or cancelled. Request fresh advice."); }
}
