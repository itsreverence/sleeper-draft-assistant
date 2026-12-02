<script lang="ts">
  import { DEFAULT_ANTIGRAVITY_MODEL, DEFAULT_CLAUDE_MODEL, DEFAULT_CODEX_MODEL, isLiveAiProvider } from "@sleeper-draft-assistant/shared";
  import type { AiProviderStatus, AppSettings } from "../types";
  import { aiProviderAvailability } from "../types";

  let {
    settings,
    providerStatus,
    isSaving,
    error = "",
    submitLabel = "Save Assistant settings",
    requireProvider = false,
    primary = true,
    externalSubmitId,
    onSave,
  }: {
    settings: AppSettings | null;
    providerStatus: AiProviderStatus | null;
    isSaving: boolean;
    error?: string;
    submitLabel?: string;
    requireProvider?: boolean;
    primary?: boolean;
    externalSubmitId?: string;
    onSave: (settings: AppSettings) => void;
  } = $props();

  let aiProvider: AppSettings["aiProvider"] = $state("noop");
  let codexBin = $state("codex");
  let codexModel = $state(DEFAULT_CODEX_MODEL);
  let fastResponses = $state(true);
  let codexWebSearch = $state(true);
  let codexTimeoutMs = $state(60000);
  let claudeBin = $state("claude");
  let claudeModel = $state(DEFAULT_CLAUDE_MODEL);
  let claudeWebSearch = $state(true);
  let claudeTimeoutMs = $state(60000);
  let antigravityBin = $state("agy");
  let antigravityModel = $state(DEFAULT_ANTIGRAVITY_MODEL);
  let antigravityWebSearch = $state(true);
  let antigravityTimeoutMs = $state(60000);

  $effect(() => {
    if (!settings) {
      return;
    }

    // A required Assistant keeps the configured local provider, or offers Codex first.
    aiProvider = requireProvider && !isLiveAiProvider(settings.aiProvider) ? "codex-app-server" : settings.aiProvider;
    codexBin = settings.codexBin;
    codexModel = settings.codexModel;
    fastResponses = settings.codexServiceTier === "fast";
    codexWebSearch = settings.codexWebSearch;
    codexTimeoutMs = settings.codexTimeoutMs;
    claudeBin = settings.claudeBin;
    claudeModel = settings.claudeModel;
    claudeWebSearch = settings.claudeWebSearch;
    claudeTimeoutMs = settings.claudeTimeoutMs;
    antigravityBin = settings.antigravityBin;
    antigravityModel = settings.antigravityModel;
    antigravityWebSearch = settings.antigravityWebSearch;
    antigravityTimeoutMs = settings.antigravityTimeoutMs;
  });

  function submit(event: SubmitEvent) {
    event.preventDefault();
    onSave({
      aiProvider,
      codexBin: codexBin.trim() || "codex",
      codexModel: codexModel.trim() || DEFAULT_CODEX_MODEL,
      codexServiceTier: fastResponses ? "fast" : "default",
      codexWebSearch,
      codexTimeoutMs: Number(codexTimeoutMs),
      claudeBin: claudeBin.trim() || "claude",
      claudeModel: claudeModel.trim() || DEFAULT_CLAUDE_MODEL,
      claudeWebSearch,
      claudeTimeoutMs: Number(claudeTimeoutMs),
      antigravityBin: antigravityBin.trim() || "agy",
      antigravityModel: antigravityModel.trim() || DEFAULT_ANTIGRAVITY_MODEL,
      antigravityWebSearch,
      antigravityTimeoutMs: Number(antigravityTimeoutMs),
      automaticAiAudit: settings?.automaticAiAudit ?? "off",
      aiSetupAcknowledged: true,
    });
  }
</script>

{#snippet webSearchControl(checked: boolean, onchange: (checked: boolean) => void)}
  <label class="fast-mode-control">
    <input {checked} onchange={(event) => onchange(event.currentTarget.checked)} type="checkbox" aria-label="Web search" />
    <span>
      <strong>Web search</strong>
      <small>Let the Assistant check recent player news when useful. May increase response time and usage. Saving a change starts fresh conversations.</small>
    </span>
  </label>
{/snippet}

<form class="provider-form" id={externalSubmitId} onsubmit={submit}>
  <!-- "Disabled" is already the status pill and the note under the select. -->
  {#if providerStatus?.detail && aiProviderAvailability(providerStatus) !== "disabled"}
    <p class="form-note">{providerStatus.detail}</p>
  {/if}

  <label class="field">
    <span>Provider</span>
    <select class="input" bind:value={aiProvider}>
      {#if !requireProvider}
        <option value="noop">Disable Assistant</option>
      {/if}
      <option value="codex-app-server">Codex (local)</option>
      <option value="claude-code">Claude Code (local)</option>
      <option value="antigravity">Antigravity (local)</option>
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
        <input class="input" bind:value={codexModel} type="text" list="codex-model-options" placeholder={DEFAULT_CODEX_MODEL} />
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
    {@render webSearchControl(codexWebSearch, (checked) => (codexWebSearch = checked))}
  {:else if aiProvider === "claude-code"}
    <p class="form-note">The Assistant runs on your unmodified local Claude Code CLI. Install Claude Code and authenticate with <code>ANTHROPIC_API_KEY</code> (pay-as-you-go API billing) or <code>claude auth login</code>. The app never reads or stores your credentials and reuses a local session for each draft or team until you close it.</p>
    <div class="provider-fields">
      <label class="field">
        <span>Claude Code command or path</span>
        <input class="input" bind:value={claudeBin} type="text" placeholder="claude" />
      </label>
      <label class="field">
        <span>Model</span>
        <input class="input" bind:value={claudeModel} type="text" list="claude-model-options" placeholder={DEFAULT_CLAUDE_MODEL} />
        <datalist id="claude-model-options">
          <option value="haiku">Haiku - fast</option>
          <option value="sonnet">Sonnet - balanced</option>
          <option value="opus">Opus - most capable</option>
        </datalist>
      </label>
      <label class="field">
        <span>Response timeout (ms)</span>
        <input class="input" bind:value={claudeTimeoutMs} type="number" min="5000" max="300000" step="1000" />
      </label>
    </div>
    <p class="form-note">Sonnet is the balanced default. Haiku answers fastest; Opus offers the most capability. Usage is billed through your configured Anthropic API key or local Claude Code account under Anthropic's terms.</p>
    {@render webSearchControl(claudeWebSearch, (checked) => (claudeWebSearch = checked))}
  {:else if aiProvider === "antigravity"}
    <p class="form-note">The Assistant runs on your local Antigravity CLI. Install <code>agy</code> and sign in by running <code>agy</code> once, or set <code>GEMINI_API_KEY</code> with <code>modelProvider</code> set to <code>gemini</code> in agy's settings. The app never reads or stores your credentials and reuses a local session for each draft or team until you close it.</p>
    <div class="provider-fields long-model">
      <label class="field">
        <span>agy command or path</span>
        <input class="input" bind:value={antigravityBin} type="text" placeholder="agy" />
      </label>
      <label class="field">
        <span>Model</span>
        <input class="input" bind:value={antigravityModel} type="text" list="antigravity-model-options" placeholder={DEFAULT_ANTIGRAVITY_MODEL} />
        <datalist id="antigravity-model-options">
          <option value="gemini-4-hydrogen-medium">Gemini 4 Hydrogen (Medium)</option>
          <option value="gemini-4-neon-low">Gemini 4 Neon (Low)</option>
          <option value="gemini-4-neon-medium">Gemini 4 Neon (Medium)</option>
          <option value="gemini-4-neon-high">Gemini 4 Neon (High)</option>
        </datalist>
      </label>
      <label class="field">
        <span>Response timeout (ms)</span>
        <input class="input" bind:value={antigravityTimeoutMs} type="number" min="5000" max="300000" step="1000" />
      </label>
    </div>
    <p class="form-note">Gemini 4 Neon (Low) is the default for live-draft speed. Higher reasoning tiers such as Medium or High may need a longer response timeout. Run <code>agy models</code> to see every model your account can use. Usage counts against your Antigravity plan or Gemini API key under Google's terms.</p>
    {@render webSearchControl(antigravityWebSearch, (checked) => (antigravityWebSearch = checked))}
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

  /* Antigravity model names run longer than the other providers' aliases. */
  .provider-fields.long-model {
    grid-template-columns: minmax(0, 0.8fr) minmax(200px, 1fr) minmax(130px, 0.45fr);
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
    .provider-fields,
    .provider-fields.long-model {
      grid-template-columns: 1fr;
    }

    .provider-form > .btn {
      width: 100%;
    }
  }
</style>
