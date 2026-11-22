/** Better Wishlist for PlayStation Store — Options */
(function () {
  "use strict";

  const settings = globalThis.BetterPlayStationWishlistSettings || globalThis.BPWSettings;
  const theme = document.getElementById("theme");
  const detailConcurrency = document.getElementById("detail-concurrency");
  const enrichGameInfo = document.getElementById("enrich-game-info");
  const enrichGameTitle = document.getElementById("enrich-game-title");
  const purgeButton = document.getElementById("purge-detail-cache");
  const cacheStatus = document.getElementById("cache-status");
  const status = document.getElementById("save-status");
  const version = document.getElementById("extension-version");
  let committedSettings = null;

  function validDetailConcurrency(value) {
    return Number.isInteger(value) &&
      value >= settings.MIN_DETAIL_CONCURRENCY &&
      value <= settings.MAX_DETAIL_CONCURRENCY;
  }

  function render(value) {
    const repaired = settings.repair(value);
    committedSettings = repaired;
    theme.value = repaired.theme;
    document.documentElement.dataset.bpwTheme = repaired.theme;
    detailConcurrency.value = String(repaired.detailConcurrency);
    enrichGameInfo.checked = repaired.enrichGameInfo;
    enrichGameTitle.checked = repaired.enrichGameTitle;
  }

  async function save(patch) {
    status.textContent = "";
    try {
      const committed = settings.repair(await settings.update(patch));
      render(committed);
      const saved = Object.entries(patch).every(([field, requested]) =>
        committed[field] === requested);
      status.textContent = saved
        ? "Saved"
        : "Could not save. Your previous setting is still in use.";
    } catch (_error) {
      if (committedSettings) render(committedSettings);
      status.textContent = "Could not save. Your previous setting is still in use.";
    }
  }

  if (!settings) {
    theme.disabled = true;
    detailConcurrency.disabled = true;
    enrichGameInfo.disabled = true;
    enrichGameTitle.disabled = true;
    purgeButton.disabled = true;
    status.textContent = "Settings are unavailable in this extension context.";
    return;
  }

  theme.addEventListener("change", () => save({ theme: theme.value }));
  detailConcurrency.addEventListener("change", () => {
    const value = Number(detailConcurrency.value);
    if (!validDetailConcurrency(value)) {
      if (committedSettings) render(committedSettings);
      status.textContent = `Enter a whole number from ${settings.MIN_DETAIL_CONCURRENCY} to ${settings.MAX_DETAIL_CONCURRENCY}.`;
      return;
    }
    save({ detailConcurrency: value });
  });
  enrichGameInfo.addEventListener("change", () => {
    save({ enrichGameInfo: enrichGameInfo.checked });
  });
  enrichGameTitle.addEventListener("change", () => {
    save({ enrichGameTitle: enrichGameTitle.checked });
  });

  purgeButton.addEventListener("click", async () => {
    cacheStatus.textContent = "";
    purgeButton.disabled = true;
    try {
      const purged = await settings.purgeDetailCaches();
      cacheStatus.textContent = purged
        ? "Cached product data purged. Settings and safety-stop state were unchanged."
        : "Could not purge cached product data. Settings and safety-stop state were unchanged.";
    } catch (_error) {
      cacheStatus.textContent = "Could not purge cached product data. Settings and safety-stop state were unchanged.";
    } finally {
      purgeButton.disabled = false;
    }
  });

  settings.subscribe(render);
  settings.load().then(render).catch(() => {
    if (committedSettings) render(committedSettings);
    status.textContent = "Could not load settings. Your previous setting is still in use.";
  });

  // Diagnostic: one compact line of what Sony reports, captured by the wishlist page.
  const debugLine = document.getElementById("subscription-debug");
  const copyDebug = document.getElementById("copy-subscription-debug");
  const debugStatus = document.getElementById("debug-status");
  const emptyDebug = "Open your wishlist once to capture it.";

  function isPlainRecord(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
  }

  function safeDiagnosticField(value) {
    if (value === null || value === undefined) return "-";
    if (typeof value !== "string" || value.length > 64 || /[\u0000-\u001f\u007f]/.test(value)) {
      return null;
    }
    return value;
  }

  function formatCapturedAt(value) {
    if (value === null || value === undefined) return "-";
    if (!Number.isSafeInteger(value) || value < 0 || value > 8640000000000000) return null;
    try {
      return new Date(value).toISOString();
    } catch {
      return null;
    }
  }

  function formatSubscriptionSummary(record) {
    if (!isPlainRecord(record) || record.version !== 1 || !isPlainRecord(record.summary)) {
      return emptyDebug;
    }
    const summary = record.summary;
    const isMember = summary.isPsPlusMember;
    if ((isMember !== null && typeof isMember !== "boolean")
        || !Array.isArray(summary.subscriptions)
        || summary.subscriptions.length > 12) {
      return emptyDebug;
    }
    const captured = formatCapturedAt(record.capturedAt);
    if (captured === null) return emptyDebug;
    const entries = [];
    for (const entry of summary.subscriptions) {
      if (!isPlainRecord(entry)) return emptyDebug;
      const type = entry.type === null || entry.type === undefined || entry.type === ""
        ? "?"
        : safeDiagnosticField(entry.type);
      const status = safeDiagnosticField(entry.status);
      const tier = safeDiagnosticField(entry.tier);
      const duration = safeDiagnosticField(entry.duration);
      const flag = safeDiagnosticField(entry.flag);
      const loyalty = safeDiagnosticField(entry.loyaltyTier);
      if ([type, status, tier, duration, flag, loyalty].some((field) => field === null)) {
        return emptyDebug;
      }
      entries.push([
        type,
        `status=${status}`,
        `tier=${tier}`,
        `duration=${duration}`,
        `flag=${flag}`,
        `loyalty=${loyalty}`,
      ].join(" "));
    }
    return `${entries.join(" | ")} | isPsPlusMember=${isMember === null ? "-" : isMember} | captured ${captured}`;
  }

  function renderSubscriptionDebug(record) {
    debugLine.textContent = formatSubscriptionSummary(record);
    copyDebug.disabled = debugLine.textContent === emptyDebug;
  }

  const summaryKey = settings && settings.SUBSCRIPTION_SUMMARY_KEY;
  renderSubscriptionDebug(null);
  try {
    const chromeApi = globalThis.chrome;
    if (summaryKey && chromeApi && chromeApi.storage && chromeApi.storage.local) {
      chromeApi.storage.local.get([summaryKey], (value) => renderSubscriptionDebug(value && value[summaryKey]));
      chromeApi.storage.onChanged.addListener((changes, area) => {
        if (area === "local" && changes[summaryKey]) renderSubscriptionDebug(changes[summaryKey].newValue);
      });
    }
  } catch (_error) { /* diagnostic is optional */ }
  copyDebug.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(debugLine.textContent);
      debugStatus.textContent = "Copied.";
    } catch (_error) {
      debugStatus.textContent = "Could not copy; select the line and copy it manually.";
    }
  });

  try {
    const manifest = globalThis.chrome && globalThis.chrome.runtime &&
      globalThis.chrome.runtime.getManifest();
    if (manifest && typeof manifest.version === "string") version.textContent = manifest.version;
  } catch (_error) { /* unavailable extension context */ }
})();
