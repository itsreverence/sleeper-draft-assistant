<script lang="ts">
  import type { AiProviderStatus, AppSettings } from "../types";
  import { aiProviderAvailability } from "../types";

  const defaultCodexModel = "gpt-5.6-terra";

  let {
    settings,
    providerStatus,
    isSaving,
    error = "",
    submitLabel = "Save Assistant settings",
    requireCodex = false,
    primary = true,
    externalSubmitId,
    onSave,
  }: {
    settings: AppSettings | null;
    providerStatus: AiProviderStatus | null;
    isSaving: boolean;
    error?: string;
    submitLabel?: string;
    requireCodex?: boolean;
    primary?: boolean;
    externalSubmitId?: string;
    onSave: (settings: AppSettings) => void;
  } = $props();

  let aiProvider: AppSettings["aiProvider"] = $state("noop");
  let codexBin = $state("codex");
  let codexModel = $state(defaultCodexModel);
  let fastResponses = $state(true);
  let webSearch = $state(true);
  let codexTimeoutMs = $state(60000);

  $effect(() => {
    if (!settings) {
      return;
    }

    aiProvider = requireCodex ? "codex-app-server" : settings.aiProvider;
    codexBin = settings.codexBin;
    codexModel = settings.codexModel;
    fastResponses = settings.codexServiceTier === "fast";
    webSearch = settings.codexWebSearch;
    codexTimeoutMs = settings.codexTimeoutMs;
  });

  function submit(event: SubmitEvent) {
    event.preventDefault();
    onSave({
      aiProvider,
      codexBin: codexBin.trim() || "codex",
      codexModel: codexModel.trim() || defaultCodexModel,
      codexServiceTier: fastResponses ? "fast" : "default",
      codexWebSearch: webSearch,
      codexTimeoutMs: Number(codexTimeoutMs),
      claudeBin: settings?.claudeBin ?? "claude",
      claudeModel: settings?.claudeModel ?? "sonnet",
      claudeWebSearch: settings?.claudeWebSearch ?? true,
      claudeTimeoutMs: settings?.claudeTimeoutMs ?? 60000,
      automaticAiAudit: settings?.automaticAiAudit ?? "off",
      aiSetupAcknowledged: true,
    });
  }
</script>

<form class="provider-form" id={externalSubmitId} onsubmit={submit}>
  <!-- "Disabled" is already the status pill and the note under the select. -->
  {#if providerStatus?.detail && aiProviderAvailability(providerStatus) !== "disabled"}
    <p class="form-note">{providerStatus.detail}</p>
  {/if}

  <label class="field">
    <span>Provider</span>
    <select class="input" bind:value={aiProvider}>
      {#if !requireCodex}
        <option value="noop">Disable Assistant</option>
      {/if}
      <option value="codex-app-server">Codex (local)</option>
    </select>
  </label>

  {#if aiProvider === "codex-app-server"}
    <p class="form-note">The Assistant runs on your local Codex CLI. Codex must be installed and signed in on this computer. The app keeps one local Codex session running and reuses conversations until you close it.</p>
    <div class="provider-fields">
      <label class="field">
        <span>Codex command or path</span>
        <input class="input" bind:value={codexBin} type="text" placeholder="codex" />
      </label>
      <label class="field">
        <span>Model</span>
        <input class="input" bind:value={codexModel} type="text" list="codex-model-options" placeholder={defaultCodexModel} />
        <datalist id="codex-model-options">
          <option value="gpt-5.6-luna">Luna - efficient</option>
          <option value="gpt-5.6-terra">Terra - balanced</option>
          <option value="gpt-5.6-sol">Sol - frontier</option>
        </datalist>
      </label>
      <label class="field">
        <span>Response timeout (ms)</span>
        <input class="input" bind:value={codexTimeoutMs} type="number" min="5000" max="300000" step="1000" />
      </label>
    </div>
    <p class="form-note">Terra is the balanced default. Luna uses fewer resources; Sol offers the most capability.</p>
    <label class="fast-mode-control">
      <input bind:checked={fastResponses} type="checkbox" aria-label="Fast responses" />
      <span>
        <strong>Fast responses</strong>
        <small>About 1.5× faster. GPT-5.6 uses 2.5× ChatGPT credits while enabled.</small>
      </span>
    </label>
    <label class="fast-mode-control">
      <input bind:checked={webSearch} type="checkbox" aria-label="Web search" />
      <span>
        <strong>Web search</strong>
        <small>Let the Assistant check recent player news when useful. May increase response time and usage. Saving a change starts fresh conversations.</small>
      </span>
    </label>
  {:else}
    <p class="form-note">Assistant recommendations and questions are disabled.</p>
  {/if}

  {#if error}
    <p class="callout callout-danger">{error}</p>
  {/if}

  {#if !externalSubmitId}
    <button class="btn {primary ? 'btn-primary' : 'btn-secondary'}" type="submit" disabled={isSaving || !settings}>
      {isSaving ? "Saving" : submitLabel}
    </button>
  {/if}
</form>

<style>
  .provider-form,
  .provider-fields {
    display: grid;
    gap: var(--space-3);
  }

  .provider-fields {
    grid-template-columns: minmax(0, 1fr) minmax(160px, 0.55fr) minmax(130px, 0.35fr);
  }

  .form-note {
    color: var(--text-secondary);
    font-size: var(--text-sm);
    line-height: 1.5;
  }

  .fast-mode-control {
    align-items: flex-start;
    background: var(--surface-sunken);
    border: 1px solid var(--border-soft);
    border-radius: var(--radius-md);
    cursor: pointer;
    display: flex;
    gap: var(--space-3);
    padding: var(--space-3);
  }

  .fast-mode-control input {
    margin-top: 0.2rem;
  }

  .fast-mode-control span {
    display: grid;
    gap: var(--space-1);
  }

  .fast-mode-control small {
    color: var(--text-secondary);
    line-height: 1.4;
  }

  .provider-form > .btn {
    justify-self: start;
  }

  @media (max-width: 760px) {
    .provider-fields {
      grid-template-columns: 1fr;
    }

    .provider-form > .btn {
      width: 100%;
    }
  }
</style>
