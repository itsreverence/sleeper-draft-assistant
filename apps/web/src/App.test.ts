import { fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

vi.mock("./lib/api", async () => await import("./lib/testing/mock-api"));
vi.mock("./lib/components/PlayerSearchDialog.svelte", async () => ({
  default: (await import("./lib/testing/PlayerSearchProbe.svelte")).default,
}));
vi.mock("./lib/components/AskManagerPanel.svelte", async () => ({
  default: (await import("./lib/testing/AskManagerPanelProbe.svelte")).default,
}));

import App from "./App.svelte";
import { DEFAULT_LEAGUE_ID, PIN_PLAYER_ID, createDraftPayloadFixture } from "./lib/testing/draft-fixtures";
import { createDeferred } from "./lib/testing/deferred";
import { settle } from "./lib/testing/settle";
import { apiMock } from "./lib/testing/mock-api";
import type { ConnectPayload } from "./lib/types";

describe("App draft lifecycle", () => {
  it("does not overwrite a newly connected team when an old weekly import finishes after reset", async () => {
    const draftLoad = apiMock.deferDraftState({ draftId: "draft-1", userRosterId: null, userIdentifier: null });
    const pendingImport = createDeferred<Awaited<ReturnType<typeof apiMock.importWeeklyProjectionFilesRequest>>>();
    apiMock.importWeeklyProjectionFilesRequest.mockImplementation(() => pendingImport.promise);
    const oldPayload = structuredClone(apiMock.teamPayload);
    render(App);
    await openDirectDraftForm();
    await fireEvent.input(screen.getByPlaceholderText("Paste a draft ID"), { target: { value: "draft-1" } });
    await fireEvent.click(screen.getByRole("button", { name: "Load draft" }));
    const draftPayload = createDraftPayloadFixture({ draftId: "draft-1", name: "Completed Draft", leagueId: DEFAULT_LEAGUE_ID });
    draftPayload.state.status = "complete";
    draftLoad.resolve(draftPayload);
    await fireEvent.click(await screen.findByRole("button", { name: "Manage data" }));
    const drawer = screen.getByRole("dialog", { name: "Manage team data" });
    await fireEvent.click(within(drawer).getByRole("button", { name: /^Weekly projections/ }));
    await fireEvent.click(within(drawer).getByText("Paste CSV instead"));
    await fireEvent.input(within(drawer).getByLabelText("CSV for the selected position"), { target: { value: "test CSV" } });
    await fireEvent.click(within(drawer).getByRole("button", { name: "Import QB" }));
    await waitFor(() => expect(apiMock.importWeeklyProjectionFilesRequest).toHaveBeenCalledOnce());
    await fireEvent.click(within(drawer).getByRole("button", { name: "Close team data" }));
    await fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    await fireEvent.click(screen.getByRole("button", { name: /^Local data/ }));
    await fireEvent.click(await screen.findByRole("button", { name: "Delete all local app data" }));
    await fireEvent.input(screen.getByLabelText("Type DELETE to confirm"), { target: { value: "DELETE" } });
    await fireEvent.click(screen.getByRole("button", { name: "Delete and reset" }));
    await waitFor(() => expect(apiMock.resetLocalData).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Application settings" })).toBeNull());
    expect(screen.getByLabelText("Sleeper username")).toBeTruthy();
    apiMock.teamPayload = {
      ...apiMock.teamPayload,
      state: { ...apiMock.teamPayload.state, userTeam: { ...apiMock.teamPayload.state.userTeam, name: "Newly connected team" } },
    };
    const nextDraft = apiMock.deferDraftState({ draftId: "draft-2", userRosterId: null, userIdentifier: null });
    await openDirectDraftForm();
    await fireEvent.input(screen.getByPlaceholderText("Paste a draft ID"), { target: { value: "draft-2" } });
    await fireEvent.click(screen.getByRole("button", { name: "Load draft" }));
    const nextPayload = createDraftPayloadFixture({ draftId: "draft-2", name: "Next completed draft", leagueId: DEFAULT_LEAGUE_ID });
    nextPayload.state.status = "complete";
    nextDraft.resolve(nextPayload);
    expect(await screen.findByText(/Newly connected team/)).toBeTruthy();
    pendingImport.resolve({
      ...oldPayload,
      summary: {
        source: "fantasypros", season: "2026", week: 1, position: "QB", positions: ["QB"],
        positionResults: [], rowsParsed: 1, matched: 1, unmatched: [], ambiguous: [], appliedAt: "2026-08-20T12:00:00.000Z",
      },
    });
    await pendingImport.promise;
    await tick();
    await waitFor(() => expect(screen.getByText(/Newly connected team/)).toBeTruthy());
  });

  it("does not replace a refreshed roster with a delayed team answer snapshot", async () => {
    const draftLoad = apiMock.deferDraftState({ draftId: "draft-1", userRosterId: null, userIdentifier: null });
    const oldPayload = structuredClone(apiMock.teamPayload);
    const answer = createDeferred<Awaited<ReturnType<typeof apiMock.askTeamManagerRequest>>>();
    apiMock.askTeamManagerRequest.mockImplementation(() => answer.promise);
    render(App);
    await openDirectDraftForm();
    await fireEvent.input(screen.getByPlaceholderText("Paste a draft ID"), { target: { value: "draft-1" } });
    await fireEvent.click(screen.getByRole("button", { name: "Load draft" }));
    const draftPayload = createDraftPayloadFixture({ draftId: "draft-1", name: "Completed Draft", leagueId: DEFAULT_LEAGUE_ID });
    draftPayload.state.status = "complete";
    draftLoad.resolve(draftPayload);
    const textbox = await screen.findByRole("textbox", { name: "Ask Assistant about your team" });
    await fireEvent.input(textbox, { target: { value: "Review my roster" } });
    await fireEvent.click(screen.getByRole("button", { name: "Ask Assistant" }));
    await waitFor(() => expect(apiMock.askTeamManagerRequest).toHaveBeenCalledOnce());
    apiMock.teamPayload = {
      ...apiMock.teamPayload,
      state: { ...apiMock.teamPayload.state, userTeam: { ...apiMock.teamPayload.state.userTeam, name: "Refreshed roster" } },
    };
    await fireEvent.click(screen.getByRole("button", { name: "Refresh team data" }));
    expect(await screen.findByText(/Refreshed roster/)).toBeTruthy();
    answer.resolve({ ...oldPayload, answer: "Roster review complete" });
    expect(await screen.findByText("Roster review complete")).toBeTruthy();
    expect(screen.getByText(/Refreshed roster/)).toBeTruthy();
  });

  beforeAll(() => {
    vi.spyOn(Date, "now").mockReturnValue(new Date("2026-08-20T12:00:00.000Z").getTime());
  });

  afterAll(() => {
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    apiMock.reset();
    apiMock.teamPayload = {
      ...apiMock.teamPayload,
      state: {
        ...apiMock.teamPayload.state,
        league: {
          ...apiMock.teamPayload.state.league,
          id: DEFAULT_LEAGUE_ID,
        },
      },
    };
  });

  it.each(["rankingImportSummary", "seasonProjectionImportSummary", "adpImportSummary"] as const)(
    "keeps preparation blocked by a zero-match %s",
    async (key) => {
      const draftLoad = apiMock.deferDraftState({ draftId: "draft-1", userRosterId: null, userIdentifier: null });
      render(App);
      await openDirectDraftForm();
      await fireEvent.input(screen.getByPlaceholderText("Paste a draft ID"), { target: { value: "draft-1" } });
      await fireEvent.click(screen.getByRole("button", { name: "Load draft" }));
      const payload = createDraftPayloadFixture({ draftId: "draft-1", name: "Draft", leagueId: DEFAULT_LEAGUE_ID });
      for (const summary of [payload.rankingImportSummary, payload.seasonProjectionImportSummary, payload.adpImportSummary]) {
        if (summary) summary.appliedAt = new Date().toISOString();
      }
      payload[key]!.matched = 0;
      draftLoad.resolve(payload);
      expect(await screen.findByText(/No players matched/)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Enter draft room" })).toBeNull();
    },
  );

  it("keeps keyboard focus inside Settings and restores the opener when closed", async () => {
    render(App);

    const opener = screen.getByRole("button", { name: "Open settings" });
    opener.focus();
    await fireEvent.click(opener);

    const dialog = screen.getByRole("dialog", { name: "Application settings" });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    expect((document.querySelector("main") as HTMLElement & { inert: boolean }).inert).toBe(true);

    const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
    )).filter((element) => !element.closest("[hidden]"));
    const first = focusable[0];
    const last = focusable.at(-1);
    expect(first).toBeTruthy();
    expect(last).toBeTruthy();
    last?.focus();
    await fireEvent.keyDown(window, { key: "Tab" });
    expect(document.activeElement).toBe(first);
    await fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);

    await fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Application settings" })).toBeNull());
    expect(document.activeElement).toBe(opener);
  });

  it("says what the app does on home, and leaves that line behind once a draft opens", async () => {
    const line = "Draft and lineup help for Sleeper. The app stores its data on this device; Assistant requests go through your Codex, Claude Code, or Antigravity account.";
    render(App);
    expect(await screen.findByText(line)).toBeTruthy();
    await openDirectDraftForm();
    expect(screen.getByText(line)).toBeTruthy();
    await fireEvent.input(screen.getByPlaceholderText("Paste a draft ID"), { target: { value: "draft-1" } });
    const draftLoad = apiMock.deferDraftState({ draftId: "draft-1", userRosterId: null, userIdentifier: null });
    await fireEvent.click(screen.getByRole("button", { name: "Load draft" }));
    draftLoad.resolve(createDraftPayloadFixture({ draftId: "draft-1", name: "Sleeper Alpha Draft", leagueId: DEFAULT_LEAGUE_ID }));
    await waitFor(() => expect(screen.queryByText(line)).toBeNull());
  });

  it("returns to the connection screen after deleting local data without reloading the page", async () => {
    window.localStorage.setItem("sleeperUsername", "remembered-user");
    window.localStorage.setItem("workspaceMode:league-1", "manage");
    render(App);

    const username = await screen.findByLabelText("Sleeper username");
    await waitFor(() => expect((username as HTMLInputElement).value).toBe("remembered-user"));

    await fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    await fireEvent.click(screen.getByRole("button", { name: /^Local data/ }));
    await fireEvent.click(await screen.findByRole("button", { name: "Delete all local app data" }));
    await fireEvent.input(screen.getByLabelText("Type DELETE to confirm"), {
      target: { value: "DELETE" },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Delete and reset" }));

    await waitFor(() => expect(apiMock.resetLocalData).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Application settings" })).toBeNull());
    expect((screen.getByLabelText("Sleeper username") as HTMLInputElement).value).toBe("");
    expect(window.localStorage.getItem("sleeperUsername")).toBeNull();
    expect(window.localStorage.getItem("workspaceMode:league-1")).toBeNull();
  });

  it("one activation commits state/storage/one EventSource", async () => {
    const draftLoad = apiMock.deferDraftState({
      draftId: "draft-1",
      userRosterId: null,
      userIdentifier: null,
    });

    render(App);

    await openDirectDraftForm();
    await fireEvent.input(screen.getByPlaceholderText("Paste a draft ID"), {
      target: { value: "draft-1" },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Load draft" }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Loading" })).toBeTruthy();
    });
    expect(apiMock.getOpenEventSources()).toHaveLength(0);

    draftLoad.resolve(createDraftPayloadFixture({
      draftId: "draft-1",
      name: "Sleeper Alpha Draft",
      leagueId: DEFAULT_LEAGUE_ID,
    }));

    expect(await screen.findByText("Sleeper Alpha Draft")).toBeTruthy();
    await waitFor(() => expect(apiMock.getOpenEventSources()).toHaveLength(1));
    expect(screen.getByTestId("ask-manager-recommendation").textContent).toContain("Local reference: A.J. Brown");
    expect(window.localStorage.getItem("lastDraftId")).toBe("draft-1");
    expect(window.localStorage.getItem("lastDraftTeamRef")).toBe("slot-3");
    expect(window.localStorage.getItem("lastLeagueId")).toBe(DEFAULT_LEAGUE_ID);
  });

  it("shows the resolved team name and draft slot instead of the Sleeper roster ID", async () => {
    apiMock.settings = { ...apiMock.settings, aiSetupAcknowledged: false };
    apiMock.aiStatus = createDisabledAiStatus();
    const draftLoad = apiMock.deferDraftState({
      draftId: "draft-1",
      userRosterId: null,
      userIdentifier: null,
    });
    const view = render(App);

    await openAndResolveDraft(draftLoad, "draft-1", "Sleeper Alpha Draft");

    const teamStatus = await findTeamStatus(view.container);
    expect(teamStatus?.textContent).toContain("Your Team");
    expect(teamStatus?.textContent).toContain("Slot 3");
    expect(teamStatus?.textContent).not.toContain("Roster 3");
  });

  it("gives draft preparation one primary action and no Setup strip", async () => {
    apiMock.settings = { ...apiMock.settings, aiSetupAcknowledged: false };
    apiMock.aiStatus = createDisabledAiStatus();
    const draftLoad = apiMock.deferDraftState({ draftId: "draft-1", userRosterId: null, userIdentifier: null });
    const view = render(App);

    await openAndResolveDraft(draftLoad, "draft-1", "Sleeper Alpha Draft");

    expect(screen.getByRole("heading", { name: "One step before the draft room" })).toBeTruthy();
    expect(screen.queryByLabelText("Setup progress")).toBeNull();
    const live = view.container.querySelectorAll(".btn-primary:not(:disabled, .is-disabled)");
    expect([...live].map((element) => element.textContent?.trim())).toEqual(["Confirm Assistant settings"]);
  });

  it("keeps Team Manager on Sleeper's active week across refreshes", async () => {
    const draftLoad = apiMock.deferDraftState({
      draftId: "draft-1",
      userRosterId: null,
      userIdentifier: null,
    });
    const view = render(App);

    await openDirectDraftForm();
    await fireEvent.input(screen.getByPlaceholderText("Paste a draft ID"), {
      target: { value: "draft-1" },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Load draft" }));
    const draftPayload = createDraftPayloadFixture({
      draftId: "draft-1",
      name: "Completed Draft",
      leagueId: DEFAULT_LEAGUE_ID,
    });
    draftPayload.state.status = "complete";
    draftLoad.resolve(draftPayload);

    await waitFor(() => expect(apiMock.fetchTeamManagerState).toHaveBeenCalledTimes(1));
    expect(apiMock.fetchTeamManagerState.mock.calls[0]?.[2]).toBe("draft-1");
    expect(apiMock.fetchTeamManagerState.mock.calls[0]?.slice(3)).toEqual([null, null]);

    apiMock.teamPayload = {
      ...apiMock.teamPayload,
      state: { ...apiMock.teamPayload.state, week: 2 },
    };
    await fireEvent.click(await screen.findByRole("button", { name: "Refresh team data" }));

    await waitFor(() => expect(apiMock.fetchTeamManagerState).toHaveBeenCalledTimes(2));
    expect(apiMock.fetchTeamManagerState.mock.calls[1]?.slice(3)).toEqual([null, null]);
    expect(view.container.textContent).toContain("Week 2");
  });

  it("keeps a selected historical week explicit while Sleeper advances", async () => {
    const draftLoad = apiMock.deferDraftState({
      draftId: "draft-1",
      userRosterId: null,
      userIdentifier: null,
    });
    apiMock.teamPayload = {
      ...apiMock.teamPayload,
      state: { ...apiMock.teamPayload.state, week: 2 },
    };
    render(App);

    await openDirectDraftForm();
    await fireEvent.input(screen.getByPlaceholderText("Paste a draft ID"), {
      target: { value: "draft-1" },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Load draft" }));
    const draftPayload = createDraftPayloadFixture({
      draftId: "draft-1",
      name: "Completed Draft",
      leagueId: DEFAULT_LEAGUE_ID,
    });
    draftPayload.state.status = "complete";
    draftLoad.resolve(draftPayload);

    await waitFor(() => expect(apiMock.fetchTeamManagerState).toHaveBeenCalledTimes(1));
    await fireEvent.click(await screen.findByRole("button", { name: "Manage data" }));
    const drawer = screen.getByRole("dialog", { name: "Manage team data" });
    await fireEvent.click(within(drawer).getByRole("button", { name: /^Weekly projections/ }));
    await fireEvent.input(within(drawer).getByLabelText("Week"), { target: { value: "1" } });
    apiMock.teamPayload = {
      ...apiMock.teamPayload,
      weekContext: {
        week: 1,
        matchupId: 1,
        status: "scheduled",
        userRosterId: "roster-1",
        opponentRosterId: "roster-2",
        userTeamName: "My Team",
        opponentTeamName: "Week One Opponent",
        userPoints: null,
        opponentPoints: null,
        userStarters: [],
        opponentStarters: [],
        facts: [],
        limitations: [],
        updatedAt: "2026-08-30T00:00:00.000Z",
      },
    };
    await fireEvent.click(within(drawer).getByRole("button", { name: "Load selected week" }));

    await waitFor(() => expect(apiMock.fetchTeamManagerState).toHaveBeenCalledTimes(2));
    expect(apiMock.fetchTeamManagerState.mock.calls[1]?.slice(3)).toEqual(["2026", 1]);
    expect(await screen.findByText(/^Week 1 · .* vs Week One Opponent · Active Week 2 · PPR$/)).toBeTruthy();
  });

  it("keeps the accepted team and week in the drawer when another week fails", async () => {
    const draftLoad = apiMock.deferDraftState({
      draftId: "draft-1",
      userRosterId: null,
      userIdentifier: null,
    });
    apiMock.teamPayload = {
      ...apiMock.teamPayload,
      state: { ...apiMock.teamPayload.state, week: 2 },
    };
    render(App);

    await openDirectDraftForm();
    await fireEvent.input(screen.getByPlaceholderText("Paste a draft ID"), {
      target: { value: "draft-1" },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Load draft" }));
    const draftPayload = createDraftPayloadFixture({
      draftId: "draft-1",
      name: "Completed Draft",
      leagueId: DEFAULT_LEAGUE_ID,
    });
    draftPayload.state.status = "complete";
    draftLoad.resolve(draftPayload);

    await waitFor(() => expect(apiMock.fetchTeamManagerState).toHaveBeenCalledTimes(1));
    await fireEvent.click(await screen.findByRole("button", { name: "Manage data" }));
    const drawer = screen.getByRole("dialog", { name: "Manage team data" });
    await fireEvent.click(within(drawer).getByRole("button", { name: /^Weekly projections/ }));
    await fireEvent.input(within(drawer).getByLabelText("Week"), { target: { value: "1" } });
    apiMock.fetchTeamManagerState.mockRejectedValueOnce(new Error("Week unavailable"));
    await fireEvent.click(within(drawer).getByRole("button", { name: "Load selected week" }));

    await waitFor(() => expect(apiMock.fetchTeamManagerState).toHaveBeenCalledTimes(2));
    expect(apiMock.fetchTeamManagerState.mock.calls[1]?.slice(3)).toEqual(["2026", 1]);
    expect((await within(drawer).findAllByText(/Week 1 didn't update: Week unavailable/)).length).toBeGreaterThan(0);
    expect(screen.getByRole("dialog", { name: "Manage team data" })).toBeTruthy();
    expect(screen.getByRole("table", { name: "Starting lineup and reserves" })).toBeTruthy();
    expect(screen.queryByText(/^Week 1 ·/)).toBeNull();
  });

  it("does not keep the previous team on screen when switching to another league fails", async () => {
    const firstDraft = apiMock.deferDraftState({ draftId: "draft-1", userRosterId: null, userIdentifier: null });
    render(App);
    await openDirectDraftForm();
    await fireEvent.input(screen.getByPlaceholderText("Paste a draft ID"), { target: { value: "draft-1" } });
    await fireEvent.click(screen.getByRole("button", { name: "Load draft" }));
    const firstPayload = createDraftPayloadFixture({ draftId: "draft-1", name: "Completed Draft", leagueId: DEFAULT_LEAGUE_ID });
    firstPayload.state.status = "complete";
    firstDraft.resolve(firstPayload);
    expect(await screen.findByRole("table", { name: "Starting lineup and reserves" })).toBeTruthy();

    const secondDraft = apiMock.deferDraftState({ draftId: "draft-2", userRosterId: null, userIdentifier: null });
    apiMock.fetchTeamManagerState.mockRejectedValueOnce(new Error("League unavailable"));
    await fireEvent.click(screen.getByTitle("Switch league or draft"));
    await fireEvent.click(screen.getAllByText("Paste a draft ID")[0]!);
    await fireEvent.input(screen.getAllByPlaceholderText("Paste a draft ID")[0]!, { target: { value: "draft-2" } });
    await fireEvent.click(screen.getAllByRole("button", { name: "Load draft" })[0]!);
    const secondPayload = createDraftPayloadFixture({ draftId: "draft-2", name: "Other League Draft", leagueId: "league-b" });
    secondPayload.state.status = "complete";
    secondDraft.resolve(secondPayload);

    await waitFor(() => expect(apiMock.fetchTeamManagerState.mock.calls.at(-1)?.[0]).toBe("league-b"));
    await waitFor(() => expect(screen.queryByRole("table", { name: "Starting lineup and reserves" })).toBeNull());
    expect(screen.queryByRole("button", { name: "Manage data" })).toBeNull();
  });

  it("does not replay a handled market question after Team Manager remounts", async () => {
    const draftLoad = apiMock.deferDraftState({
      draftId: "draft-1",
      userRosterId: null,
      userIdentifier: null,
    });
    apiMock.askTeamManagerRequest.mockImplementation(async () => ({
      ...apiMock.teamPayload,
      answer: "Review the market before making a roster move.",
    }));
    render(App);

    await openDirectDraftForm();
    await fireEvent.input(screen.getByPlaceholderText("Paste a draft ID"), {
      target: { value: "draft-1" },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Load draft" }));
    const draftPayload = createDraftPayloadFixture({
      draftId: "draft-1",
      name: "Completed Draft",
      leagueId: DEFAULT_LEAGUE_ID,
    });
    draftPayload.state.status = "complete";
    draftLoad.resolve(draftPayload);

    apiMock.teamPayload = {
      ...apiMock.teamPayload,
      activitySummary: { ...apiMock.teamPayload.activitySummary, trendingAdds: [{ player: apiMock.teamPayload.state.roster.starters[0]!.player!, count: 3, direction: "add" }] },
    };
    const marketDisclosure = await screen.findByRole("button", { name: /Market activity/ });
    await fireEvent.click(marketDisclosure);
    const marketPanel = marketDisclosure.closest("article");
    if (!marketPanel) throw new Error("Expected market activity panel");
    await fireEvent.click(within(marketPanel).getByRole("button", { name: "Ask Assistant about market activity" }));
    await waitFor(() => expect(apiMock.askTeamManagerRequest).toHaveBeenCalledTimes(1));

    await fireEvent.click(screen.getByTitle("Switch league or draft"));
    await fireEvent.click(within(screen.getByRole("dialog", { name: "Switch league or draft" })).getByRole("button", { name: "View results" }));
    await fireEvent.click(await screen.findByRole("button", { name: "Back to team manager" }));

    await waitFor(() => expect(screen.getByRole("button", { name: /Market activity/ })).toBeTruthy());
    expect(apiMock.askTeamManagerRequest).toHaveBeenCalledTimes(1);
  });

  it("falls back to the assigned draft slot when the team name is unresolved", async () => {
    apiMock.settings = { ...apiMock.settings, aiSetupAcknowledged: false };
    apiMock.aiStatus = createDisabledAiStatus();
    const draftLoad = apiMock.deferDraftState({
      draftId: "draft-1",
      userRosterId: "slot-3",
      userIdentifier: null,
    });
    const view = render(App);

    await openDirectDraftForm();
    await fireEvent.input(screen.getByPlaceholderText("Paste a draft ID"), {
      target: { value: "draft-1" },
    });
    await fireEvent.input(screen.getByPlaceholderText("Optional"), {
      target: { value: "slot-3" },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Load draft" }));
    const payload = createDraftPayloadFixture({
      draftId: "draft-1",
      name: "Sleeper Alpha Draft",
      leagueId: DEFAULT_LEAGUE_ID,
    });
    payload.state.userTeamId = "unresolved-team";
    draftLoad.resolve(payload);

    expect(await screen.findByText("Sleeper Alpha Draft")).toBeTruthy();
    const teamStatus = await findTeamStatus(view.container);
    expect(teamStatus?.textContent).toContain("Draft slot 3");
    expect(teamStatus?.textContent).not.toContain("Your Team");
  });

  it("offers active-draft emergency access without mounting AI features", async () => {
    apiMock.aiStatus = createDisabledAiStatus();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const draftLoad = apiMock.deferDraftState({
      draftId: "draft-1",
      userRosterId: null,
      userIdentifier: null,
    });

    render(App);
    await openAndResolveDraft(draftLoad, "draft-1", "Sleeper Alpha Draft");

    expect(screen.queryByRole("button", { name: "Enter draft room" })).toBeNull();
    expect(screen.queryByTestId("ask-manager-recommendation")).toBeNull();
    await fireEvent.click(screen.getByRole("button", { name: "Open emergency board only" }));

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Emergency board-only mode")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Emergency board-only mode" })));
    expect(screen.queryByTestId("ask-manager-recommendation")).toBeNull();
    expect(screen.queryByTestId("ask-manager-answer")).toBeNull();
    expect(screen.queryByRole("button", { name: "Find player" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Plan" })).toBeNull();
    expect(screen.getByRole("region", { name: "Draft board" })).toBeTruthy();
  });

  it.each([
    ["disabled", createDisabledAiStatus(), "noop"],
    ["unavailable", createUnavailableAiStatus(), "codex-app-server"],
    ["unavailable", { ...createUnavailableAiStatus(), id: "claude-code" as const, label: "Claude Code" }, "claude-code"],
  ] as const)("returns an active draft to preparation when the Assistant becomes %s after entry", async (
    _availability,
    providerStatus,
    providerValue,
  ) => {
    const draftLoad = apiMock.deferDraftState({
      draftId: "draft-1",
      userRosterId: null,
      userIdentifier: null,
    });

    render(App);
    await openAndResolveDraft(draftLoad, "draft-1", "Sleeper Alpha Draft");

    expect(screen.getByTestId("ask-manager-recommendation")).toBeTruthy();
    expect(screen.getByTestId("ask-manager-answer")).toBeTruthy();

    apiMock.aiStatus = providerStatus;
    await fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    const settingsDialog = screen.getByRole("dialog", { name: "Application settings" });
    await fireEvent.change(within(settingsDialog).getByLabelText("Provider"), {
      target: { value: providerValue },
    });
    await fireEvent.click(within(settingsDialog).getByRole("button", { name: "Save settings" }));
    await fireEvent.click(within(settingsDialog).getByRole("button", { name: "Close settings" }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Open emergency board only" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Enter draft room" })).toBeNull();
      expect(screen.queryByTestId("ask-manager-recommendation")).toBeNull();
      expect(screen.queryByTestId("ask-manager-answer")).toBeNull();
    });
  });

  it("returns an active draft to preparation when a failed AI request reveals Codex is unavailable", async () => {
    const draftLoad = apiMock.deferDraftState({
      draftId: "draft-1",
      userRosterId: null,
      userIdentifier: null,
    });
    apiMock.askManagerRequest.mockRejectedValueOnce(new Error("The AI manager is temporarily unavailable."));

    render(App);
    await openAndResolveDraft(draftLoad, "draft-1", "Sleeper Alpha Draft");

    apiMock.aiStatus = createUnavailableAiStatus();
    await fireEvent.click(screen.getByRole("button", { name: "Ask Assistant" }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Open emergency board only" })).toBeTruthy();
      expect(screen.queryByTestId("ask-manager-recommendation")).toBeNull();
      expect(screen.queryByTestId("ask-manager-answer")).toBeNull();
    });
  });

  it("one preference update commits recommendation", async () => {
    const draftLoad = apiMock.deferDraftState({
      draftId: "draft-1",
      userRosterId: null,
      userIdentifier: null,
    });
    const recommendationLoad = apiMock.deferRecommendation({
      draftId: "draft-1",
      userRosterId: "slot-3",
      recommendationPreferences: {
        pinnedPlayerIds: [PIN_PLAYER_ID],
        fadedPlayerIds: [],
        excludedPlayerIds: [],
      },
    });

    render(App);

    await openAndResolveDraft(draftLoad, "draft-1", "Sleeper Alpha Draft");
    expect(screen.getByTestId("ask-manager-recommendation").textContent).toContain("Local reference: A.J. Brown");

    await fireEvent.click(screen.getByRole("button", { name: "Find player" }));
    await fireEvent.click(screen.getByRole("button", { name: "Prioritize De'Von Achane" }));

    expect(window.localStorage.getItem("playerPreferences:draft-1")).toBe(JSON.stringify({
      [PIN_PLAYER_ID]: "pin",
    }));
    expect(
      apiMock.recommendationRequests.find((request) =>
        request.draftId === "draft-1"
        && request.userRosterId === "slot-3"
        && request.recommendationPreferences.pinnedPlayerIds.includes(PIN_PLAYER_ID),
      ),
    ).toBeTruthy();

    recommendationLoad.resolve(createDraftPayloadFixture({
      draftId: "draft-1",
      name: "Sleeper Alpha Draft",
      leagueId: DEFAULT_LEAGUE_ID,
      recommendationPreferences: {
        pinnedPlayerIds: [PIN_PLAYER_ID],
        fadedPlayerIds: [],
        excludedPlayerIds: [],
      },
    }).recommendation);

    await waitFor(() => {
      expect(screen.getByTestId("ask-manager-recommendation").textContent).toContain("Local reference: De'Von Achane");
    });
  });

  it("latest preference update wins and stale recommendation responses do not overwrite it", async () => {
    const draftLoad = apiMock.deferDraftState({
      draftId: "draft-1",
      userRosterId: null,
      userIdentifier: null,
    });
    const pinnedRecommendation = apiMock.deferRecommendation({
      draftId: "draft-1",
      userRosterId: "slot-3",
      recommendationPreferences: {
        pinnedPlayerIds: [PIN_PLAYER_ID],
        fadedPlayerIds: [],
        excludedPlayerIds: [],
      },
    });
    const fadedRecommendation = apiMock.deferRecommendation({
      draftId: "draft-1",
      userRosterId: "slot-3",
      recommendationPreferences: {
        pinnedPlayerIds: [],
        fadedPlayerIds: [PIN_PLAYER_ID],
        excludedPlayerIds: [],
      },
    });

    render(App);

    await openAndResolveDraft(draftLoad, "draft-1", "Sleeper Alpha Draft");
    expect(screen.getByTestId("ask-manager-recommendation").textContent).toContain("Local reference: A.J. Brown");

    await fireEvent.click(screen.getByRole("button", { name: "Find player" }));
    await fireEvent.click(screen.getByRole("button", { name: "Prioritize De'Von Achane" }));
    await fireEvent.click(screen.getByRole("button", { name: "Deprioritize De'Von Achane" }));

    fadedRecommendation.resolve(createDraftPayloadFixture({
      draftId: "draft-1",
      name: "Sleeper Alpha Draft",
      leagueId: DEFAULT_LEAGUE_ID,
      recommendationPreferences: {
        pinnedPlayerIds: [],
        fadedPlayerIds: [PIN_PLAYER_ID],
        excludedPlayerIds: [],
      },
    }).recommendation);

    await waitFor(() => {
      expect(screen.getByTestId("ask-manager-recommendation").textContent).toContain("Local reference: A.J. Brown");
    });

    pinnedRecommendation.resolve(createDraftPayloadFixture({
      draftId: "draft-1",
      name: "Sleeper Alpha Draft",
      leagueId: DEFAULT_LEAGUE_ID,
      recommendationPreferences: {
        pinnedPlayerIds: [PIN_PLAYER_ID],
        fadedPlayerIds: [],
        excludedPlayerIds: [],
      },
    }).recommendation);

    await pinnedRecommendation.promise;
    await settle();
    expect(screen.getByTestId("ask-manager-recommendation").textContent).not.toContain("Local reference: De'Von Achane");
    expect(window.localStorage.getItem("playerPreferences:draft-1")).toBe(JSON.stringify({
      [PIN_PLAYER_ID]: "fade",
    }));
  });

  it("stale prior-draft recommendation responses do not overwrite the next active draft", async () => {
    const firstDraft = apiMock.deferDraftState({
      draftId: "draft-1",
      userRosterId: null,
      userIdentifier: null,
    });
    const secondDraft = apiMock.deferDraftState({
      draftId: "draft-2",
      userRosterId: null,
      userIdentifier: null,
    });
    const pinnedRecommendation = apiMock.deferRecommendation({
      draftId: "draft-1",
      userRosterId: "slot-3",
      recommendationPreferences: {
        pinnedPlayerIds: [PIN_PLAYER_ID],
        fadedPlayerIds: [],
        excludedPlayerIds: [],
      },
    });

    render(App);

    await openAndResolveDraft(firstDraft, "draft-1", "Sleeper Alpha Draft");
    await fireEvent.click(screen.getByRole("button", { name: "Find player" }));
    await fireEvent.click(screen.getByRole("button", { name: "Prioritize De'Von Achane" }));
    await fireEvent.click(screen.getByTitle("Switch league or draft"));
    await fireEvent.click(screen.getAllByText("Paste a draft ID")[0]!);
    await fireEvent.input(screen.getAllByPlaceholderText("Paste a draft ID")[0]!, {
      target: { value: "draft-2" },
    });
    await fireEvent.click(screen.getAllByRole("button", { name: "Load draft" })[0]!);

    secondDraft.resolve(createDraftPayloadFixture({
      draftId: "draft-2",
      name: "Sleeper Beta Draft",
      leagueId: DEFAULT_LEAGUE_ID,
    }));

    expect(await screen.findByText("Sleeper Beta Draft")).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId("ask-manager-recommendation").textContent).toContain("Local reference: A.J. Brown");
    });

    pinnedRecommendation.resolve(createDraftPayloadFixture({
      draftId: "draft-1",
      name: "Sleeper Alpha Draft",
      leagueId: DEFAULT_LEAGUE_ID,
      recommendationPreferences: {
        pinnedPlayerIds: [PIN_PLAYER_ID],
        fadedPlayerIds: [],
        excludedPlayerIds: [],
      },
    }).recommendation);

    await pinnedRecommendation.promise;
    await settle();
    expect(screen.getByText("Sleeper Beta Draft")).toBeTruthy();
    expect(screen.getByTestId("ask-manager-recommendation").textContent).not.toContain("Local reference: De'Von Achane");
    expect(apiMock.getOpenEventSources()).toHaveLength(1);
    expect(apiMock.getOpenEventSources()[0]?.draftId).toBe("draft-2");
  });

  it("finding leagues from the switcher keeps the active draft stream alive", async () => {
    const draftLoad = apiMock.deferDraftState({
      draftId: "draft-1",
      userRosterId: null,
      userIdentifier: null,
    });
    const connectLookup = createDeferred<ConnectPayload>();
    apiMock.fetchSleeperConnect.mockImplementationOnce(async () => await connectLookup.promise);

    render(App);

    await openAndResolveDraft(draftLoad, "draft-1", "Sleeper Alpha Draft");
    const activeSource = apiMock.getOpenEventSources()[0]!;

    await openDraftSwitcher();
    await fireEvent.input(screen.getByPlaceholderText("e.g. gridiron_gary"), {
      target: { value: "manager-one" },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Find leagues" }));

    await waitFor(() => {
      expect(apiMock.fetchSleeperConnect).toHaveBeenCalledTimes(1);
    });
    expect(activeSource.closeCalls).toBe(0);
    expect(apiMock.getOpenEventSources()).toHaveLength(1);

    connectLookup.resolve(createConnectPayloadFixture());

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Open draft room" })).toBeTruthy();
    });

    await closeDraftSwitcher();

    expect(screen.getByText("Sleeper Alpha Draft")).toBeTruthy();
    expect(activeSource.closeCalls).toBe(0);
    expect(apiMock.getOpenEventSources()).toHaveLength(1);

    activeSource.emit("snapshot", createDraftPayloadFixture({
      draftId: "draft-1",
      name: "Sleeper Alpha Draft",
      leagueId: DEFAULT_LEAGUE_ID,
      recommendationPreferences: {
        pinnedPlayerIds: [PIN_PLAYER_ID],
        fadedPlayerIds: [],
        excludedPlayerIds: [],
      },
    }));

    await waitFor(() => {
      expect(screen.getByTestId("ask-manager-recommendation").textContent).toContain("Local reference: De'Von Achane");
    });
  });

  it("a rejected league lookup from the switcher keeps the active draft stream alive", async () => {
    const draftLoad = apiMock.deferDraftState({
      draftId: "draft-1",
      userRosterId: null,
      userIdentifier: null,
    });
    const connectLookup = createDeferred<ConnectPayload>();
    apiMock.fetchSleeperConnect.mockImplementationOnce(async () => await connectLookup.promise);

    render(App);

    await openAndResolveDraft(draftLoad, "draft-1", "Sleeper Alpha Draft");
    const activeSource = apiMock.getOpenEventSources()[0]!;

    await openDraftSwitcher();
    await fireEvent.input(screen.getByPlaceholderText("e.g. gridiron_gary"), {
      target: { value: "manager-one" },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Find leagues" }));

    await waitFor(() => {
      expect(apiMock.fetchSleeperConnect).toHaveBeenCalledTimes(1);
    });
    expect(activeSource.closeCalls).toBe(0);
    expect(apiMock.getOpenEventSources()).toHaveLength(1);

    connectLookup.reject(new Error("Lookup unavailable"));

    expect(await screen.findByText("Lookup unavailable")).toBeTruthy();
    await closeDraftSwitcher();

    expect(screen.getByText("Sleeper Alpha Draft")).toBeTruthy();
    expect(activeSource.closeCalls).toBe(0);
    expect(apiMock.getOpenEventSources()).toHaveLength(1);

    activeSource.emit("snapshot", createDraftPayloadFixture({
      draftId: "draft-1",
      name: "Sleeper Alpha Draft",
      leagueId: DEFAULT_LEAGUE_ID,
      recommendationPreferences: {
        pinnedPlayerIds: [PIN_PLAYER_ID],
        fadedPlayerIds: [],
        excludedPlayerIds: [],
      },
    }));

    await waitFor(() => {
      expect(screen.getByTestId("ask-manager-recommendation").textContent).toContain("Local reference: De'Von Achane");
    });
  });

  it("opening a different draft after league lookup closes the prior stream once and replaces it", async () => {
    const firstDraft = apiMock.deferDraftState({
      draftId: "draft-1",
      userRosterId: null,
      userIdentifier: null,
    });
    const nextDraft = createDeferred<ReturnType<typeof createDraftPayloadFixture>>();
    apiMock.fetchSleeperConnect.mockResolvedValueOnce(createConnectPayloadFixture());

    render(App);

    await openAndResolveDraft(firstDraft, "draft-1", "Sleeper Alpha Draft");
    apiMock.fetchDraftState.mockImplementationOnce(async () => await nextDraft.promise);
    const firstSource = apiMock.getOpenEventSources()[0]!;

    await openDraftSwitcher();
    await fireEvent.input(screen.getByPlaceholderText("e.g. gridiron_gary"), {
      target: { value: "manager-one" },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Find leagues" }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Open draft room" })).toBeTruthy();
    });
    expect(firstSource.closeCalls).toBe(0);
    expect(apiMock.getOpenEventSources()).toHaveLength(1);

    await fireEvent.click(screen.getByRole("button", { name: "Open draft room" }));

    await waitFor(() => {
      expect(apiMock.fetchDraftState).toHaveBeenCalledWith("draft-lookup", "slot-3", null);
    });
    expect(firstSource.closeCalls).toBe(1);

    nextDraft.resolve(createDraftPayloadFixture({
      draftId: "draft-lookup",
      name: "Lookup Draft",
      leagueId: DEFAULT_LEAGUE_ID,
    }));

    expect(await screen.findByText("Lookup Draft")).toBeTruthy();
    await waitFor(() => {
      expect(apiMock.getOpenEventSources()).toHaveLength(1);
    });
    expect(apiMock.getOpenEventSources()[0]?.draftId).toBe("draft-lookup");
    expect(firstSource.closeCalls).toBe(1);
  });

  it("exactly one EventSource and teardown closes", async () => {
    const firstDraft = apiMock.deferDraftState({
      draftId: "draft-1",
      userRosterId: null,
      userIdentifier: null,
    });
    const secondDraft = apiMock.deferDraftState({
      draftId: "draft-2",
      userRosterId: null,
      userIdentifier: null,
    });

    const view = render(App);

    await openAndResolveDraft(firstDraft, "draft-1", "Sleeper Alpha Draft");
    const firstSource = apiMock.getOpenEventSources()[0]!;

    firstSource.emit("stream-error", {
      message: "Temporary upstream issue",
      consecutiveFailures: 2,
      nextRetryMs: 5_000,
    });
    await waitFor(() => {
      expect(screen.getByLabelText("Reconnect draft sync")).toBeTruthy();
      expect(screen.getByLabelText(/Sleeper refresh failed 2 times/)).toBeTruthy();
    });
    await fireEvent.click(screen.getByLabelText("Reconnect draft sync"));
    await waitFor(() => {
      expect(firstSource.closeCalls).toBe(1);
      expect(apiMock.getOpenEventSources()).toHaveLength(1);
      expect(apiMock.eventSources).toHaveLength(2);
    });

    const reconnectSource = apiMock.getOpenEventSources()[0]!;
    reconnectSource.emit("snapshot", createDraftPayloadFixture({
      draftId: "draft-1",
      name: "Sleeper Alpha Draft",
      leagueId: DEFAULT_LEAGUE_ID,
      recommendationPreferences: {
        pinnedPlayerIds: [PIN_PLAYER_ID],
        fadedPlayerIds: [],
        excludedPlayerIds: [],
      },
    }));
    await waitFor(() => {
      expect(screen.getByTestId("ask-manager-recommendation").textContent).toContain("Local reference: De'Von Achane");
    });
    firstSource.emit("snapshot", createDraftPayloadFixture({
      draftId: "draft-1",
      name: "Sleeper Alpha Draft",
      leagueId: DEFAULT_LEAGUE_ID,
    }));
    await waitFor(() => {
      expect(screen.getByTestId("ask-manager-recommendation").textContent).toContain("Local reference: De'Von Achane");
    });

    await fireEvent.click(screen.getByTitle("Switch league or draft"));
    await fireEvent.click(screen.getAllByText("Paste a draft ID")[0]!);
    await fireEvent.input(screen.getAllByPlaceholderText("Paste a draft ID")[0]!, {
      target: { value: "draft-2" },
    });
    await fireEvent.click(screen.getAllByRole("button", { name: "Load draft" })[0]!);

    expect(reconnectSource.closeCalls).toBe(1);

    secondDraft.resolve(createDraftPayloadFixture({
      draftId: "draft-2",
      name: "Sleeper Beta Draft",
      leagueId: DEFAULT_LEAGUE_ID,
    }));

    expect(await screen.findByText("Sleeper Beta Draft")).toBeTruthy();
    await waitFor(() => {
      expect(apiMock.getOpenEventSources()).toHaveLength(1);
    });

    const activeSource = apiMock.getOpenEventSources()[0]!;
    expect(activeSource.draftId).toBe("draft-2");

    view.unmount();
    expect(activeSource.closeCalls).toBe(1);
  });

  it("a stale activation failure does not clear a newer successful draft", async () => {
    const firstDraft = apiMock.deferDraftState({
      draftId: "draft-1",
      userRosterId: null,
      userIdentifier: null,
    });
    const secondDraft = apiMock.deferDraftState({
      draftId: "draft-2",
      userRosterId: null,
      userIdentifier: null,
    });

    render(App);

    await openDirectDraftForm();
    await fireEvent.input(screen.getByPlaceholderText("Paste a draft ID"), {
      target: { value: "draft-1" },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Load draft" }));

    await fireEvent.input(screen.getByPlaceholderText("Paste a draft ID"), {
      target: { value: "draft-2" },
    });
    await fireEvent.submit(getDirectDraftForm());

    secondDraft.resolve(createDraftPayloadFixture({
      draftId: "draft-2",
      name: "Sleeper Beta Draft",
      leagueId: DEFAULT_LEAGUE_ID,
    }));

    expect(await screen.findByText("Sleeper Beta Draft")).toBeTruthy();

    firstDraft.reject(new Error("Draft 1 unavailable"));

    await waitFor(() => {
      expect(screen.getByText("Sleeper Beta Draft")).toBeTruthy();
      expect(screen.queryByText("Draft 1 unavailable")).toBeNull();
    });
    expect(window.localStorage.getItem("lastDraftId")).toBe("draft-2");
    expect(apiMock.getOpenEventSources()).toHaveLength(1);
    expect(apiMock.getOpenEventSources()[0]?.draftId).toBe("draft-2");
  });

  it("a stale activation completion does not clear loading while a newer draft is still pending", async () => {
    const firstDraft = apiMock.deferDraftState({
      draftId: "draft-1",
      userRosterId: null,
      userIdentifier: null,
    });
    const secondDraft = apiMock.deferDraftState({
      draftId: "draft-2",
      userRosterId: null,
      userIdentifier: null,
    });

    render(App);

    await openDirectDraftForm();
    await fireEvent.input(screen.getByPlaceholderText("Paste a draft ID"), {
      target: { value: "draft-1" },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Load draft" }));

    await fireEvent.input(screen.getByPlaceholderText("Paste a draft ID"), {
      target: { value: "draft-2" },
    });
    await fireEvent.submit(getDirectDraftForm());

    firstDraft.reject(new Error("Draft 1 unavailable"));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Loading" })).toBeTruthy();
      expect(screen.queryByText("Draft 1 unavailable")).toBeNull();
    });

    secondDraft.resolve(createDraftPayloadFixture({
      draftId: "draft-2",
      name: "Sleeper Beta Draft",
      leagueId: DEFAULT_LEAGUE_ID,
    }));

    expect(await screen.findByText("Sleeper Beta Draft")).toBeTruthy();
  });

  it("a stale rankings import response does not overwrite the next active draft", async () => {
    apiMock.settings = { ...apiMock.settings, aiSetupAcknowledged: false };
    apiMock.aiStatus = createDisabledAiStatus();

    const importPayload = createDeferred<Awaited<ReturnType<typeof apiMock.importRankingsRequest>>>();
    apiMock.importRankingsRequest.mockImplementationOnce(async () => await importPayload.promise);

    const firstDraft = apiMock.deferDraftState({
      draftId: "draft-1",
      userRosterId: null,
      userIdentifier: null,
    });
    const secondDraft = apiMock.deferDraftState({
      draftId: "draft-2",
      userRosterId: null,
      userIdentifier: null,
    });

    const view = render(App);

    await openAndResolveDraft(firstDraft, "draft-1", "Sleeper Alpha Draft");
    await fireEvent.click(screen.getByRole("button", { name: /^PPR ECR/ }));
    await uploadDraftDataCsv(view.container, 0, "rankings.csv", "name,team\nPlayer,ABC");

    await fireEvent.click(screen.getByTitle("Switch league or draft"));
    await fireEvent.click(screen.getAllByText("Paste a draft ID")[0]!);
    await fireEvent.input(screen.getAllByPlaceholderText("Paste a draft ID")[0]!, {
      target: { value: "draft-2" },
    });
    await fireEvent.click(screen.getAllByRole("button", { name: "Load draft" })[0]!);

    secondDraft.resolve(createDraftPayloadFixture({
      draftId: "draft-2",
      name: "Sleeper Beta Draft",
      leagueId: DEFAULT_LEAGUE_ID,
    }));

    expect(await screen.findByText("Sleeper Beta Draft")).toBeTruthy();

    const staleImportPayload = createDraftPayloadFixture({
      draftId: "draft-1",
      name: "Sleeper Alpha Draft",
      leagueId: DEFAULT_LEAGUE_ID,
    });
    importPayload.resolve({
      ...staleImportPayload,
      summary: staleImportPayload.rankingImportSummary!,
    });

    await importPayload.promise;
    await settle();
    expect(screen.getByText("Sleeper Beta Draft")).toBeTruthy();
    expect(screen.queryByText("Sleeper Alpha Draft")).toBeNull();
  });

  it("rankings import then clear overlap leaves no stuck busy flag and the stale import cannot win", async () => {
    apiMock.settings = { ...apiMock.settings, aiSetupAcknowledged: false };
    apiMock.aiStatus = createDisabledAiStatus();

    const importPayload = createDeferred<Awaited<ReturnType<typeof apiMock.importRankingsRequest>>>();
    const clearPayload = createDeferred<ReturnType<typeof createDraftPayloadFixture>>();
    apiMock.importRankingsRequest.mockImplementationOnce(async () => await importPayload.promise);
    apiMock.clearRankingsRequest.mockImplementationOnce(async () => await clearPayload.promise);

    const draftLoad = apiMock.deferDraftState({
      draftId: "draft-1",
      userRosterId: null,
      userIdentifier: null,
    });

    const view = render(App);

    await openDirectDraftForm();
    await fireEvent.input(screen.getByPlaceholderText("Paste a draft ID"), {
      target: { value: "draft-1" },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Load draft" }));
    const initialPayload = createDraftPayloadFixture({
      draftId: "draft-1",
      name: "Sleeper Alpha Draft",
      leagueId: DEFAULT_LEAGUE_ID,
    });
    draftLoad.resolve({
      ...initialPayload,
      seasonProjectionImportSummary: null,
      adpImportSummary: null,
    });
    expect(await screen.findByText("Sleeper Alpha Draft")).toBeTruthy();
    await waitFor(() => {
      expect(view.container.querySelectorAll('input[type="file"]').length).toBeGreaterThan(0);
    });
    await fireEvent.click(screen.getByRole("button", { name: /^PPR ECR/ }));
    await uploadDraftDataCsv(view.container, 0, "rankings.csv", "name,team\nPlayer,ABC");

    await waitFor(() => {
      expect(apiMock.importRankingsRequest).toHaveBeenCalledTimes(1);
    });

    await fireEvent.click(screen.getByRole("button", { name: "Clear PPR ECR" }));

    const clearedPayload = createDraftPayloadFixture({
      draftId: "draft-1",
      name: "Sleeper Alpha Draft",
      leagueId: DEFAULT_LEAGUE_ID,
    });
    clearPayload.resolve({
      ...clearedPayload,
      rankingImportSummary: null,
      seasonProjectionImportSummary: null,
      adpImportSummary: null,
    });

    await waitFor(() => {
      expect(screen.getByText("Upload PPR ECR CSV")).toBeTruthy();
      expect(screen.queryAllByText("Importing")).toHaveLength(0);
      expect(screen.queryByRole("button", { name: "Clear PPR ECR" })).toBeNull();
    });

    const staleImportPayload = createDraftPayloadFixture({
      draftId: "draft-1",
      name: "Sleeper Alpha Draft",
      leagueId: DEFAULT_LEAGUE_ID,
    });
    importPayload.resolve({
      ...staleImportPayload,
      summary: staleImportPayload.rankingImportSummary!,
    });

    await waitFor(() => {
      expect(screen.getByText("Upload PPR ECR CSV")).toBeTruthy();
      expect(screen.queryAllByText("Importing")).toHaveLength(0);
      expect(screen.queryByRole("button", { name: "Clear PPR ECR" })).toBeNull();
    });
  });

  it("a stale ask response does not overwrite the next active draft recommendation", async () => {
    apiMock.aiStatus = {
      id: "codex-app-server",
      label: "Codex",
      configured: true,
    };

    const askPayload = createDeferred<{
      answer: string;
      recommendation: ReturnType<typeof createDraftPayloadFixture>["recommendation"];
      strategyProposal: null;
    }>();
    apiMock.askManagerRequest.mockImplementationOnce(async () => await askPayload.promise);

    const firstDraft = apiMock.deferDraftState({
      draftId: "draft-1",
      userRosterId: null,
      userIdentifier: null,
    });
    const secondDraft = apiMock.deferDraftState({
      draftId: "draft-2",
      userRosterId: null,
      userIdentifier: null,
    });

    render(App);

    await openAndResolveDraft(firstDraft, "draft-1", "Sleeper Alpha Draft");
    await fireEvent.click(screen.getByRole("button", { name: "Ask Assistant" }));

    await fireEvent.click(screen.getByTitle("Switch league or draft"));
    await fireEvent.click(screen.getAllByText("Paste a draft ID")[0]!);
    await fireEvent.input(screen.getAllByPlaceholderText("Paste a draft ID")[0]!, {
      target: { value: "draft-2" },
    });
    await fireEvent.click(screen.getAllByRole("button", { name: "Load draft" })[0]!);

    secondDraft.resolve(createDraftPayloadFixture({
      draftId: "draft-2",
      name: "Sleeper Beta Draft",
      leagueId: DEFAULT_LEAGUE_ID,
    }));

    expect(await screen.findByText("Sleeper Beta Draft")).toBeTruthy();

    askPayload.resolve({
      answer: "Take Achane.",
      recommendation: createDraftPayloadFixture({
        draftId: "draft-1",
        name: "Sleeper Alpha Draft",
        leagueId: DEFAULT_LEAGUE_ID,
        recommendationPreferences: {
          pinnedPlayerIds: [PIN_PLAYER_ID],
          fadedPlayerIds: [],
          excludedPlayerIds: [],
        },
      }).recommendation,
      strategyProposal: null,
    });

    await waitFor(() => {
      expect(screen.getByText("Sleeper Beta Draft")).toBeTruthy();
      expect(screen.getByTestId("ask-manager-recommendation").textContent).not.toContain("Local reference: De'Von Achane");
      expect(screen.getByTestId("ask-manager-answer").textContent).toBe("");
      expect(screen.getByTestId("ask-manager-error").textContent).toBe("");
    });
  });
});

async function openDirectDraftForm() {
  await fireEvent.click(screen.getByText("Paste a draft ID"));
}

async function openDraftSwitcher() {
  await fireEvent.click(screen.getByTitle("Switch league or draft"));
  await screen.findByRole("dialog", { name: "Switch league or draft" });
}

async function closeDraftSwitcher() {
  await fireEvent.click(screen.getAllByLabelText("Close draft switcher")[0]!);
  await waitFor(() => {
    expect(screen.queryByRole("dialog", { name: "Switch league or draft" })).toBeNull();
  });
}

function getDirectDraftForm(): HTMLFormElement {
  return screen.getByPlaceholderText("Paste a draft ID").closest("form") as HTMLFormElement;
}

function findTeamStatus(container: HTMLElement) {
  return waitFor(() => {
    const element = container.querySelector('[title^="Your team:"]');
    expect(element).toBeTruthy();
    return element;
  });
}

async function openAndResolveDraft(
  deferredDraft: { resolve: (payload: ReturnType<typeof createDraftPayloadFixture>) => void },
  draftId: string,
  name: string,
) {
  await openDirectDraftForm();
  await fireEvent.input(screen.getByPlaceholderText("Paste a draft ID"), {
    target: { value: draftId },
  });
  await fireEvent.click(screen.getByRole("button", { name: "Load draft" }));
  deferredDraft.resolve(createDraftPayloadFixture({
    draftId,
    name,
    leagueId: DEFAULT_LEAGUE_ID,
  }));
  expect(await screen.findByText(name)).toBeTruthy();
}

async function uploadDraftDataCsv(container: HTMLElement, inputIndex: number, fileName: string, contents: string) {
  const fileInputs = Array.from(container.querySelectorAll('input[type="file"]'));
  const input = fileInputs[inputIndex] as HTMLInputElement | undefined;
  if (!input) {
    throw new Error(`No file input found at index ${inputIndex}.`);
  }

  const file = new File([contents], fileName, { type: "text/csv" });
  Object.defineProperty(file, "text", {
    value: async () => contents,
  });
  await fireEvent.change(input, { target: { files: [file] } });
}

function createConnectPayloadFixture(overrides: Partial<ConnectPayload> = {}): ConnectPayload {
  const base: ConnectPayload = {
    user: {
      userId: "user-1",
      username: "manager-one",
      displayName: "Manager One",
    },
    season: "2026",
    leagues: [{
      leagueId: DEFAULT_LEAGUE_ID,
      name: "Fixture League",
      season: "2026",
      status: "in_season",
      totalRosters: 12,
      scoring: "PPR",
      rosterSlots: {
        QB: 1,
        RB: 2,
        WR: 2,
        TE: 1,
        FLEX: 1,
        BN: 6,
      },
      userRosterId: "roster-3",
      recommendedDraftId: "draft-lookup",
      drafts: [{
        draftId: "draft-lookup",
        name: "Fixture Draft",
        status: "pre_draft",
        type: "snake",
        season: "2026",
        teams: 12,
        rounds: 15,
        userDraftSlot: 3,
      }],
    }],
  };

  return {
    ...base,
    ...overrides,
  };
}

function createDisabledAiStatus() {
  return {
    id: "noop" as const,
    label: "No AI provider",
    configured: false,
    availability: "disabled" as const,
  };
}

function createUnavailableAiStatus() {
  return {
    id: "codex-app-server" as const,
    label: "Codex app-server",
    configured: false,
    availability: "unavailable" as const,
    detail: "Codex app-server is unavailable.",
  };
}
