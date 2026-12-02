<script lang="ts">
  import type { AiRequestProgress } from "./lib/api";
  import { onDestroy, onMount, tick, untrack, setContext } from "svelte";
  import { activeAiWebSearch, draftStateRevision } from "@sleeper-draft-assistant/shared";

  import TopBar from "./lib/components/TopBar.svelte";
  import SetupChecklist from "./lib/components/SetupChecklist.svelte";
  import ConnectPanel from "./lib/components/ConnectPanel.svelte";
  import SettingsDrawer from "./lib/components/SettingsDrawer.svelte";
  import DraftSwitcherDrawer from "./lib/components/DraftSwitcherDrawer.svelte";
  import DraftRoomPanel from "./lib/components/DraftRoomPanel.svelte";
  import DraftSyncStatus from "./lib/components/DraftSyncStatus.svelte";
  import PickStrip from "./lib/components/PickStrip.svelte";
  import { modalFallbackFocus } from "./lib/modal";
  import DraftTeamDrawer from "./lib/components/DraftTeamDrawer.svelte";
  import PlayerSearchDialog from "./lib/components/PlayerSearchDialog.svelte";
  import ShortlistPanel from "./lib/components/ShortlistPanel.svelte";
  import DraftRoomFacts from "./lib/components/DraftRoomFacts.svelte";
  import DraftActivityDrawer from "./lib/components/DraftActivityDrawer.svelte";
  import LiveAnnouncer from "./lib/components/LiveAnnouncer.svelte";
  import DraftStrategyDrawer from "./lib/components/DraftStrategyDrawer.svelte";
  import RosterPanel from "./lib/components/RosterPanel.svelte";
  import MyTeamPanel from "./lib/components/MyTeamPanel.svelte";
  import TeamAskPanel from "./lib/components/TeamAskPanel.svelte";
  import TeamActivityPanel from "./lib/components/TeamActivityPanel.svelte";
  import TeamDataDrawer from "./lib/components/TeamDataDrawer.svelte";
  import TeamRefreshStatus from "./lib/components/TeamRefreshStatus.svelte";
  import FormatCompatibilityNotice from "./lib/components/FormatCompatibilityNotice.svelte";
  import PickFeedPanel from "./lib/components/PickFeedPanel.svelte";
  import Icon from "./lib/components/Icon.svelte";
  import AskManagerPanel from "./lib/components/AskManagerPanel.svelte";
  import DraftPreparationChecklist from "./lib/components/DraftPreparationChecklist.svelte";
  import DraftDataStatus from "./lib/components/DraftDataStatus.svelte";

  import {
    askManagerRequest,
    askTeamManagerRequest,
    clearAdpRequest,
    clearRosRankingsRequest,
    clearSeasonProjectionsRequest,
    clearWeeklyProjectionsRequest,
    clearRankingsRequest,
    createDraftEventSource as openDraftEventStream,
    createDraftStrategyInstruction,
    deleteDraftStrategyInstruction,
    fetchAiStatus,
    fetchDraftRecommendationRequest,
    fetchDecisionHistory,
    fetchAiDraftStrategyRequest,
    fetchDraftState,
    fetchDraftStrategyInstructions,
    fetchDiagnostics,
    fetchSettings,
    fetchSleeperConnect,
    fetchTeamManagerState,
    resetDemoDraft,
    importWeeklyProjectionFilesRequest,
    importAdpRequest,
    importRankingsRequest,
    importRosRankingsRequest,
    importSeasonProjectionsRequest,
    updateSettings,
    updateDraftStrategyInstruction,
  } from "./lib/api";
  import { errorCopy } from "./lib/error-copy";
  import { draftTeamReference, formatStatus, formatTeamContext, getDraftPhase, getUserTeam, isMockDraft, picksUntilUserTurn, preferredWorkspaceMode } from "./lib/format";
  import {
    normalizeTeamProjectionOverride,
    shouldRefreshTeamManager,
    TEAM_REFRESH_INTERVAL_MS,
  } from "./lib/team-refresh";
  import { createTeamSession } from "./lib/team-session.svelte";
  import type { TeamDataSection } from "./lib/team-attention";
  import { buildCandidateDiscussionQuestion, buildPlayerDiscussionQuestion, shouldRequestAiDraftStrategy } from "./lib/ai-panel";
  import { currentPickAnnouncement } from "./lib/draft-board";
  import { callAnnouncement, callUpdateLabel, draftRoomMode, isShortlistMode, shortlistView } from "./lib/draft-room";
  import { createDraftStrategySession } from "./lib/draft-strategy-session.svelte";
  import { createDraftSession, type DraftSessionGuard } from "./lib/draft-session.svelte";
  import { buildFantasyProsWeeklyProjectionUrl } from "./lib/fantasypros";
  import { getImportFreshness } from "./lib/freshness";
  import { hasMatchedImport, nextDraftPreparationStep, shouldOpenDraftPreparation } from "./lib/draft-preparation";
  import type { WorkspaceMode } from "./lib/format";
  import { conversationalAiProviderStatus, isAiProviderAvailable, isAssistantReady } from "./lib/types";
  import type {
    ConnectDraft,
    ConnectLeague,
    AiProviderStatus,
    AppSettings,
    ConnectPayload,
    DraftPayload,
    DraftScoringFormat,
    DraftState,
    DecisionSnapshot,
    RankingImportSummary,
    SeasonValueRankingImportSummary,
    TeamActivitySummary,
    TeamDataReadiness,
    TeamManagerState,
    TeamWeekContext,
    TeamPayload,
    Position,
    WeeklyProjectionImportSummary,
    ReadinessItem,
    AiConversationMessage,
    PlayerPreferenceLevel,
    PlayerPreferenceSummary,
    PlayerPreferences,
    RecommendationPreferenceRequest,
    DraftStrategyInstruction,
    DraftStrategyProposal,
    DraftAskResult,
  } from "./lib/types";

  let status = $state("Connect Sleeper");
  let lastEvent = $state("Enter a username or paste a league URL to begin");
  let usernameInput = $state("");
  let seasonInput = $state("");
  let leagueInput = $state("");
  let draftInput = $state("");
  let userRosterIdInput = $state("");
  let connectPayload: ConnectPayload | null = $state(null);
  let selectedLeagueId = $state("");
  let selectedDraftId = $state("");
  let loadError = $state("");
  let teamManagerState: TeamManagerState | null = $state(null);
  let teamDataReadiness: TeamDataReadiness | null = $state(null);
  let teamWeekContext: TeamWeekContext | null = $state(null);
  let teamActivitySummary: TeamActivitySummary | null = $state(null);
  let weeklyProjectionSummary: WeeklyProjectionImportSummary | null = $state(null);
  let rosRankingSummary: SeasonValueRankingImportSummary | null = $state(null);
  let teamProjectionSeason = $state("");
  let teamProjectionWeek = $state(0);
  // teamProjectionWeek is the week requested; this is the week the displayed roster was loaded for.
  let teamPayloadWeek = $state(0);
  let teamPayloadSeason = $state("");
  let weeklyProjectionError = $state("");
  let failedWeeklyImports: Array<{ leagueId: string; season: string; week: number }> = $state([]);
  function settleWeeklyImport(leagueId: string, season: string, week: number, failed: boolean) {
    const others = failedWeeklyImports.filter((entry) => entry.leagueId !== leagueId || entry.season !== season || entry.week !== week);
    failedWeeklyImports = failed ? [...others, { leagueId, season, week }] : others;
  }
  let rosRankingError = $state("");
  const teamSession = createTeamSession();
  const isImportingWeeklyProjections = $derived(teamSession.activity === "import-weekly");
  const isClearingWeeklyProjections = $derived(teamSession.activity === "clear-weekly");
  const isImportingRosRankings = $derived(teamSession.activity === "import-ros");
  const isClearingRosRankings = $derived(teamSession.activity === "clear-ros");
  let teamManagerError = $state("");
  const isLoadingTeamManager = $derived(teamSession.activity === "load");
  const isRefreshingTeamManager = $derived(teamSession.activity === "refresh");
  let teamRefreshError = $state("");
  const teamLastCheckedAt = $derived(teamSession.lastCheckedAt);
  const teamLastChangedAt = $derived(teamSession.lastChangedAt);
  let loadDraftRequestId = 0;
  let teamRefreshInterval: ReturnType<typeof setInterval> | null = null;
  let playerPreferences: PlayerPreferences = $state({});
  let rankingImportError = $state("");
  let seasonProjectionImportError = $state("");
  let adpImportError = $state("");
  let isImportingRankings = $state(false);
  let isClearingRankings = $state(false);
  let isImportingSeasonProjections = $state(false);
  let isClearingSeasonProjections = $state(false);
  let isImportingAdp = $state(false);
  let isClearingAdp = $state(false);
  let rankingMutationRequestId = 0;
  let seasonProjectionMutationRequestId = 0;
  let adpMutationRequestId = 0;
  let isLoading = $state(false);
  let isConnecting = $state(false);
  let isSavingSettings = $state(false);
  let settingsOpen = $state(false);
  let settingsReturnFocus: HTMLElement | null = $state(null);
  let draftSwitcherOpen = $state(false);
  let teamDataOpen = $state(false);
  let teamDataSection: TeamDataSection | null = $state(null);
  let teamAskPanel = $state<TeamAskPanel>();
  let manageDataButton = $state<HTMLButtonElement>();
  let appSettings: AppSettings | null = $state(null);
  let aiProviderStatus: AiProviderStatus | null = $state(null);
  let settingsError = $state("");
  let isCopyingDiagnostics = $state(false);
  let diagnosticsStatus = $state("");
  let decisionSnapshots: DecisionSnapshot[] = $state([]);
  let decisionHistoryError = $state("");
  let isLoadingDecisionHistory = $state(false);
  let decisionHistoryRequestId = 0;
  let draftStrategyOpen = $state(false);
  let draftActivityOpen = $state(false);
  let draftBoardOpen = $state(false);
  let askPanel: AskManagerPanel | undefined = $state();
  let mainElement: HTMLElement | undefined = $state();
  let preparationChecklist = $state<DraftPreparationChecklist>();
  let emergencyHeading = $state<HTMLElement>();
  function focusAfterLostOpener() {
    if (preparationChecklist) preparationChecklist.focusNextAction();
    else if (workspaceMode === "draft") askPanel?.focusComposer?.();
    else manageDataButton?.focus({ preventScroll: true });
    // The composer and Manage data are not always rendered or enabled. A lasting tabindex would make clicks on page content restart the Tab order.
    if (document.activeElement !== document.body || !mainElement || mainElement.inert) return;
    const main = mainElement;
    main.tabIndex = -1;
    function clearFallbackTabindex() {
      main.removeAttribute("tabindex");
      main.removeEventListener("pointerdown", clearFallbackTabindex, true);
      main.removeEventListener("blur", clearFallbackTabindex);
    }
    main.addEventListener("pointerdown", clearFallbackTabindex, { capture: true, once: true });
    main.addEventListener("blur", clearFallbackTabindex, { once: true });
    main.focus({ preventScroll: true });
  }
  setContext(modalFallbackFocus, focusAfterLostOpener);
  let draftRoomElement: HTMLElement | undefined = $state();
  let selectedDraftTeamId: string | null = $state(null);
  let playerSearchOpen = $state(false);
  let draftQuestionRequest: { id: number; question: string } | null = $state(null);
  let draftQuestionRequestId = 0;
  let teamQuestionRequest: { id: number; question: string } | null = $state(null);
  let teamQuestionRequestId = 0;
  let strategyInstructions: DraftStrategyInstruction[] = $state([]);
  let strategyInstructionsBusy = $state(false);
  let strategyInstructionsError = $state("");
  let strategyInstructionLoadKey = "";

  function preferenceStorageKey(draftId: string): string {
    return `playerPreferences:${draftId}`;
  }

  function workspaceModeStorageKey(leagueId: string) {
    return `workspaceMode:${leagueId}`;
  }

  function readRememberedWorkspaceMode(leagueId: string | null | undefined): WorkspaceMode | null {
    try {
      return leagueId && window.localStorage.getItem(workspaceModeStorageKey(leagueId)) === "manage" ? "manage" : null;
    } catch {
      return null;
    }
  }

  function rememberManageWorkspace(leagueId: string) {
    try {
      window.localStorage.setItem(workspaceModeStorageKey(leagueId), "manage");
    } catch {
      // Local preferences are optional; ignore storage failures.
    }
  }

  function loadPlayerPreferences(draftId: string) {
    try {
      const raw = window.localStorage.getItem(preferenceStorageKey(draftId));
      playerPreferences = raw ? (JSON.parse(raw) as PlayerPreferences) : {};
    } catch {
      playerPreferences = {};
    }
  }

  function savePlayerPreferences(draftId: string, preferences: PlayerPreferences) {
    try {
      window.localStorage.setItem(preferenceStorageKey(draftId), JSON.stringify(preferences));
    } catch {
      // Local preferences are optional; ignore storage failures.
    }
  }

  const draftSession = createDraftSession({
    fetchDraftState,
    fetchRecommendation: fetchDraftRecommendationRequest,
    createEventSource: openDraftEventStream,
    getPlayerPreferences: () => playerPreferences,
    isMockDraft,
    now: () => Date.now(),
    storage: window.localStorage,
    onPayloadCommitted: () => {
      if (draftSession.activeDraftId) {
        void loadDecisionHistory();
      }
    },
    onRecommendationCommitted: () => {
      if (draftSession.activeDraftId) {
        void loadDecisionHistory();
      }
    },
    onPreferenceRefreshFailed: (message) => {
      lastEvent = message;
    },
    onStreamUpdate: (update) => {
      status = update.status;
      lastEvent = update.lastEvent;
    },
  });

  const draftState = $derived(draftSession.draftState);
  const recommendation = $derived(draftSession.recommendation);
  const rankingImportSummary = $derived(draftSession.rankingImportSummary);
  const seasonProjectionImportSummary = $derived(draftSession.seasonProjectionImportSummary);
  const adpImportSummary = $derived(draftSession.adpImportSummary);
  const activeDraftId = $derived(draftSession.activeDraftId);
  const activeDraftTeamRef = $derived(draftSession.activeDraftTeamRef);
  const activeDraftIdentity = $derived(activeDraftId ? `${activeDraftId}:${activeDraftTeamRef ?? ""}` : "");
  const activeUserRosterId = $derived(draftSession.activeUserRosterId);
  const draftLastSuccessfulAt = $derived(draftSession.draftLastSuccessfulAt);
  const draftConsecutiveFailures = $derived(draftSession.draftConsecutiveFailures);
  const draftNextRetryMs = $derived(draftSession.draftNextRetryMs);
  const draftReconnecting = $derived(draftSession.draftReconnecting);

  function isCurrentLoadDraftRequest(requestId: number): boolean {
    return requestId === loadDraftRequestId;
  }

  function resetDraftImportState() {
    rankingImportError = "";
    seasonProjectionImportError = "";
    adpImportError = "";
    isImportingRankings = false;
    isClearingRankings = false;
    isImportingSeasonProjections = false;
    isClearingSeasonProjections = false;
    isImportingAdp = false;
    isClearingAdp = false;
  }

  function currentDraftGuard(): DraftSessionGuard | null {
    return draftSession.captureGuard();
  }

  function beginRankingMutation(): number {
    isImportingRankings = false;
    isClearingRankings = false;
    return ++rankingMutationRequestId;
  }

  function isCurrentRankingMutation(requestId: number): boolean {
    return requestId === rankingMutationRequestId;
  }

  function beginSeasonProjectionMutation(): number {
    isImportingSeasonProjections = false;
    isClearingSeasonProjections = false;
    return ++seasonProjectionMutationRequestId;
  }

  function isCurrentSeasonProjectionMutation(requestId: number): boolean {
    return requestId === seasonProjectionMutationRequestId;
  }

  function beginAdpMutation(): number {
    isImportingAdp = false;
    isClearingAdp = false;
    return ++adpMutationRequestId;
  }

  function isCurrentAdpMutation(requestId: number): boolean {
    return requestId === adpMutationRequestId;
  }

  function setPlayerPreference(playerId: string, preference: PlayerPreferenceLevel | null) {
    if (!activeDraftId) {
      return;
    }

    const nextPreferences = { ...playerPreferences };
    if (preference) {
      nextPreferences[playerId] = preference;
    } else {
      delete nextPreferences[playerId];
    }
    playerPreferences = nextPreferences;
    savePlayerPreferences(activeDraftId, nextPreferences);
    void refreshRecommendationWithPreferences(nextPreferences);
  }

  function clearPlayerPreferences() {
    if (!activeDraftId) {
      return;
    }
    playerPreferences = {};
    void refreshRecommendationWithPreferences({});
    try {
      window.localStorage.removeItem(preferenceStorageKey(activeDraftId));
    } catch {
      // Local preferences are optional; ignore storage failures.
    }
  }

  function playerPreferenceSummary(): PlayerPreferenceSummary {
    const playersById = new Map((draftState?.players ?? []).map((player) => [player.id, player.name]));
    const summary: PlayerPreferenceSummary = { pinned: [], faded: [], excluded: [] };
    for (const [playerId, preference] of Object.entries(playerPreferences)) {
      const playerName = playersById.get(playerId) ?? playerId;
      if (preference === "pin") {
        summary.pinned.push(playerName);
      } else if (preference === "fade") {
        summary.faded.push(playerName);
      } else if (preference === "exclude") {
        summary.excluded.push(playerName);
      }
    }
    return summary;
  }

  function recommendationPreferenceRequest(preferences: PlayerPreferences = playerPreferences): RecommendationPreferenceRequest {
    const request: RecommendationPreferenceRequest = {
      pinnedPlayerIds: [],
      fadedPlayerIds: [],
      excludedPlayerIds: [],
    };

    for (const [playerId, preference] of Object.entries(preferences)) {
      if (preference === "pin") {
        request.pinnedPlayerIds.push(playerId);
      } else if (preference === "fade") {
        request.fadedPlayerIds.push(playerId);
      } else if (preference === "exclude") {
        request.excludedPlayerIds.push(playerId);
      }
    }

    return request;
  }

  function hasPlayerPreferences(preferences: PlayerPreferences = playerPreferences): boolean {
    return Object.keys(preferences).length > 0;
  }

  async function refreshRecommendationWithPreferences(preferences: PlayerPreferences = playerPreferences) {
    await draftSession.applyCurrentPreferences(preferences);
  }

  function hasStoredDraft(): boolean {
    try {
      const lastDraftId = window.localStorage.getItem("lastDraftId");
      return Boolean(lastDraftId && !isMockDraft(lastDraftId));
    } catch {
      return false;
    }
  }

  let connectExpanded = $state(!hasStoredDraft());
  let switchingDraft = $state(false);
  let draftPreparationOpen = $state(false);
  let emergencyBoardMode = $state(false);
  let workspaceMode: WorkspaceMode = $state("draft");
  let reviewingDraftResults = $state(false);
  let phaseSyncKey = $state("");

  function handleTeamRefreshFocus() {
    void refreshTeamManagerIfEligible();
  }

  function handleTeamRefreshVisibility() {
    if (document.visibilityState === "visible") {
      void refreshTeamManagerIfEligible();
    }
  }

  onMount(async () => {
    window.addEventListener("focus", handleTeamRefreshFocus);
    document.addEventListener("visibilitychange", handleTeamRefreshVisibility);
    teamRefreshInterval = setInterval(() => {
      void refreshTeamManagerIfEligible();
    }, TEAM_REFRESH_INTERVAL_MS);

    await loadSettings();
    usernameInput = window.localStorage.getItem("sleeperUsername") ?? "";
    seasonInput = window.localStorage.getItem("sleeperSeason") ?? "";
    leagueInput = window.localStorage.getItem("sleeperLeagueInput") ?? "";
    const lastDraftId = window.localStorage.getItem("lastDraftId") ?? "";
    const lastDraftTeamRef = window.localStorage.getItem("lastDraftTeamRef");
    const lastUserRosterId = window.localStorage.getItem("lastUserRosterId");
    const lastLeagueId = window.localStorage.getItem("lastLeagueId") ?? "";
    if (lastDraftId && !isMockDraft(lastDraftId)) {
      await loadDraft(lastDraftId, lastDraftTeamRef ?? lastUserRosterId, lastLeagueId, lastUserRosterId);
    } else if (lastDraftId && isMockDraft(lastDraftId)) {
      window.localStorage.removeItem("lastDraftId");
      window.localStorage.removeItem("lastDraftTeamRef");
      window.localStorage.removeItem("lastUserRosterId");
      window.localStorage.removeItem("lastLeagueId");
    }
  });

  onDestroy(() => {
    draftSession.destroy();
    teamSession.reset();
    window.removeEventListener("focus", handleTeamRefreshFocus);
    document.removeEventListener("visibilitychange", handleTeamRefreshVisibility);
    if (teamRefreshInterval) {
      clearInterval(teamRefreshInterval);
    }
  });

  async function loadSettings() {
    settingsError = "";
    try {
      const [settings, status] = await Promise.all([fetchSettings(), fetchAiStatus()]);
      appSettings = settings;
      aiProviderStatus = status;
    } catch (error) {
      settingsError = error instanceof Error ? error.message : "Could not load settings.";
    }
  }

  function aiContextKey(settings: AppSettings | null): string | undefined {
    return settings ? `${settings.aiProvider}:${activeAiWebSearch(settings)}` : undefined;
  }

  async function saveSettings(settings: AppSettings): Promise<boolean> {
    const saveControl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    isSavingSettings = true;
    settingsError = "";
    try {
      const priorContext = aiContextKey(appSettings);
      appSettings = await updateSettings(settings);
      if (priorContext !== aiContextKey(appSettings)) {
        strategySession.reset();
        draftQuestionRequest = null;
        teamQuestionRequest = null;
      }
      const nextProviderStatus = await fetchAiStatus();
      aiProviderStatus = nextProviderStatus;
      if (draftState && draftState.status !== "complete" && !isAssistantReady(nextProviderStatus)) {
        workspaceMode = "draft";
        emergencyBoardMode = false;
        draftPreparationOpen = true;
      }
      return true;
    } catch (error) {
      settingsError = error instanceof Error ? error.message : "Could not save settings.";
      return false;
    } finally {
      isSavingSettings = false;
      await tick();
      if (settingsOpen && document.activeElement === document.body && saveControl?.isConnected) {
        saveControl.focus({ preventScroll: true });
      }
    }
  }

  async function retryAiProvider() {
    try {
      aiProviderStatus = await fetchAiStatus();
    } catch (error) {
      settingsError = error instanceof Error ? error.message : errorCopy.providerStatus;
    }
  }

  async function copyTextToClipboard(text: string) {
    try {
      if (navigator.clipboard?.writeText) {
        await Promise.race([
          navigator.clipboard.writeText(text),
          new Promise((_, reject) => setTimeout(() => reject(new Error("Clipboard write timed out.")), 1500)),
        ]);
        return;
      }
    } catch {
      // Fall through to the textarea copy path below.
    }

    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "true");
    textarea.style.position = "fixed";
    textarea.style.left = "-9999px";
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand("copy");
    textarea.remove();
    if (!copied) {
      throw new Error("Clipboard copy is not available in this browser.");
    }
  }

  async function copyDiagnostics() {
    isCopyingDiagnostics = true;
    diagnosticsStatus = "";
    try {
      const diagnostics = await fetchDiagnostics();
      await copyTextToClipboard(JSON.stringify(diagnostics, null, 2));
      diagnosticsStatus = "Diagnostics copied. It excludes local auth tokens.";
    } catch (error) {
      diagnosticsStatus = error instanceof Error ? error.message : "Could not copy diagnostics.";
    } finally {
      isCopyingDiagnostics = false;
    }
  }

  async function resetRendererData(settings: AppSettings) {
    try {
      const keys = Array.from({ length: window.localStorage.length }, (_, index) => window.localStorage.key(index))
        .filter((key): key is string => Boolean(key))
        .filter((key) =>
          key.startsWith("playerPreferences:") ||
          key.startsWith("workspaceMode:") ||
          ["lastDraftId", "lastDraftTeamRef", "lastUserRosterId", "lastLeagueId", "sleeperUsername", "sleeperSeason", "sleeperLeagueInput"].includes(key),
        );
      for (const key of keys) {
        window.localStorage.removeItem(key);
      }
    } catch {
      // Continue resetting in-memory state if renderer storage is unavailable.
    }

    draftQuestionRequest = null;
    draftQuestionRequestId += 1;
    teamQuestionRequest = null;
    teamQuestionRequestId += 1;
    decisionHistoryRequestId += 1;
    strategyInstructionLoadKey = "";
    try {
      clearActiveDraft();
    } catch {
      // State is cleared before the best-effort persisted-key cleanup.
    }
    try {
      resetSleeperLookup();
    } catch {
      // State is cleared before the best-effort persisted-key cleanup.
    }

    draftInput = "";
    userRosterIdInput = "";
    playerPreferences = {};
    switchingDraft = false;
    draftSwitcherOpen = false;
    draftStrategyOpen = false;
    draftActivityOpen = false;
    draftBoardOpen = false;
    selectedDraftTeamId = null;
    playerSearchOpen = false;
    decisionSnapshots = [];
    decisionHistoryError = "";
    isLoadingDecisionHistory = false;
    strategySession.reset();
    strategyInstructions = [];
    strategyInstructionsBusy = false;
    strategyInstructionsError = "";
    appSettings = settings;
    aiProviderStatus = null;
    settingsError = "";
    diagnosticsStatus = "";
    isCopyingDiagnostics = false;
    isSavingSettings = false;
    isConnecting = false;
    settingsOpen = false;
    settingsReturnFocus = null;
    status = "Connect Sleeper";
    lastEvent = "Enter a username or paste a league URL to begin";

    try {
      aiProviderStatus = await fetchAiStatus();
    } catch (error) {
      settingsError = error instanceof Error ? error.message : errorCopy.providerStatus;
    }

    await tick();
    document.getElementById("connect-username")?.focus();
  }

  async function findSleeperLeagues() {
    const username = usernameInput.trim();
    if (!username) {
      loadError = "Enter a Sleeper username or user ID.";
      return;
    }

    if (isDemoDraftActive) {
      draftSession.disconnect();
      clearActiveDraft();
    }
    isConnecting = true;
    loadError = "";
    status = "Finding Sleeper leagues";
    lastEvent = "Looking up account";

    try {
      const payload = await fetchSleeperConnect({
        username,
        season: seasonInput.trim() || undefined,
        leagueId: leagueInput.trim() || undefined,
      });
      connectPayload = payload;
      window.localStorage.setItem("sleeperUsername", username);
      window.localStorage.setItem("sleeperSeason", seasonInput.trim());
      window.localStorage.setItem("sleeperLeagueInput", leagueInput.trim());

      const firstLeague = payload.leagues[0] ?? null;
      selectedLeagueId = firstLeague?.leagueId ?? "";
      selectedDraftId = firstLeague?.recommendedDraftId ?? firstLeague?.drafts[0]?.draftId ?? "";
      if (payload.leagues.length === 0) {
        status = "No Sleeper leagues found";
      } else if (payload.leagues.length > 1) {
        status = "Choose a Sleeper league";
      } else if (selectedDraftId) {
        status = "Ready to open";
      } else {
        status = "No Sleeper drafts found";
      }
      lastEvent = firstLeague && payload.leagues.length === 1
        ? `${firstLeague.name} selected for ${payload.user.displayName ?? payload.user.username ?? payload.user.userId}`
        : `Loaded ${payload.season} leagues for ${payload.user.displayName ?? payload.user.username ?? payload.user.userId}`;
    } catch (error) {
      connectPayload = null;
      selectedLeagueId = "";
      selectedDraftId = "";
      loadError = error instanceof Error ? error.message : errorCopy.sleeperLookup;
      status = "Sleeper lookup unavailable";
    } finally {
      isConnecting = false;
    }
  }

  function resetSleeperLookup() {
    usernameInput = "";
    seasonInput = "";
    leagueInput = "";
    connectPayload = null;
    selectedLeagueId = "";
    selectedDraftId = "";
    loadError = "";
    window.localStorage.removeItem("sleeperUsername");
    window.localStorage.removeItem("sleeperSeason");
    window.localStorage.removeItem("sleeperLeagueInput");
  }

  function selectLeague(league: ConnectLeague) {
    selectedLeagueId = league.leagueId;
    selectedDraftId = league.recommendedDraftId ?? league.drafts[0]?.draftId ?? "";
    loadError = "";
    status = selectedDraftId ? "Ready to open" : "No Sleeper drafts found";
    lastEvent = `${league.name} selected`;
  }

  async function loadStrategyInstructions() {
    if (!activeDraftId || !draftState) {
      strategyInstructions = [];
      strategyInstructionLoadKey = "";
      return;
    }
    const key = `${activeDraftId}:${activeDraftTeamRef ?? ""}:${draftState.currentPick}`;
    if (key === strategyInstructionLoadKey) return;
    strategyInstructionLoadKey = key;
    strategyInstructionsError = "";
    try {
      const payload = await fetchDraftStrategyInstructions(activeDraftId, activeDraftTeamRef);
      if (key === strategyInstructionLoadKey) strategyInstructions = payload.instructions;
    } catch (error) {
      if (key === strategyInstructionLoadKey) {
        strategyInstructionsError = error instanceof Error ? error.message : "Could not load draft strategy guidance.";
      }
    }
  }

  async function addStrategyInstruction(proposal: DraftStrategyProposal, source: "manual" | "ai-chat" = "manual") {
    if (!activeDraftId) return;
    strategyInstructionsBusy = true;
    strategyInstructionsError = "";
    try {
      const payload = await createDraftStrategyInstruction(activeDraftId, activeDraftTeamRef, proposal, source);
      strategyInstructions = payload.instructions;
    } catch (error) {
      strategyInstructionsError = error instanceof Error ? error.message : "Could not add draft strategy guidance.";
      throw error;
    } finally {
      strategyInstructionsBusy = false;
    }
  }

  async function editStrategyInstruction(instructionId: string, proposal: DraftStrategyProposal) {
    if (!activeDraftId) return;
    strategyInstructionsBusy = true;
    strategyInstructionsError = "";
    try {
      const payload = await updateDraftStrategyInstruction(activeDraftId, activeDraftTeamRef, instructionId, proposal);
      strategyInstructions = payload.instructions;
    } catch (error) {
      strategyInstructionsError = error instanceof Error ? error.message : "Could not update draft strategy guidance.";
      throw error;
    } finally {
      strategyInstructionsBusy = false;
    }
  }

  async function removeStrategyInstruction(instructionId: string) {
    if (!activeDraftId) return;
    strategyInstructionsBusy = true;
    strategyInstructionsError = "";
    try {
      const payload = await deleteDraftStrategyInstruction(activeDraftId, activeDraftTeamRef, instructionId);
      strategyInstructions = payload.instructions;
    } catch (error) {
      strategyInstructionsError = error instanceof Error ? error.message : "Could not remove draft strategy guidance.";
      throw error;
    } finally {
      strategyInstructionsBusy = false;
    }
  }

  function selectDraft(draft: ConnectDraft) {
    selectedDraftId = draft.draftId;
    loadError = "";
    status = "Ready to open";
    lastEvent = `${draft.name} selected`;
  }

  async function openSelectedDraft(): Promise<boolean> {
    if (!selectedLeague || !selectedDraft) {
      loadError = "Choose a league and draft first.";
      return false;
    }

    const draftTeamRef = draftTeamReference(selectedDraft, selectedLeague.userRosterId);
    return loadDraft(selectedDraft.draftId, draftTeamRef, selectedLeague.leagueId, selectedLeague.userRosterId);
  }

  async function switchToKnownDraft(draftId: string): Promise<boolean> {
    const match = connectPayload?.leagues.flatMap((league) =>
      league.drafts.map((draft) => ({ league, draft })),
    ).find(({ draft }) => draft.draftId === draftId);
    if (!match) return false;
    const draftTeamRef = draftTeamReference(match.draft, match.league.userRosterId);
    return loadDraft(draftId, draftTeamRef, match.league.leagueId, match.league.userRosterId);
  }

  async function connectSleeperDraft(): Promise<boolean> {
    const draftId = draftInput.trim();
    if (!draftId) {
      loadError = "Enter a Sleeper draft ID to load a real draft.";
      return false;
    }

    const explicitRosterId = userRosterIdInput.trim() || null;
    return loadDraft(
      draftId,
      explicitRosterId,
      "",
      explicitRosterId,
      connectPayload?.user.userId ?? (usernameInput.trim() || null),
    );
  }

  async function loadMockDraft() {
    const requestId = ++loadDraftRequestId;
    isLoading = true;
    loadError = "";
    try {
      await resetDemoDraft();
      if (!isCurrentLoadDraftRequest(requestId)) return;
      draftInput = "";
      userRosterIdInput = "";
      await loadDraft("mock-draft", null, "");
    } catch (error) {
      if (!isCurrentLoadDraftRequest(requestId)) return;
      loadError = error instanceof Error ? error.message : "Could not start a fresh demo. Try again.";
    } finally {
      if (isCurrentLoadDraftRequest(requestId)) isLoading = false;
    }
  }

  function clearActiveDraft() {
    loadDraftRequestId += 1;
    rankingMutationRequestId += 1;
    seasonProjectionMutationRequestId += 1;
    adpMutationRequestId += 1;
    draftSession.clear();
    resetDraftImportState();
    resetTeamRefreshTracking();
    teamDataOpen = false;
    teamManagerState = null;
    teamDataReadiness = null;
    teamWeekContext = null;
    teamActivitySummary = null;
    weeklyProjectionSummary = null;
    rosRankingSummary = null;
    teamProjectionSeason = "";
    teamProjectionWeek = 0;
    weeklyProjectionError = "";
    rosRankingError = "";
    seasonProjectionImportError = "";
    adpImportError = "";
    teamManagerError = "";
    loadError = "";
    isLoading = false;
    connectExpanded = true;
    draftPreparationOpen = false;
    emergencyBoardMode = false;
    workspaceMode = "draft";
    reviewingDraftResults = false;
    phaseSyncKey = "";
    window.localStorage.removeItem("lastDraftId");
    window.localStorage.removeItem("lastDraftTeamRef");
    window.localStorage.removeItem("lastUserRosterId");
    window.localStorage.removeItem("lastLeagueId");
  }

  async function loadDraft(
    draftId: string,
    draftTeamRef: string | null,
    leagueId = "",
    userRosterId: string | null = draftTeamRef,
    userIdentifier: string | null = null,
  ): Promise<boolean> {
    const requestId = ++loadDraftRequestId;
    teamSession.reset();
    isLoading = true;
    loadError = "";
    resetDraftImportState();
    status = isMockDraft(draftId) ? "Loading demo draft" : "Loading Sleeper draft";
    lastEvent = "Waiting for event stream";

    try {
      loadPlayerPreferences(draftId);
      const activation = await draftSession.activate({
        draftId,
        draftTeamRef,
        leagueId,
        userRosterId,
        userIdentifier,
      });
      if (!activation || !isCurrentLoadDraftRequest(requestId)) {
        return false;
      }

      const { payload, resolvedLeagueId } = activation;
      if (teamManagerState?.league.id !== resolvedLeagueId) {
        teamSession.reset();
        teamProjectionSeason = "";
        teamProjectionWeek = 0;
        weeklyProjectionSummary = null;
        rosRankingSummary = null;
        weeklyProjectionError = "";
        rosRankingError = "";
      }
      void loadTeamManager(resolvedLeagueId, activeUserRosterId);
      if (hasPlayerPreferences()) {
        void refreshRecommendationWithPreferences();
      }
      // The workspace should open at its top, not at however far down the taller home page was scrolled.
      if (connectExpanded) window.scrollTo({ top: 0 });
      connectExpanded = false;
      switchingDraft = false;
      draftPreparationOpen = shouldOpenDraftPreparation(
        draftId,
        payload.state.status,
        {
          rankingsAppliedAt: hasMatchedImport(payload.rankingImportSummary) ? (payload.rankingImportSummary?.appliedAt ?? null) : null,
          hasProjections: hasMatchedImport(payload.seasonProjectionImportSummary),
          hasAdp: hasMatchedImport(payload.adpImportSummary),
          aiReady: isAssistantReady(aiProviderStatus),
        },
      );
      emergencyBoardMode = false;
      status = isMockDraft(draftId) ? "Demo draft loaded" : "Sleeper draft loaded";
      return true;
    } catch (error) {
      if (!isCurrentLoadDraftRequest(requestId)) {
        return false;
      }
      loadError = error instanceof Error ? error.message : errorCopy.draftLoad;
      status = "Draft unavailable";
      draftSession.clear();
      decisionSnapshots = [];
      decisionHistoryError = "";
      teamRefreshError = "";
      teamManagerState = null;
      teamDataReadiness = null;
      teamWeekContext = null;
      teamActivitySummary = null;
      weeklyProjectionSummary = null;
      rosRankingSummary = null;
      teamProjectionSeason = "";
      teamProjectionWeek = 0;
      weeklyProjectionError = "";
      rosRankingError = "";
      seasonProjectionImportError = "";
      adpImportError = "";
      teamManagerError = "";
      connectExpanded = true;
      draftPreparationOpen = false;
      emergencyBoardMode = false;
      workspaceMode = "draft";
      reviewingDraftResults = false;
      phaseSyncKey = "";
      window.localStorage.removeItem("lastDraftId");
      window.localStorage.removeItem("lastDraftTeamRef");
      window.localStorage.removeItem("lastUserRosterId");
      window.localStorage.removeItem("lastLeagueId");
      return false;
    } finally {
      if (isCurrentLoadDraftRequest(requestId)) {
        isLoading = false;
      }
    }
  }

  async function loadTeamManager(
    leagueId: string,
    userRosterId: string | null,
    projectionSeason: string | null = teamProjectionSeason || null,
    projectionWeek: number | null = teamProjectionWeek || null,
    background = false,
  ) {
    if (!leagueId || isMockDraft(activeDraftId)) {
      resetTeamRefreshTracking();
      teamManagerState = null;
      teamDataReadiness = null;
      teamWeekContext = null;
      teamActivitySummary = null;
      weeklyProjectionSummary = null;
      rosRankingSummary = null;
      weeklyProjectionError = "";
      rosRankingError = "";
      teamManagerError = "";
      return;
    }

    const hadTeam = Boolean(teamManagerState);
    const isBackgroundRefresh = background && hadTeam;
    // A failed switch must not leave the previous team on screen as if it were the requested one.
    const keepsTeamOnFailure = teamManagerState?.league.id === leagueId
      && (userRosterId === null || draftState?.userTeamId === `roster-${teamManagerState.userTeam.rosterId}`);
    if (!isBackgroundRefresh) {
      teamManagerError = "";
    }

    await teamSession.run(isBackgroundRefresh ? "refresh" : "load", () => fetchTeamManagerState(
        leagueId,
        userRosterId,
        activeDraftId,
        projectionSeason,
        projectionWeek,
      ), {
        accept: (payload) => {
          applyTeamPayload(payload, projectionSeason, projectionWeek);
          teamManagerError = "";
        },
        reject: (error) => {
          const message = error instanceof Error ? error.message : "Could not load team roster.";
          if (keepsTeamOnFailure || isBackgroundRefresh) {
            teamRefreshError = message;
            if (!isBackgroundRefresh) {
              weeklyProjectionError = projectionWeek
                ? `Week ${projectionWeek} didn't update: ${message}`
                : message;
              teamProjectionSeason = teamPayloadSeason;
              teamProjectionWeek = teamPayloadWeek;
            }
          } else {
            teamManagerState = null;
            teamDataReadiness = null;
            teamWeekContext = null;
            teamActivitySummary = null;
            weeklyProjectionSummary = null;
            rosRankingSummary = null;
            teamManagerError = message;
            teamRefreshError = "";
            void tick().then(() => document.getElementById("retry-team-load")?.focus());
          }
        },
      });
  }

  async function refreshTeamManagerIfEligible(force = false) {
    const state = teamManagerState;
    if (!state || !shouldRefreshTeamManager({
      workspaceMode,
      manageAvailable,
      visibilityState: document.visibilityState,
      isRefreshing: teamSession.activity !== null,
      lastCheckedAt: teamLastCheckedAt,
      now: Date.now(),
      force,
    })) {
      return;
    }

    await loadTeamManager(
      state.league.id,
      activeUserRosterId,
      teamProjectionSeason || null,
      teamProjectionWeek || null,
      true,
    );
  }

  function resetTeamRefreshTracking() {
    teamSession.reset();
    teamRefreshError = "";
  }

  function applyTeamPayload(
    payload: TeamPayload,
    season: string | null = teamProjectionSeason || null,
    week: number | null = teamProjectionWeek || null,
  ) {
    const projectionOverride = normalizeTeamProjectionOverride({
      season: season ?? "",
      week: week ?? 0,
      activeSeason: payload.state.league.season,
      activeWeek: payload.state.week,
    });
    teamManagerState = payload.state;
    teamDataReadiness = payload.dataReadiness;
    teamWeekContext = payload.weekContext;
    teamActivitySummary = payload.activitySummary;
    rosRankingSummary = payload.rosRankingSummary;
    weeklyProjectionSummary = payload.weeklyProjectionSummary;
    teamProjectionSeason = projectionOverride.season;
    teamProjectionWeek = projectionOverride.week;
    teamPayloadWeek = projectionOverride.week;
    teamPayloadSeason = projectionOverride.season;
    teamRefreshError = "";
  }

  function applyDraftPayload(payload: DraftPayload, refreshPreferences = false) {
    draftSession.applyCommittedPayload(payload, { refreshPreferences });
  }

  async function loadDecisionHistory() {
    if (!activeDraftId) {
      decisionSnapshots = [];
      return;
    }

    const requestId = ++decisionHistoryRequestId;
    isLoadingDecisionHistory = decisionSnapshots.length === 0;
    decisionHistoryError = "";
    try {
      const payload = await fetchDecisionHistory(activeDraftId, activeDraftTeamRef);
      if (requestId === decisionHistoryRequestId) {
        decisionSnapshots = payload.snapshots;
      }
    } catch (error) {
      if (requestId === decisionHistoryRequestId) {
        decisionHistoryError = error instanceof Error ? error.message : "Could not load recommendation history.";
      }
    } finally {
      if (requestId === decisionHistoryRequestId) {
        isLoadingDecisionHistory = false;
      }
    }
  }

  function reconnectDraftEvents() {
    draftSession.reconnect();
  }

  async function importRankings(csvText: string) {
    if (!csvText) {
      rankingImportError = "Upload or paste a FantasyPros CSV first.";
      return;
    }

    const guard = currentDraftGuard();
    if (!guard) {
      rankingImportError = "Open a draft before importing rankings.";
      return;
    }

    const requestDraftId = activeDraftId;
    const requestDraftTeamRef = activeDraftTeamRef;
    const requestTeamLeagueId = teamManagerState?.league.id ?? null;
    const requestUserRosterId = activeUserRosterId;
    const requestScoring = normalizeDraftScoring(draftState?.settings.scoring);
    const requestId = beginRankingMutation();
    isImportingRankings = true;
    rankingImportError = "";

    try {
      const payload = await importRankingsRequest(
        requestDraftId,
        requestDraftTeamRef,
        csvText,
        requestScoring,
      );
      if (!draftSession.isGuardCurrent(guard) || !isCurrentRankingMutation(requestId)) {
        return;
      }
      applyDraftPayload(payload, true);
      if (requestTeamLeagueId) {
        void loadTeamManager(requestTeamLeagueId, requestUserRosterId, teamProjectionSeason || null, teamProjectionWeek || null, true);
      }
      status = "FantasyPros rankings imported";
      lastEvent = `${payload.summary.matched} matched from ${payload.summary.rowsParsed} rows`;
    } catch (error) {
      if (!draftSession.isGuardCurrent(guard) || !isCurrentRankingMutation(requestId)) {
        return;
      }
      rankingImportError = error instanceof Error ? error.message : errorCopy.rankingImport;
    } finally {
      if (draftSession.isGuardCurrent(guard) && isCurrentRankingMutation(requestId)) {
        isImportingRankings = false;
      }
    }
  }

  async function clearRankings() {
    if (!activeDraftId) {
      rankingImportError = "Open a draft before clearing rankings.";
      return;
    }

    const guard = currentDraftGuard();
    if (!guard) {
      rankingImportError = "Open a draft before clearing rankings.";
      return;
    }

    const requestDraftId = activeDraftId;
    const requestDraftTeamRef = activeDraftTeamRef;
    const requestTeamLeagueId = teamManagerState?.league.id ?? null;
    const requestUserRosterId = activeUserRosterId;
    const requestId = beginRankingMutation();
    isClearingRankings = true;
    rankingImportError = "";

    try {
      const payload = await clearRankingsRequest(requestDraftId, requestDraftTeamRef);
      if (!draftSession.isGuardCurrent(guard) || !isCurrentRankingMutation(requestId)) {
        return;
      }
      applyDraftPayload(payload, true);
      emergencyBoardMode = false;
      if (rosRankingSummary?.rankingOrigin === "draft-import") clearTeamValueEvidence();
      if (requestTeamLeagueId) {
        void loadTeamManager(requestTeamLeagueId, requestUserRosterId, teamProjectionSeason || null, teamProjectionWeek || null, true);
      }
      status = "FantasyPros rankings cleared";
      lastEvent = seasonProjectionImportSummary
        ? "Expert ranks cleared; season projections remain active"
        : "Recommendations returned to Sleeper placeholder values";
    } catch (error) {
      if (!draftSession.isGuardCurrent(guard) || !isCurrentRankingMutation(requestId)) {
        return;
      }
      rankingImportError = error instanceof Error ? error.message : "Could not clear imported rankings.";
    } finally {
      if (draftSession.isGuardCurrent(guard) && isCurrentRankingMutation(requestId)) {
        isClearingRankings = false;
      }
    }
  }

  async function importSeasonProjections(input: {
    season: string;
    files: Array<{ position: Position; csvText: string }>;
  }) {
    if (!activeDraftId || !input.season || input.files.length === 0) {
      seasonProjectionImportError = "Select a draft, season, and at least one projection CSV.";
      return;
    }
    const guard = currentDraftGuard();
    if (!guard) {
      seasonProjectionImportError = "Open a draft before importing projections.";
      return;
    }
    const requestDraftId = activeDraftId;
    const requestDraftTeamRef = activeDraftTeamRef;
    const requestTeamLeagueId = teamManagerState?.league.id ?? null;
    const requestUserRosterId = activeUserRosterId;
    const requestId = beginSeasonProjectionMutation();
    isImportingSeasonProjections = true;
    seasonProjectionImportError = "";
    try {
      const payload = await importSeasonProjectionsRequest({
        draftId: requestDraftId,
        userRosterId: requestDraftTeamRef,
        season: input.season,
        files: input.files,
      });
      if (!draftSession.isGuardCurrent(guard) || !isCurrentSeasonProjectionMutation(requestId)) {
        return;
      }
      applyDraftPayload(payload, true);
      if (requestTeamLeagueId) {
        void loadTeamManager(requestTeamLeagueId, requestUserRosterId, teamProjectionSeason || null, teamProjectionWeek || null, true);
      }
      status = "FantasyPros season projections imported";
      lastEvent = `${payload.summary.matched} projection rows matched`;
    } catch (error) {
      if (!draftSession.isGuardCurrent(guard) || !isCurrentSeasonProjectionMutation(requestId)) {
        return;
      }
      seasonProjectionImportError = error instanceof Error ? error.message : errorCopy.seasonProjectionImport;
    } finally {
      if (draftSession.isGuardCurrent(guard) && isCurrentSeasonProjectionMutation(requestId)) {
        isImportingSeasonProjections = false;
      }
    }
  }

  async function clearSeasonProjections() {
    if (!activeDraftId) {
      return;
    }
    const guard = currentDraftGuard();
    if (!guard) {
      return;
    }
    const requestDraftId = activeDraftId;
    const requestDraftTeamRef = activeDraftTeamRef;
    const requestId = beginSeasonProjectionMutation();
    isClearingSeasonProjections = true;
    seasonProjectionImportError = "";
    try {
      const payload = await clearSeasonProjectionsRequest(requestDraftId, requestDraftTeamRef);
      if (!draftSession.isGuardCurrent(guard) || !isCurrentSeasonProjectionMutation(requestId)) {
        return;
      }
      applyDraftPayload(payload, true);
      status = "Season projections cleared";
    } catch (error) {
      if (!draftSession.isGuardCurrent(guard) || !isCurrentSeasonProjectionMutation(requestId)) {
        return;
      }
      seasonProjectionImportError = error instanceof Error ? error.message : "Could not clear season projections.";
    } finally {
      if (draftSession.isGuardCurrent(guard) && isCurrentSeasonProjectionMutation(requestId)) {
        isClearingSeasonProjections = false;
      }
    }
  }

  async function importAdp(csvText: string, season: string) {
    if (!activeDraftId || !season || !csvText) {
      adpImportError = "Select a draft and upload the FantasyPros overall ADP CSV.";
      return;
    }
    const guard = currentDraftGuard();
    if (!guard) {
      adpImportError = "Open a draft before importing Sleeper ADP.";
      return;
    }
    const requestDraftId = activeDraftId;
    const requestDraftTeamRef = activeDraftTeamRef;
    const requestId = beginAdpMutation();
    isImportingAdp = true;
    adpImportError = "";
    try {
      const payload = await importAdpRequest({
        draftId: requestDraftId,
        userRosterId: requestDraftTeamRef,
        season,
        csvText,
      });
      if (!draftSession.isGuardCurrent(guard) || !isCurrentAdpMutation(requestId)) {
        return;
      }
      applyDraftPayload(payload, true);
      status = "FantasyPros Sleeper ADP imported";
      lastEvent = `${payload.summary.matched} ADP rows matched`;
    } catch (error) {
      if (!draftSession.isGuardCurrent(guard) || !isCurrentAdpMutation(requestId)) {
        return;
      }
      adpImportError = error instanceof Error ? error.message : errorCopy.adpImport;
    } finally {
      if (draftSession.isGuardCurrent(guard) && isCurrentAdpMutation(requestId)) {
        isImportingAdp = false;
      }
    }
  }

  async function clearAdp() {
    if (!activeDraftId) {
      return;
    }
    const guard = currentDraftGuard();
    if (!guard) {
      return;
    }
    const requestDraftId = activeDraftId;
    const requestDraftTeamRef = activeDraftTeamRef;
    const requestId = beginAdpMutation();
    isClearingAdp = true;
    adpImportError = "";
    try {
      const payload = await clearAdpRequest(requestDraftId, requestDraftTeamRef);
      if (!draftSession.isGuardCurrent(guard) || !isCurrentAdpMutation(requestId)) {
        return;
      }
      applyDraftPayload(payload, true);
      status = "Sleeper ADP cleared";
    } catch (error) {
      if (!draftSession.isGuardCurrent(guard) || !isCurrentAdpMutation(requestId)) {
        return;
      }
      adpImportError = error instanceof Error ? error.message : "Could not clear Sleeper ADP.";
    } finally {
      if (draftSession.isGuardCurrent(guard) && isCurrentAdpMutation(requestId)) {
        isClearingAdp = false;
      }
    }
  }

  function normalizeDraftScoring(scoring: string | null | undefined): DraftScoringFormat {
    const normalized = scoring?.trim().toLowerCase();
    if (normalized === "ppr") return "PPR";
    if (normalized === "half ppr" || normalized === "half-ppr" || normalized === "half_ppr") return "Half PPR";
    if (normalized === "standard" || normalized === "std") return "Standard";
    return normalized ? "Custom" : "Unknown";
  }

  function openFantasyProsRankings() {
    const scoring = normalizeDraftScoring(draftState?.settings.scoring);
    const page = scoring === "PPR"
      ? "ppr-cheatsheets.php"
      : scoring === "Half PPR"
        ? "half-point-ppr-cheatsheets.php"
        : "consensus-cheatsheets.php";
    window.open(`https://www.fantasypros.com/nfl/rankings/${page}`, "_blank", "noopener,noreferrer");
  }

  function openFantasyProsSeasonProjections() {
    window.open("https://www.fantasypros.com/nfl/projections/qb.php?week=draft", "_blank", "noopener,noreferrer");
  }

  function openFantasyProsAdp() {
    window.open("https://www.fantasypros.com/nfl/adp/overall.php", "_blank", "noopener,noreferrer");
  }

  function openFantasyProsWeeklyProjections(position: Position, week: number) {
    const scoring = normalizeDraftScoring(teamManagerState?.league.scoring);
    window.open(buildFantasyProsWeeklyProjectionUrl({ position, week, scoring }), "_blank", "noopener,noreferrer");
  }

  function openFantasyProsRosRankings() {
    const scoring = normalizeDraftScoring(teamManagerState?.league.scoring);
    const page = scoring === "PPR"
      ? "ros-ppr-overall.php"
      : scoring === "Half PPR"
        ? "ros-half-point-ppr-overall.php"
        : "ros-overall.php";
    window.open(`https://www.fantasypros.com/nfl/rankings/${page}`, "_blank", "noopener,noreferrer");
  }

  function openFantasyProsTeamDraftRankings() {
    const scoring = normalizeDraftScoring(teamManagerState?.league.scoring);
    const page = scoring === "PPR"
      ? "ppr-cheatsheets.php"
      : scoring === "Half PPR"
        ? "half-point-ppr-cheatsheets.php"
        : "consensus-cheatsheets.php";
    window.open(`https://www.fantasypros.com/nfl/rankings/${page}`, "_blank", "noopener,noreferrer");
  }

  async function importRosRankings(input: {
    season: string;
    scoring: DraftScoringFormat;
    csvText: string;
  }) {
    if (!teamManagerState || !input.season || !input.csvText.trim()) {
      rosRankingError = "Open a team, enter the season, and choose an Overall ROS or Draft ECR CSV.";
      return;
    }
    rosRankingError = "";
    const leagueId = teamManagerState.league.id;
    const week = teamProjectionWeek || teamManagerState.week;
    await teamSession.run("import-ros", () => importRosRankingsRequest({
        leagueId,
        season: input.season,
        scoring: input.scoring,
        csvText: input.csvText,
        userRosterId: activeUserRosterId,
        draftId: activeDraftId,
        week,
      }), {
        accept: (payload) => {
          applyTeamPayload(payload);
          status = `FantasyPros ${payload.summary.rankingType === "ros-ecr" ? "ROS ECR" : "Draft ECR fallback"} imported`;
          lastEvent = `${payload.summary.matched} season value ranking rows matched`;
        },
        reject: (error) => {
          rosRankingError = error instanceof Error ? error.message : errorCopy.seasonValueImport;
        },
      });
  }

  function clearTeamValueEvidence() {
    rosRankingSummary = null;
    teamDataReadiness = null;
    if (!teamManagerState) return;
    const state = structuredClone($state.snapshot(teamManagerState));
    for (const player of [...state.roster.starters.flatMap(slot => slot.player ? [slot.player] : []), ...state.roster.bench, ...state.roster.injuredReserve, ...state.roster.taxi]) {
      player.rosRank = null;
      player.rosPositionRank = null;
      player.rosBestRank = null;
      player.rosWorstRank = null;
      player.rosAverageRank = null;
      player.rosStdDev = null;
      player.rosSource = null;
      player.rosSeason = null;
    }
    teamManagerState = state;
  }

  async function clearRosRankings(input: { season: string; scoring: DraftScoringFormat }) {
    if (!teamManagerState) {
      return;
    }
    rosRankingError = "";
    const leagueId = teamManagerState.league.id;
    await teamSession.run("clear-ros", () => clearRosRankingsRequest(leagueId, input.season, input.scoring), {
      accept: async () => {
        if (rosRankingSummary?.season === input.season && rosRankingSummary.scoring === input.scoring) clearTeamValueEvidence();
        status = "Season value rankings cleared";
        await loadTeamManager(
          leagueId,
          activeUserRosterId,
          teamProjectionSeason || null,
          teamProjectionWeek || null,
          true,
        );
      },
      reject: (error) => {
        rosRankingError = error instanceof Error ? error.message : "Could not clear season value rankings.";
      },
    });
  }

  async function importWeeklyProjections(input: {
    files: Array<{ position: Position; csvText: string }>;
    season: string;
    week: number;
  }) {
    if (!teamManagerState) {
      weeklyProjectionError = "Open a Sleeper team before importing weekly projections.";
      return;
    }
    if (input.files.length === 0 || input.files.some((file) => !file.csvText.trim())) {
      weeklyProjectionError = "Upload or paste at least one FantasyPros weekly projections CSV.";
      return;
    }
    if (!input.season) {
      weeklyProjectionError = "Enter the season for this projection file.";
      return;
    }
    if (!Number.isInteger(input.week) || input.week < 1 || input.week > 22) {
      weeklyProjectionError = "Enter a valid NFL week from 1 to 22.";
      return;
    }

    weeklyProjectionError = "";

    const leagueId = teamManagerState.league.id;
    await teamSession.run("import-weekly", () => importWeeklyProjectionFilesRequest({
        leagueId,
        season: input.season,
        week: input.week,
        files: input.files,
        userRosterId: activeUserRosterId,
        draftId: activeDraftId,
      }), {
        accept: (payload) => {
          applyTeamPayload(payload, input.season, input.week);
          settleWeeklyImport(leagueId, input.season, input.week, false);
          status = "FantasyPros weekly projections imported";
          lastEvent = `${payload.summary.matched} matched across ${payload.summary.positions.length} position files for Week ${payload.summary.week}`;
        },
        reject: (error) => {
          settleWeeklyImport(leagueId, input.season, input.week, true);
          const message = error instanceof Error ? error.message : errorCopy.weeklyImport;
          const shownWeek = teamPayloadWeek || teamManagerState?.week;
          weeklyProjectionError = input.week === shownWeek ? message : `Week ${input.week} didn't update: ${message}`;
        },
      });
  }

  async function loadWeeklyProjectionContext(input: { season: string; week: number }) {
    if (!teamManagerState) {
      weeklyProjectionError = "Open a Sleeper team before selecting a projection week.";
      return;
    }
    if (!input.season || !Number.isInteger(input.week) || input.week < 1 || input.week > 22) {
      weeklyProjectionError = "Enter a valid season and week.";
      return;
    }

    teamProjectionSeason = input.season;
    teamProjectionWeek = input.week;
    weeklyProjectionError = "";
    await loadTeamManager(teamManagerState.league.id, activeUserRosterId, input.season, input.week);
  }

  async function clearWeeklyProjections(input: { season: string; week: number }) {
    if (!teamManagerState) {
      weeklyProjectionError = "Open a Sleeper team before clearing weekly projections.";
      return;
    }
    if (!input.season || !Number.isInteger(input.week) || input.week < 1 || input.week > 22) {
      weeklyProjectionError = "Enter a valid season and week before clearing projections.";
      return;
    }

    weeklyProjectionError = "";

    const leagueId = teamManagerState.league.id;
    await teamSession.run("clear-weekly", () => clearWeeklyProjectionsRequest(leagueId, input.season, input.week), {
      accept: async () => {
        settleWeeklyImport(leagueId, input.season, input.week, false);
        if (weeklyProjectionSummary?.season === input.season && weeklyProjectionSummary.week === input.week) {
          weeklyProjectionSummary = null;
          teamDataReadiness = null;
          if (teamManagerState) {
            const state = structuredClone($state.snapshot(teamManagerState));
            for (const player of [...state.roster.starters.flatMap(slot => slot.player ? [slot.player] : []), ...state.roster.bench, ...state.roster.injuredReserve, ...state.roster.taxi]) {
              player.weeklyProjectedPoints = null;
              player.weeklyProjectionSource = null;
              player.weeklyProjectionSeason = null;
              player.weeklyProjectionWeek = null;
              if (player.projectionSource === "weekly_projection") {
                player.projectionSource = "sleeper_search_rank";
                player.projectedPoints = 0;
              }
            }
            teamManagerState = state;
          }
        }
        status = "FantasyPros weekly projections cleared";
        lastEvent = `Cleared Week ${input.week} projection import`;
        await loadTeamManager(leagueId, activeUserRosterId, teamProjectionSeason || null, teamProjectionWeek || null, true);
      },
      reject: (error) => {
        weeklyProjectionError = error instanceof Error ? error.message : "Could not clear weekly projections.";
      },
    });
  }

  async function askTeamManager(question: string, conversationHistory: AiConversationMessage[] = [], progress?: AiRequestProgress): Promise<string> {
    if (!teamManagerState) {
      throw new Error("Open a Sleeper league before asking team questions.");
    }

    const payload = await askTeamManagerRequest(
      teamManagerState.league.id,
      activeUserRosterId,
      activeDraftId,
      question,
      conversationHistory,
      teamPayloadSeason || null,
      teamPayloadWeek || null,
      progress,
    );
    return payload.answer;
  }

  function askAboutTeamActivity(question: string) {
    teamQuestionRequest = { id: ++teamQuestionRequestId, question };
  }

  function openTeamData(section: TeamDataSection | null = null) {
    teamDataSection = section;
    teamDataOpen = true;
  }

  // An import can resolve the attention item that opened the drawer, which leaves the modal no opener to return to.
  async function closeTeamData() {
    teamDataOpen = false;
    await tick();
    if (document.activeElement === document.body) manageDataButton?.focus();
  }

  function acknowledgeTeamQuestionRequest(requestId: number) {
    if (teamQuestionRequest?.id === requestId) {
      teamQuestionRequest = null;
    }
  }
  async function askManager(question: string, conversationHistory: AiConversationMessage[] = [], progress?: AiRequestProgress): Promise<DraftAskResult> {
    const guard = currentDraftGuard();
    if (!guard) {
      throw new Error("Open a draft before asking draft questions.");
    }

    const requestDraftId = activeDraftId;
    const requestDraftTeamRef = activeDraftTeamRef;
    let payload;
    try {
      payload = await askManagerRequest(
        requestDraftId,
        requestDraftTeamRef,
        question,
        conversationHistory,
        playerPreferenceSummary(),
        recommendationPreferenceRequest(),
        progress,
      );
    } catch (error) {
      if (!draftSession.isGuardCurrent(guard)) throw error;
      try {
        const nextProviderStatus = await fetchAiStatus();
        aiProviderStatus = nextProviderStatus;
        if (!isAiProviderAvailable(nextProviderStatus)) {
          workspaceMode = "draft";
          emergencyBoardMode = false;
          draftPreparationOpen = true;
        }
      } catch {
        // Preserve the original, more useful AI request error if the status check also fails.
      }
      throw error;
    }
    if (draftSession.isGuardCurrent(guard)) {
      draftSession.replaceRecommendation(payload.recommendation);
    }
    return { answer: payload.answer, strategyProposal: payload.strategyProposal };
  }

  function askAboutCandidate(playerName: string) {
    draftQuestionRequest = {
      id: ++draftQuestionRequestId,
      question: buildCandidateDiscussionQuestion(playerName, playerName),
    };
  }

  async function enterDraftRoom() {
    if (!draftAssistantReady && draftPhase !== "complete") {
      return;
    }
    emergencyBoardMode = false;
    draftPreparationOpen = false;
    await tick();
    if (document.activeElement === document.body) focusAfterLostOpener();
  }

  async function openEmergencyBoard() {
    if (draftState?.status !== "drafting" || draftAssistantReady) {
      return;
    }
    const confirmed = window.confirm(
      "Open emergency board-only mode? Assistant recommendations and draft questions will stay disabled until setup is complete.",
    );
    if (!confirmed) return;
    emergencyBoardMode = true;
    draftPreparationOpen = false;
    await tick();
    emergencyHeading?.focus();
  }

  async function openDraftPreparation() {
    draftPreparationOpen = true;
    await tick();
    if (document.activeElement === document.body) focusAfterLostOpener();
  }

  async function manageDraftDataFromSettings() {
    settingsOpen = false;
    workspaceMode = "draft";
    reviewingDraftResults = true;
    draftPreparationOpen = true;
    await tick();
    if (document.activeElement === document.body) focusAfterLostOpener();
  }

  function openSettings() {
    settingsReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    settingsOpen = true;
  }

  async function closeSettings() {
    const returnFocus = settingsReturnFocus;
    settingsOpen = false;
    await tick();
    if (returnFocus?.isConnected) {
      returnFocus.focus({ preventScroll: true });
    }
    // The drawer's own fallback ran while the page behind it was still inert.
    if (document.activeElement === document.body) focusAfterLostOpener();
  }

  function toggleSettings() {
    if (settingsOpen) {
      void closeSettings();
    } else {
      openSettings();
    }
  }

  function askAboutSearchedPlayer(playerName: string) {
    const recommendedPlayerName = shortlist?.ranked[0]?.player.name;
    draftQuestionRequest = {
      id: ++draftQuestionRequestId,
      question: buildPlayerDiscussionQuestion(playerName, recommendedPlayerName),
    };
  }

  function askAboutDraftTeam(teamId: string) {
    const team = draftState?.teams.find((candidate) => candidate.id === teamId);
    if (!team) {
      return;
    }
    selectedDraftTeamId = null;
    draftQuestionRequest = {
      id: ++draftQuestionRequestId,
      question: `How should ${team.name}'s current roster and likely positional demand affect my strategy before my next pick?`,
    };
  }

  function viewDraftResults() {
    if (draftPhase !== "complete") return;
    reviewingDraftResults = true;
    workspaceMode = "draft";
  }

  function openTeamManager() {
    if (!manageAvailable) return;
    reviewingDraftResults = false;
    workspaceMode = "manage";
  }

  const strategySession = createDraftStrategySession({
    request: (automatic, progress) => fetchAiDraftStrategyRequest(
      activeDraftId,
      activeDraftTeamRef,
      playerPreferenceSummary(),
      recommendationPreferenceRequest(),
      automatic,
      progress,
    ),
    getState: () => draftState,
    onCommitted: () => void loadDecisionHistory(),
  });

  function openPlayerSearch() {
    draftStrategyOpen = false;
    draftActivityOpen = false;
    selectedDraftTeamId = null;
    playerSearchOpen = true;
  }

  function toggleDraftPlan() {
    draftActivityOpen = false;
    selectedDraftTeamId = null;
    draftStrategyOpen = !draftStrategyOpen;
  }

  function openDraftActivity() {
    draftStrategyOpen = false;
    selectedDraftTeamId = null;
    draftActivityOpen = true;
  }

  const conversationalProviderStatus = $derived(conversationalAiProviderStatus(aiProviderStatus));
  const assistantProviderReady = $derived(isAssistantReady(aiProviderStatus));
  // Switching providers or toggling the active provider's web search starts fresh draft and team context.
  const providerContextKey = $derived(aiContextKey(appSettings));
  const userTeam = $derived(getUserTeam(draftState));
  const picksUntilTurn = $derived(picksUntilUserTurn(draftState));
  const shouldRequestAiStrategy = $derived(
    shouldRequestAiDraftStrategy(draftState, conversationalProviderStatus, picksUntilTurn),
  );
  const activeSourceLabel = $derived(draftState ? (isMockDraft(activeDraftId) ? "Demo draft" : "Sleeper draft") : "No draft loaded");
  const isDemoDraftActive = $derived(Boolean(draftState && isMockDraft(activeDraftId)));
  const isRealDraftActive = $derived(Boolean(draftState && !isMockDraft(activeDraftId)));
  const hasImportedRankings = $derived(hasMatchedImport(rankingImportSummary));
  const rankingsStale = $derived.by(() => {
    const summary = rankingImportSummary as RankingImportSummary | null;
    return summary ? getImportFreshness(summary.appliedAt, 14).stale : false;
  });
  const hasSeasonProjections = $derived(hasMatchedImport(seasonProjectionImportSummary));
  const hasImportedAdp = $derived(hasMatchedImport(adpImportSummary));
  const preparationReadiness = $derived({
    hasRankings: hasImportedRankings,
    rankingsStale,
    hasProjections: hasSeasonProjections,
    hasAdp: hasImportedAdp,
    aiConfigured: assistantProviderReady,
  });
  const draftDataSignalCount = $derived(
    Number(hasImportedRankings) + Number(hasSeasonProjections) + Number(hasImportedAdp),
  );
  const draftValuesIncomplete = $derived(
    isRealDraftActive
    && (!hasImportedRankings || rankingsStale || !hasSeasonProjections || !hasImportedAdp),
  );
  const draftAssistantReady = $derived(nextDraftPreparationStep(preparationReadiness) === null);
  const selectedLeague = $derived.by(() => {
    const payload = connectPayload;
    return payload?.leagues.find((league) => league.leagueId === selectedLeagueId) ?? null;
  });
  const selectedDraft = $derived.by(() => {
    const league = selectedLeague;
    return league?.drafts.find((draft) => draft.draftId === selectedDraftId) ?? null;
  });
  const userDraftSlot = $derived(
    userTeam?.draftSlot
      ?? selectedDraft?.userDraftSlot
      ?? (activeDraftTeamRef?.startsWith("slot-")
        ? Number(activeDraftTeamRef.replace("slot-", "")) || null
        : null),
  );

  const yourTeamLabel = $derived(
    userTeam
      ? `${userTeam.name}${userDraftSlot ? ` · Slot ${userDraftSlot}` : ""}`
      : userDraftSlot
        ? `Draft slot ${userDraftSlot}`
        : selectedLeague?.userRosterId
          ? `Roster ${selectedLeague.userRosterId}`
          : draftState
            ? "Unmatched"
            : "Pending",
  );

  const readinessItems: ReadinessItem[] = $derived.by(() => [
    {
      label: "Sleeper account",
      value: connectPayload || isRealDraftActive ? "Connected" : isDemoDraftActive ? "Demo mode" : "Not connected",
      detail: connectPayload
        ? `${connectPayload.user.displayName ?? connectPayload.user.username ?? connectPayload.user.userId} loaded`
        : isRealDraftActive
          ? "Live league data"
          : isDemoDraftActive
            ? "Sample board active"
            : "Enter your Sleeper username",
      tone: connectPayload || isRealDraftActive ? "ready" : isDemoDraftActive ? "neutral" : "blocked",
    },
    {
      label: "Draft room",
      value: draftState ? formatStatus(draftState.status) : selectedDraft ? "Selected" : "Not selected",
      detail: draftState ? draftState.name : selectedDraft ? selectedDraft.name : "Choose a league and draft",
      tone: draftState ? "ready" : selectedDraft ? "warning" : "blocked",
    },
    {
      label: "Your team",
      value: yourTeamLabel,
      detail: userTeam && activeUserRosterId
        ? `Matched to Sleeper roster ${activeUserRosterId}`
        : userTeam
          ? "Matched from draft ownership"
        : selectedLeague?.userRosterId
          ? "Matched from Sleeper rosters"
          : draftState
            ? "Recommendations may miss roster needs"
            : "Matched after draft selection",
      tone: userTeam || activeUserRosterId || activeDraftTeamRef || selectedLeague?.userRosterId ? "ready" : isRealDraftActive ? "warning" : "neutral",
    },
    {
      label: "Player values",
      value: rankingsStale
        ? "Needs refresh"
        : draftDataSignalCount === 3
          ? "Complete"
          : draftState
            ? `${draftDataSignalCount}/3 sources`
            : "Pending",
      detail: rankingsStale
        ? "Imported ECR is old; review a current export before drafting"
        : draftDataSignalCount === 3
        ? "ECR, season projections, and Sleeper ADP loaded"
        : hasImportedRankings
          ? "Season projections and Sleeper ADP are required for Assistant draft advice"
        : isRealDraftActive
          ? "FantasyPros ECR, projections, and Sleeper ADP are required"
          : isDemoDraftActive
            ? "Demo projections active"
            : "Available after draft selection",
      tone: !rankingsStale && (draftDataSignalCount === 3 || isDemoDraftActive)
        ? "ready"
        : isRealDraftActive
          ? "warning"
          : "neutral",
    },
    {
      label: "Assistant",
      value: assistantProviderReady ? "Ready" : "Required",
      detail: assistantProviderReady
        ? `Runs on your local ${aiProviderStatus?.label ?? "Assistant"} CLI`
        : "Set up Codex, Claude Code, or Antigravity on this computer before entering the draft room",
      tone: assistantProviderReady ? "ready" : isRealDraftActive ? "warning" : "neutral",
    },
  ]);
  const manageAvailable = $derived(Boolean(teamManagerState) && isRealDraftActive);
  const teamDataPending = $derived(isRealDraftActive && Boolean(draftState?.leagueId) && !teamManagerState && !teamManagerError);
  const showTeamWorkspace = $derived(Boolean(draftState) && workspaceMode !== "draft");
  const showDraftRoom = $derived(Boolean(draftState) && workspaceMode === "draft" && !draftPreparationOpen);
  const isPreconnect = $derived(!connectPayload && !draftState);
  const hasStartedConnecting = $derived(!isPreconnect);
  const showSetupChecklist = $derived(!switchingDraft && hasStartedConnecting && !draftState);
  const draftSwitcherOptions = $derived.by(() => {
    const options = connectPayload?.leagues.flatMap((league) =>
      league.drafts.map((draft) => ({
        draftId: draft.draftId,
        name: draft.name || league.name,
        detail: [draft.season ?? league.season, formatStatus(draft.status), draft.teams ? `${draft.teams} teams` : ""]
          .filter(Boolean)
          .join(" · "),
      })),
    ) ?? [];
    if (draftState && !options.some((option) => option.draftId === activeDraftId)) {
      options.unshift({
        draftId: activeDraftId,
        name: draftState.name,
        detail: [formatStatus(draftState.status), `${draftState.settings.teams} teams`]
          .filter(Boolean)
          .join(" · "),
      });
    }
    return options;
  });
  const draftDataSettingsStatus = $derived(
    rankingsStale
      ? "ECR needs refresh"
      : draftDataSignalCount === 3
        ? "3/3 sources ready"
        : `${draftDataSignalCount}/3 sources ready`,
  );
  const draftPhase = $derived(getDraftPhase(draftState));
  const roomMode = $derived(draftState ? draftRoomMode(draftState, emergencyBoardMode) : null);
  const liveRoom = $derived(showDraftRoom && roomMode !== null && roomMode !== "complete" && roomMode !== "emergency");
  const strategyCall = $derived(strategySession.call?.draftId === activeDraftIdentity ? strategySession.call : null);
  const shortlist = $derived(draftState && strategyCall ? shortlistView(draftState, strategyCall, playerPreferences) : null);
  const announcement = $derived.by(() => {
    if (!draftState) return "";
    const pick = currentPickAnnouncement(draftState);
    const call = roomMode && isShortlistMode(roomMode) ? callAnnouncement(shortlist, strategySession.error) : "";
    return [pick, call].filter(Boolean).join(" ");
  });
  const weeklyProjectionDefaultSeason = $derived.by(() => {
    const state = teamManagerState as TeamManagerState | null;
    return teamProjectionSeason || state?.league.season || seasonInput.trim() || "";
  });
  const draftDataDefaultSeason = $derived.by(() => {
    return selectedDraft?.season
      || teamManagerState?.league.season
      || connectPayload?.season
      || seasonInput.trim()
      || String(new Date().getFullYear());
  });
  const weeklyProjectionDefaultWeek = $derived.by(() => {
    const state = teamManagerState as TeamManagerState | null;
    return teamProjectionWeek || state?.week || 1;
  });

  $effect(() => {
    const key = `${activeDraftId}:${draftPhase ?? ""}`;
    if (!draftState || !activeDraftId) {
      phaseSyncKey = "";
      return;
    }

    if (key !== phaseSyncKey) {
      phaseSyncKey = key;
      reviewingDraftResults = false;
      workspaceMode = preferredWorkspaceMode(draftPhase, manageAvailable, teamDataPending ? readRememberedWorkspaceMode(draftState.leagueId) : null);
      return;
    }

    if (!reviewingDraftResults && draftPhase === "complete" && manageAvailable && workspaceMode !== "manage") {
      workspaceMode = "manage";
    }
  });

  $effect(() => {
    if (!liveRoom || !draftState) {
      untrack(() => strategySession.cancel());
      return;
    }
    const target = {
      draftId: activeDraftIdentity,
      contextKey: `${providerContextKey}:${JSON.stringify(playerPreferences)}:${JSON.stringify(strategyInstructions)}`,
      revision: draftStateRevision(draftState),
      wanted: shouldRequestAiStrategy,
    };
    untrack(() => strategySession.sync(target));
  });

  // Picks change the mode underneath the keyboard, so focus left on a removed control moves to the composer instead of the page.
  $effect.pre(() => {
    roomMode;
    const focused = document.activeElement;
    if (!(focused instanceof HTMLElement) || !untrack(() => draftRoomElement)?.contains(focused)) return;
    void tick().then(() => {
      if (!focused.isConnected) askPanel?.focusComposer?.();
    });
  });

  // The board stays a choice for this approach to the user's turn, not a setting that follows them to the next one.
  $effect(() => {
    activeDraftIdentity;
    draftBoardOpen = false;
  });
  $effect(() => {
    if (roomMode === "waiting") draftBoardOpen = false;
  });

  $effect(() => {
    const currentPick = draftState?.currentPick ?? 0;
    const draftId = activeDraftId;
    if (!draftId || !currentPick) {
      strategyInstructions = [];
      strategyInstructionLoadKey = "";
      return;
    }
    void loadStrategyInstructions();
  });

  $effect(() => {
    if (!manageAvailable && !teamDataPending && workspaceMode === "manage") {
      workspaceMode = "draft";
    }
  });

  $effect(() => {
    const leagueId = draftState?.leagueId;
    if (leagueId && manageAvailable && draftPhase === "complete" && workspaceMode === "manage") {
      rememberManageWorkspace(leagueId);
    }
  });
</script>

{#if settingsOpen}
  <SettingsDrawer
    settings={appSettings}
    providerStatus={aiProviderStatus}
    isSaving={isSavingSettings}
    error={settingsError}
    {isCopyingDiagnostics}
    {diagnosticsStatus}
    onSave={saveSettings}
    onCopyDiagnostics={copyDiagnostics}
    onResetComplete={resetRendererData}
    draftDataAvailable={isRealDraftActive}
    draftDataStatus={draftDataSettingsStatus}
    onManageDraftData={manageDraftDataFromSettings}
    onClose={closeSettings}
  />
{/if}

{#snippet draftSyncStatus()}
  <DraftSyncStatus
    lastSuccessfulAt={draftLastSuccessfulAt}
    consecutiveFailures={draftConsecutiveFailures}
    nextRetryMs={draftNextRetryMs}
    reconnecting={draftReconnecting}
    onReconnect={reconnectDraftEvents}
  />
{/snippet}

{#snippet teamWorkspaceMeta()}
  <div class="team-meta">
    <TeamRefreshStatus
      lastCheckedAt={teamLastCheckedAt}
      lastChangedAt={teamLastChangedAt}
      isRefreshing={isRefreshingTeamManager}
      error={teamRefreshError}
      onRefresh={() => refreshTeamManagerIfEligible(true)}
    />
    <button bind:this={manageDataButton} class="btn btn-secondary manage-data" type="button" aria-haspopup="dialog" disabled={!teamManagerState} onclick={() => openTeamData()}>Manage data</button>
  </div>
{/snippet}

<main
  bind:this={mainElement}
  class="app-shell"
  class:preconnect-shell={isPreconnect || switchingDraft}
  class:preconnect-landing={(isPreconnect || switchingDraft) && !settingsOpen}
  inert={settingsOpen}
>
  <TopBar
    title={showTeamWorkspace && teamManagerState ? teamManagerState.league.name : draftState?.name ?? (switchingDraft ? "Choose another draft" : "Connect your Sleeper draft")}
    {status}
    {lastEvent}
    connected={Boolean(draftState)}
    showStatus={hasStartedConnecting && !draftState && !switchingDraft}
    showChangeDraft={Boolean(draftState)}
    centered={isPreconnect || switchingDraft}
    compact={showDraftRoom || workspaceMode === "manage"}
    measure={showTeamWorkspace}
    subtitle={showTeamWorkspace && teamManagerState ? formatTeamContext(teamManagerState, teamWeekContext, teamPayloadWeek || null) : null}
    draftSwitcherOpen={draftSwitcherOpen}
    {settingsOpen}
    onOpenDraftSwitcher={() => (draftSwitcherOpen = true)}
    onOpenSettings={toggleSettings}
    meta={showTeamWorkspace ? teamWorkspaceMeta : showDraftRoom ? draftSyncStatus : undefined}
  />

  {#if draftSwitcherOpen && draftState}
    <DraftSwitcherDrawer
      draftOptions={draftSwitcherOptions}
      {activeDraftId}
      bind:usernameInput
      bind:seasonInput
      bind:leagueInput
      bind:draftInput
      bind:userRosterIdInput
      {connectPayload}
      {selectedLeagueId}
      {selectedDraftId}
      {isConnecting}
      {isLoading}
      {loadError}
      activeSourceLabel={activeSourceLabel || "Sleeper"}
      {activeUserRosterId}
      onFindLeagues={findSleeperLeagues}
      onResetLookup={resetSleeperLookup}
      onSelectLeague={selectLeague}
      onSelectDraft={selectDraft}
      onSelectKnownDraft={switchToKnownDraft}
      onOpenSelectedDraft={openSelectedDraft}
      onConnectSleeperDraft={connectSleeperDraft}
      onViewDraftResults={draftPhase === "complete" && workspaceMode === "manage" ? () => { draftSwitcherOpen = false; viewDraftResults(); } : undefined}
      onClose={() => (draftSwitcherOpen = false)}
    />
  {/if}

  {#if showSetupChecklist}
    <SetupChecklist items={readinessItems} />
  {/if}

  {#if connectExpanded}
    <div class="connect-editor" class:preconnect={isPreconnect || switchingDraft}>
      {#if isPreconnect && !switchingDraft}
        <p class="home-line">Draft and lineup help for Sleeper. The app stores its data on this device; Assistant requests go through your Codex, Claude Code, or Antigravity account.</p>
      {/if}
      <ConnectPanel
        bind:usernameInput
        bind:seasonInput
        bind:leagueInput
        bind:draftInput
        bind:userRosterIdInput
        {connectPayload}
        {selectedLeagueId}
        {selectedDraftId}
        {isConnecting}
        {isLoading}
        {loadError}
        {activeSourceLabel}
        {activeDraftId}
        activeUserRosterId={activeUserRosterId ?? activeDraftTeamRef}
        onFindLeagues={findSleeperLeagues}
        onResetLookup={resetSleeperLookup}
        onSelectLeague={selectLeague}
        onSelectDraft={selectDraft}
        onOpenSelectedDraft={openSelectedDraft}
        onConnectSleeperDraft={connectSleeperDraft}
        onLoadMockDraft={loadMockDraft}
      />
    </div>
  {/if}

  {#if draftState}
    {#key activeDraftId}
      {#if teamManagerError}
        <div class="callout callout-danger" role="alert">
          <span>Team couldn't load: {teamManagerError}</span>
          <button id="retry-team-load" class="btn btn-secondary" type="button" disabled={isLoadingTeamManager}
            onclick={() => loadTeamManager(draftState?.leagueId ?? "", activeUserRosterId)}>Retry team load</button>
        </div>
      {/if}
      {#if draftPreparationOpen && workspaceMode === "draft"}
        <div class="preparation-flow">
          <FormatCompatibilityNotice compatibility={draftState.settings.formatCompatibility} />
          <DraftPreparationChecklist
            bind:this={preparationChecklist}
            statusLabel={formatStatus(draftState.status)}
            scoring={normalizeDraftScoring(draftState.settings.scoring)}
            season={draftDataDefaultSeason}
            teamLabel={yourTeamLabel}
            readiness={preparationReadiness}
            liveDraft={draftPhase === "drafting"}
            draftComplete={draftPhase === "complete"}
            {rankingImportSummary}
            {seasonProjectionImportSummary}
            {adpImportSummary}
            {rankingImportError}
            {seasonProjectionImportError}
            {adpImportError}
            {isImportingRankings}
            {isClearingRankings}
            {isImportingSeasonProjections}
            {isClearingSeasonProjections}
            {isImportingAdp}
            {isClearingAdp}
            settings={appSettings}
            providerStatus={aiProviderStatus}
            {isSavingSettings}
            {settingsError}
            onImportRankings={importRankings}
            onImportSeasonProjections={importSeasonProjections}
            onImportAdp={importAdp}
            onClearRankings={clearRankings}
            onClearSeasonProjections={clearSeasonProjections}
            onClearAdp={clearAdp}
            onOpenRankings={openFantasyProsRankings}
            onOpenSeasonProjections={openFantasyProsSeasonProjections}
            onOpenAdp={openFantasyProsAdp}
            onSaveSettings={saveSettings}
            onContinue={enterDraftRoom}
            onOpenEmergency={openEmergencyBoard}
          />
        </div>
      {:else}
      <FormatCompatibilityNotice
        compatibility={workspaceMode === "manage"
          ? teamManagerState?.league.formatCompatibility
          : draftState.settings.formatCompatibility}
      />

      {#if workspaceMode === "draft"}
        {#snippet draftBoard(state: DraftState)}
          <DraftRoomPanel
            {state}
            onSelectTeam={(teamId) => {
              draftStrategyOpen = false;
              draftActivityOpen = false;
              selectedDraftTeamId = teamId;
            }}
          />
        {/snippet}
        {#snippet draftSidePanels(state: DraftState)}
          <aside class="side-column row" aria-label="Recent picks and your roster">
            <PickFeedPanel {state} limit={draftPhase === "complete" ? 8 : 4} />
            <RosterPanel {state} playersOpen={draftPhase === "complete"} />
            {#if draftValuesIncomplete || emergencyBoardMode}
              <DraftDataStatus
                hasRankings={hasImportedRankings}
                {rankingsStale}
                hasProjections={hasSeasonProjections}
                hasAdp={hasImportedAdp}
                emergencyMode={emergencyBoardMode}
                onOpen={openDraftPreparation}
              />
            {/if}
          </aside>
        {/snippet}
        <div class="draft-room-layout" class:focused={roomMode !== null && isShortlistMode(roomMode)} bind:this={draftRoomElement}>
          <LiveAnnouncer scope={activeDraftIdentity} message={announcement} />
          <PickStrip
            state={draftState}
            updateLabel={liveRoom && strategySession.loading && shortlist ? callUpdateLabel(strategySession.phase) : ""}
            planOpen={draftStrategyOpen}
            onOpenPlayerSearch={liveRoom ? openPlayerSearch : undefined}
            onTogglePlan={liveRoom ? toggleDraftPlan : undefined}
          />
          {#if roomMode === "complete"}
            <article class="panel phase-note">
              <h2>Draft is over</h2>
              <p>The completed board and roster stay here for review. Team Manager remains the primary workspace for lineups, waivers, and weekly decisions.</p>
              {#if manageAvailable}
                <button
                  class="btn btn-primary"
                  type="button"
                  onclick={openTeamManager}
                >
                  Back to team manager
                </button>
              {/if}
            </article>
            {@render draftBoard(draftState)}
            {@render draftSidePanels(draftState)}
          {:else if roomMode === "emergency"}
            <article class="panel phase-note">
              <h2 bind:this={emergencyHeading} tabindex="-1">Emergency board-only mode</h2>
              <p>Live pick tracking remains available. Assistant recommendations and draft questions stay disabled until all required data and the Assistant are ready.</p>
              <button class="btn btn-secondary" type="button" onclick={openDraftPreparation}>
                Finish draft setup
              </button>
            </article>
            {@render draftBoard(draftState)}
            {@render draftSidePanels(draftState)}
          {:else}
            {#if draftValuesIncomplete}
              <div class="callout callout-warning value-warning">
                <p><strong>Player value data is incomplete.</strong> The Assistant can reason from the draft state, but Sleeper search ranks are only placeholder valuation evidence.</p>
                <button class="btn btn-secondary" type="button" onclick={openDraftPreparation}>Import rankings</button>
              </div>
            {/if}
            {#if roomMode !== null && isShortlistMode(roomMode)}
              <ShortlistPanel
                state={draftState}
                mode={roomMode}
                call={strategyCall}
                view={shortlist}
                aiEnabled={assistantProviderReady}
                loading={strategySession.loading}
                phase={strategySession.phase}
                error={strategySession.error}
                {playerPreferences}
                onRetry={strategySession.retry}
                onSetPreference={setPlayerPreference}
                onOpenPlayerSearch={openPlayerSearch}
                onOpenSettings={openSettings}
                onAskAboutCandidate={askAboutCandidate}
              />
            {:else}
              {@render draftBoard(draftState)}
            {/if}
            <DraftRoomFacts
              state={draftState}
              watching={roomMode === "waiting" ? shortlist?.ranked.map((option) => option.player.name) : []}
              onOpenActivity={openDraftActivity}
            />
            <AskManagerPanel
              bind:this={askPanel}
              onAsk={askManager}
              onApplyStrategyProposal={(proposal) => addStrategyInstruction(proposal, "ai-chat")}
              promptRequest={draftQuestionRequest}
              onOpenSettings={openSettings}
              providerStatus={conversationalProviderStatus}
              {hasImportedRankings}
              {hasSeasonProjections}
              {hasImportedAdp}
              showPlaceholderWarning={draftValuesIncomplete}
              {draftState}
              draftIdentity={`${activeDraftIdentity}:${providerContextKey}`}
              {recommendation}
              placeholder={roomMode === "waiting" ? "Ask about this draft…" : "Ask about this pick…"}
            >
              {#snippet action()}
                {#if roomMode !== "waiting"}
                  <button class="composer-action" type="button" aria-expanded={draftBoardOpen} onclick={() => (draftBoardOpen = !draftBoardOpen)}>
                    Board
                    <Icon name="chevron-right" size={12} />
                  </button>
                {/if}
              {/snippet}
            </AskManagerPanel>
            {#if roomMode !== "waiting" && draftBoardOpen}
              <div class="room-wide">{@render draftBoard(draftState)}</div>
            {/if}
          {/if}
        </div>
        {#if draftStrategyOpen}
          <DraftStrategyDrawer
            strategy={strategyCall?.payload ?? null}
            history={decisionSnapshots.filter((snapshot) => snapshot.trigger === "ai-strategy")}
            isLoadingHistory={isLoadingDecisionHistory}
            historyError={decisionHistoryError}
            instructions={strategyInstructions}
            instructionsBusy={strategyInstructionsBusy}
            instructionsError={strategyInstructionsError}
            onCreateInstruction={addStrategyInstruction}
            onUpdateInstruction={editStrategyInstruction}
            onDeleteInstruction={removeStrategyInstruction}
            onClose={() => (draftStrategyOpen = false)}
          />
        {/if}
        {#if draftActivityOpen}
          <DraftActivityDrawer state={draftState} onClose={() => (draftActivityOpen = false)} />
        {/if}
        {#if selectedDraftTeamId}
          <DraftTeamDrawer
            state={draftState}
            teamId={selectedDraftTeamId}
            onClose={() => (selectedDraftTeamId = null)}
            onAsk={askAboutDraftTeam}
          />
        {/if}
        {#if playerSearchOpen}
          <PlayerSearchDialog
            state={draftState}
            preferences={playerPreferences}
            onSetPreference={setPlayerPreference}
            onClearPreferences={clearPlayerPreferences}
            onAskAboutPlayer={askAboutSearchedPlayer}
            onClose={() => (playerSearchOpen = false)}
          />
        {/if}
      {:else}
        <section class="team-workspace">
          <MyTeamPanel
            state={teamManagerState}
            readiness={teamDataReadiness}
            weekContext={teamWeekContext}
            selectedWeek={teamPayloadWeek || null}
            weeklySummary={weeklyProjectionSummary}
            error={teamManagerError}
            isLoading={isLoadingTeamManager || teamDataPending}
            refreshFailed={Boolean(teamRefreshError)}
            canAsk={isAssistantReady(conversationalProviderStatus)}
            onManageData={openTeamData}
            onAsk={(question) => teamAskPanel?.composeQuestion(question)}
          />
          <TeamAskPanel
            bind:this={teamAskPanel}
            contextKey={String(providerContextKey)}
            teamState={teamManagerState}
            selectedSeason={teamPayloadSeason || null}
            selectedWeek={teamPayloadWeek || null}
            weekContext={teamWeekContext}
            onAsk={askTeamManager}
            providerStatus={conversationalProviderStatus}
            promptRequest={teamQuestionRequest}
            onPromptRequestHandled={acknowledgeTeamQuestionRequest}
            onOpenSettings={openSettings}
            onRetryProvider={retryAiProvider}
          />
          <TeamActivityPanel activitySummary={teamActivitySummary} onAsk={askAboutTeamActivity} />
        </section>
        {#if teamDataOpen}
          <TeamDataDrawer
            section={teamDataSection}
            teamState={teamManagerState}
            readiness={teamDataReadiness}
            weekContext={teamWeekContext}
            selectedWeek={teamPayloadWeek || null}
            selectedSeason={teamPayloadSeason || null}
            refreshFailed={Boolean(teamRefreshError)}
            rosSummary={rosRankingSummary}
            weeklySummary={weeklyProjectionSummary}
            defaultSeason={weeklyProjectionDefaultSeason}
            defaultWeek={weeklyProjectionDefaultWeek}
            scoring={normalizeDraftScoring(teamManagerState?.league.scoring)}
            rosError={rosRankingError}
            bind:weeklyError={weeklyProjectionError}
            failedWeeklyImports={failedWeeklyImports.filter((entry) => entry.leagueId === teamManagerState?.league.id)}
            isLoading={isLoadingTeamManager}
            isImportingRos={isImportingRosRankings}
            isClearingRos={isClearingRosRankings}
            isImportingWeekly={isImportingWeeklyProjections}
            isClearingWeekly={isClearingWeeklyProjections}
            onImportRos={importRosRankings}
            onClearRos={clearRosRankings}
            onOpenRos={openFantasyProsRosRankings}
            onOpenDraftRankings={openFantasyProsTeamDraftRankings}
            onImportWeekly={importWeeklyProjections}
            onLoadWeek={loadWeeklyProjectionContext}
            onClearWeekly={clearWeeklyProjections}
            onOpenWeekly={openFantasyProsWeeklyProjections}
            onClose={closeTeamData}
          />
        {/if}
      {/if}
      {/if}
    {/key}
  {/if}
</main>

<style>
  .app-shell {
    width: auto;
    max-width: 1440px;
    margin: 0 auto;
    padding: var(--space-6);
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 0;
  }

  .app-shell.preconnect-shell {
    max-width: 720px;
    min-height: 100vh;
  }

  .app-shell.preconnect-landing {
    grid-template-rows: auto auto;
    align-content: center;
    gap: var(--space-6);
  }

  .app-shell > *,
  .side-column {
    min-width: 0;
  }

  /* Same readable measure as the focused draft room: a lineup row stretched across a wide window is hard to scan. */
  .team-workspace {
    display: grid;
    grid-template-columns: minmax(0, 880px);
    justify-content: center;
    gap: var(--space-3);
    margin-top: var(--space-2);
  }

  .team-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: var(--space-1) var(--space-3);
  }

  .manage-data {
    min-height: 32px;
    padding: var(--space-1) var(--space-3);
    font-size: var(--text-sm);
  }

  .connect-editor {
    display: grid;
    justify-items: center;
    margin-bottom: var(--space-5);
  }

  .connect-editor.preconnect {
    align-content: center;
    margin-bottom: 0;
  }

  .home-line {
    margin-bottom: var(--space-4);
    color: var(--text-secondary);
    font-size: var(--text-sm);
    text-align: center;
    text-wrap: balance;
  }

  .preparation-flow {
    display: grid;
    gap: var(--space-4);
    width: 100%;
    max-width: 720px;
    margin: var(--space-5) auto 0;
  }

  .draft-room-layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-4);
    min-width: 0;
  }

  /* A shortlist row stretched across a wide window is hard to scan, so the decision keeps a readable measure. */
  .draft-room-layout.focused {
    grid-template-columns: minmax(0, 880px);
    justify-content: center;
    gap: var(--space-3);
  }

  .room-wide {
    width: min(calc(100vw - 2 * var(--space-6)), 1392px);
    justify-self: center;
    min-width: 0;
  }

  .value-warning {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2) var(--space-3);
    font-size: var(--text-md);
  }

  .value-warning .btn {
    min-height: 32px;
    padding: var(--space-1) var(--space-3);
    font-size: var(--text-sm);
  }

  .side-column {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-4);
    align-content: start;
  }

  .side-column.row {
    grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
    align-items: start;
  }

  .phase-note {
    display: grid;
    gap: var(--space-3);
    padding: var(--space-5);
  }

  .phase-note h2 {
    font-size: var(--text-lg);
  }

  .phase-note p {
    color: var(--text-secondary);
    line-height: 1.5;
  }

  .phase-note .btn {
    justify-self: start;
  }

  @media (max-width: 760px) {
    .side-column.row {
      grid-template-columns: minmax(0, 1fr);
    }

    .team-meta {
      justify-content: space-between;
    }
  }
</style>
