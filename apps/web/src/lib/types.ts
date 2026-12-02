import { isLiveAiProvider } from "@sleeper-draft-assistant/shared";
import type { AdpImportSummary, AiDraftDecision, AppSettings, DraftOption, DraftRecommendation, DraftScoringFormat, DraftState, DraftStrategyInstruction, DraftStrategyInstructionScope, DraftStrategyInstructionSource, DraftStrategyProposal, FormatCompatibility, Player, Position, RankingImportSummary, SeasonValueRankingImportSummary, SeasonProjectionImportSummary, TeamActivitySummary, TeamDataReadiness, TeamManagerState, TeamWeekContext, TeamWeekPlayer, WeeklyProjectionImportSummary } from "@sleeper-draft-assistant/shared";

export type { DraftStrategyInstruction, DraftStrategyInstructionScope, DraftStrategyInstructionSource, DraftStrategyProposal };

export type DraftPayload = {
  state: DraftState;
  recommendation: DraftRecommendation;
  rankingImportSummary: RankingImportSummary | null;
  seasonProjectionImportSummary: SeasonProjectionImportSummary | null;
  adpImportSummary: AdpImportSummary | null;
};

export type DecisionSnapshot = {
  id: string;
  trigger: "state-load" | "rankings-import" | "rankings-clear" | "manual-refresh" | "ai-question" | "ai-strategy" | "candidate-evaluation" | "pick-update";
  createdAt: string;
  currentPick: number;
  picksMade: number;
  recommendedPlayerId: string | null;
  headline: string;
  confidence: DraftRecommendation["confidence"];
  aiStrategy?: AiDraftDecision;
  context: {
    topCandidates: Array<{
      playerId: string;
      name: string;
      position: string;
      team: string;
      orderLabel?: string;
      evidence?: string[];
      score?: number;
      reasons?: string[];
    }>;
    assumptions: string[];
    risks: string[];
  };
};

export type DecisionHistoryPayload = {
  snapshots: DecisionSnapshot[];
};

export type RankingImportPayload = DraftPayload & {
  summary: RankingImportSummary;
};

export type SeasonProjectionImportPayload = DraftPayload & {
  summary: SeasonProjectionImportSummary;
};

export type AdpImportPayload = DraftPayload & {
  summary: AdpImportSummary;
};

export type ConnectDraft = {
  draftId: string;
  name: string;
  status: string;
  type: string;
  season: string | null;
  teams: number | null;
  rounds: number | null;
  userDraftSlot: number | null;
};

export type ConnectLeague = {
  leagueId: string;
  name: string;
  season: string | null;
  status: string;
  totalRosters: number | null;
  scoring: string;
  rosterSlots: Record<string, number>;
  userRosterId: string | null;
  drafts: ConnectDraft[];
  recommendedDraftId: string | null;
};

export type ConnectPayload = {
  user: {
    userId: string;
    username: string | null;
    displayName: string | null;
  };
  season: string;
  leagues: ConnectLeague[];
};



export type PlayerPreferenceLevel = "pin" | "fade" | "exclude";

export type PlayerPreferences = Record<string, PlayerPreferenceLevel>;


export type RecommendationPreferenceRequest = {
  pinnedPlayerIds: string[];
  fadedPlayerIds: string[];
  excludedPlayerIds: string[];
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
export type TeamPayload = {
  state: TeamManagerState;
  dataReadiness: TeamDataReadiness;
  weekContext: TeamWeekContext | null;
  activitySummary: TeamActivitySummary;
  rosRankingSummary: SeasonValueRankingImportSummary | null;
  weeklyProjectionSummary: WeeklyProjectionImportSummary | null;
};
export type TeamAskAnswerPayload = TeamPayload & {
  answer: string;
};
export type WeeklyProjectionImportPayload = TeamPayload & {
  summary: WeeklyProjectionImportSummary;
};
export type RosRankingImportPayload = TeamPayload & {
  summary: SeasonValueRankingImportSummary;
};

export type WeeklyProjectionStatusPayload = {
  summary: WeeklyProjectionImportSummary | null;
};

export type AskAnswerPayload = {
  answer: string;
  recommendation: DraftRecommendation;
  strategyProposal: DraftStrategyProposal | null;
};

export type DraftStrategyInstructionsPayload = {
  instructions: DraftStrategyInstruction[];
};

export type DraftAskResult = {
  answer: string;
  strategyProposal: DraftStrategyProposal | null;
};

export type AiDraftStrategyPayload = {
  provider: AiProviderStatus;
  pickNumber: number;
  decision: AiDraftDecision;
  recommendedCandidate: DraftOption;
  alternativeCandidates: DraftOption[];
};

export type Tone = "ready" | "warning" | "blocked" | "neutral";

export type ReadinessItem = {
  label: string;
  value: string;
  detail: string;
  tone: Tone;
};

export type AiProviderAvailability = "disabled" | "available" | "unavailable";

export type AiProviderStatus = {
  id: AppSettings["aiProvider"];
  label: string;
  configured: boolean;
  availability?: AiProviderAvailability;
  experimental?: boolean;
  detail?: string;
};

export function aiProviderAvailability(status: AiProviderStatus | null | undefined): AiProviderAvailability {
  if (status?.availability) {
    return status.availability;
  }
  if (status?.id === "noop") {
    return "disabled";
  }
  return status?.configured ? "available" : "unavailable";
}

export function isAiProviderAvailable(status: AiProviderStatus | null | undefined): boolean {
  return aiProviderAvailability(status) === "available";
}

export function isAssistantReady(status: AiProviderStatus | null | undefined): boolean {
  return isLiveAiProvider(status?.id) && isAiProviderAvailable(status);
}

export function conversationalAiProviderStatus(status: AiProviderStatus | null | undefined): AiProviderStatus | null {
  if (!status) {
    return null;
  }
  return {
    ...status,
    configured: isAiProviderAvailable(status),
  };
}

export type { AdpImportSummary, AiDraftDecision, AppSettings, DraftOption, DraftRecommendation, DraftScoringFormat, DraftState, FormatCompatibility, Player, Position, RankingImportSummary, SeasonValueRankingImportSummary, SeasonProjectionImportSummary, TeamActivitySummary, TeamDataReadiness, TeamManagerState, TeamWeekContext, TeamWeekPlayer, WeeklyProjectionImportSummary };













export type DiagnosticsPayload = {
  ok: boolean;
  service: string;
  capabilities: Record<string, boolean>;
  now: string;
  diagnosticsVersion: number;
  settings: {
    aiProvider: AppSettings["aiProvider"];
    codexBinConfigured: boolean;
    codexModel: string;
    codexTimeoutMs: number;
    claudeBinConfigured: boolean;
    claudeModel: string;
    claudeWebSearch: boolean;
    claudeTimeoutMs: number;
    antigravityBinConfigured?: boolean;
    antigravityModel?: string;
    antigravityWebSearch?: boolean;
    antigravityTimeoutMs?: number;
  };
  storage: {
    sqliteStorage: boolean;
    settingsRecords: number;
    rankingImportRecords: number;
    seasonProjectionImportRecords: number;
    adpImportRecords: number;
    rosRankingImportRecords: number;
    weeklyProjectionImportRecords: number;
    decisionSnapshots: number;
  };
  runtime: {
    node: string;
    platform: string;
    arch: string;
    packagedDataDir: boolean;
  };
};

export type StorageInventory = {
  location: "application-data" | "development-data";
  sqliteStorage: true;
  rankingImports: number;
  seasonProjectionImports: number;
  adpImports: number;
  rosRankingImports: number;
  weeklyProjectionImports: number;
  decisionSnapshots: number;
  draftPlans: number;
  strategyInstructions: number;
};

export type LocalDataCategory = "rankings" | "season-projections" | "adp" | "ros-rankings" | "weekly-projections" | "decision-history" | "draft-plans" | "strategy-instructions";

export type DataMutationPayload = {
  deleted: number;
  inventory: StorageInventory;
};
