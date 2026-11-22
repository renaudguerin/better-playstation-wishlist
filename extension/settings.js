/**
 * Better Wishlist for PlayStation Store — extension-wide settings.
 *
 * The options page and the wishlist content script are separate extension
 * contexts. Keep each setting in its own storage key so a change in one
 * context cannot accidentally overwrite a newer change to another field.
 */
(function (root, factory) {
  "use strict";

  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) {
    root.BetterPlayStationWishlistSettings = api;
    // Keep a short name available for the content-script integration while
    // retaining the descriptive name for extension pages and tests.
    root.BPWSettings = api;
  }
})(typeof globalThis === "object" ? globalThis : this, function (root) {
  "use strict";

  const STORAGE_KEY = "betterPlayStationWishlist.settings.v1";
  // Older builds stored sale-detail controls under this same prefix. Those
  // keys are intentionally not read, so stale values are ignored on load.
  const STORAGE_KEYS = Object.freeze({
    theme: `${STORAGE_KEY}_theme`,
    detailConcurrency: `${STORAGE_KEY}_detailConcurrency`,
    enrichGameInfo: `${STORAGE_KEY}_enrichGameInfo`,
    enrichGameTitle: `${STORAGE_KEY}_enrichGameTitle`,
  });
  const CACHE_KEYS = Object.freeze({
    saleDetails: "betterPlayStationWishlist.saleDetails.v1",
    catalogDetails: "betterPlayStationWishlist.catalogDetails.v1",
    purgeEpoch: "betterPlayStationWishlist.cachePurgeEpoch.v1",
  });
  const DETAIL_CACHE_PREFIX = "betterPlayStationWishlist.detail.v2|";
  // Diagnostic copy of what Sony reports for the signed-in user's subscriptions (see options page).
  const SUBSCRIPTION_SUMMARY_KEY = "betterPlayStationWishlist.subscriptionSummary.v1";
  const MIN_DETAIL_CONCURRENCY = 1;
  const MAX_DETAIL_CONCURRENCY = 10;
  const DEFAULTS = Object.freeze({
    theme: "system",
    detailConcurrency: 5,
    enrichGameInfo: true,
    enrichGameTitle: true,
  });

  let cached = { ...DEFAULTS };
  const generations = {
    theme: 0,
    detailConcurrency: 0,
    enrichGameInfo: 0,
    enrichGameTitle: 0,
  };

  function isObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function validDetailConcurrency(value) {
    return Number.isInteger(value) && value >= MIN_DETAIL_CONCURRENCY &&
      value <= MAX_DETAIL_CONCURRENCY;
  }

  function validTheme(value) {
    return value === "system" || value === "light" || value === "dark";
  }

  function repair(value) {
    const candidate = isObject(value) ? value : {};
    return {
      theme: validTheme(candidate.theme) ? candidate.theme : DEFAULTS.theme,
      detailConcurrency: validDetailConcurrency(candidate.detailConcurrency)
        ? candidate.detailConcurrency
        : DEFAULTS.detailConcurrency,
      enrichGameInfo: typeof candidate.enrichGameInfo === "boolean"
        ? candidate.enrichGameInfo
        : DEFAULTS.enrichGameInfo,
      enrichGameTitle: typeof candidate.enrichGameTitle === "boolean"
        ? candidate.enrichGameTitle
        : DEFAULTS.enrichGameTitle,
    };
  }

  function decodeStored(result) {
    const source = isObject(result) ? result : {};
    return repair({
      theme: source[STORAGE_KEYS.theme],
      detailConcurrency: source[STORAGE_KEYS.detailConcurrency],
      enrichGameInfo: source[STORAGE_KEYS.enrichGameInfo],
      enrichGameTitle: source[STORAGE_KEYS.enrichGameTitle],
    });
  }

  function getStorage() {
    try {
      return root && root.chrome && root.chrome.storage && root.chrome.storage.local;
    } catch (_error) {
      return null;
    }
  }

  function runtimeFailed() {
    try {
      return Boolean(root && root.chrome && root.chrome.runtime && root.chrome.runtime.lastError);
    } catch (_error) {
      return true;
    }
  }

  function load() {
    return new Promise((resolve) => {
      const storage = getStorage();
      if (!storage || typeof storage.get !== "function") {
        resolve({ ...cached });
        return;
      }

      try {
        const readGenerations = { ...generations };
        storage.get(Object.values(STORAGE_KEYS), (result) => {
          if (runtimeFailed()) {
            resolve({ ...cached });
            return;
          }
          const decoded = decodeStored(result);
          const merged = { ...cached };
          for (const field of Object.keys(STORAGE_KEYS)) {
            if (generations[field] === readGenerations[field]) merged[field] = decoded[field];
          }
          cached = merged;
          resolve({ ...cached });
        });
      } catch (_error) {
        resolve({ ...cached });
      }
    });
  }

  async function update(patch) {
    const previous = await load();
    const candidate = isObject(patch) ? patch : {};
    const next = { ...previous };
    const record = {};

    if (Object.hasOwn(candidate, "theme") && validTheme(candidate.theme)) {
      next.theme = candidate.theme;
      record[STORAGE_KEYS.theme] = next.theme;
    }
    if (Object.hasOwn(candidate, "detailConcurrency") &&
        validDetailConcurrency(candidate.detailConcurrency)) {
      next.detailConcurrency = candidate.detailConcurrency;
      record[STORAGE_KEYS.detailConcurrency] = next.detailConcurrency;
    }
    if (Object.hasOwn(candidate, "enrichGameInfo") &&
        typeof candidate.enrichGameInfo === "boolean") {
      next.enrichGameInfo = candidate.enrichGameInfo;
      record[STORAGE_KEYS.enrichGameInfo] = next.enrichGameInfo;
    }
    if (Object.hasOwn(candidate, "enrichGameTitle") &&
        typeof candidate.enrichGameTitle === "boolean") {
      next.enrichGameTitle = candidate.enrichGameTitle;
      record[STORAGE_KEYS.enrichGameTitle] = next.enrichGameTitle;
    }

    if (Object.keys(record).length === 0) return previous;
    const storage = getStorage();
    if (!storage || typeof storage.set !== "function") return previous;
    const writeGenerations = { ...generations };

    return new Promise((resolve) => {
      try {
        storage.set(record, () => {
          if (runtimeFailed()) {
            resolve({ ...cached });
            return;
          }
          const committed = { ...cached };
          for (const field of Object.keys(STORAGE_KEYS)) {
            if (Object.hasOwn(record, STORAGE_KEYS[field]) &&
                generations[field] === writeGenerations[field]) {
              committed[field] = next[field];
            }
          }
          cached = committed;
          resolve({ ...cached });
        });
      } catch (_error) {
        resolve(previous);
      }
    });
  }

  function purgeDetailCaches() {
    const storage = getStorage();
    if (!storage || typeof storage.get !== "function" || typeof storage.set !== "function" ||
        typeof storage.remove !== "function") return Promise.resolve(false);

    return new Promise((resolve) => {
      try {
        storage.get(null, (stored) => {
          if (runtimeFailed()) { resolve(false); return; }
          const previous = stored?.[CACHE_KEYS.purgeEpoch];
          const now = Date.now();
          const purgedAt = Math.max(Number.isSafeInteger(now) && now >= 0 ? now : 0,
            Number.isSafeInteger(previous) && previous >= 0 ? Math.min(previous + 1, Number.MAX_SAFE_INTEGER) : 0);
          const tombstone = () => ({ version: 1, records: {}, purgedAt });
          const record = {
            [CACHE_KEYS.saleDetails]: tombstone(),
            [CACHE_KEYS.catalogDetails]: tombstone(),
            [CACHE_KEYS.purgeEpoch]: purgedAt,
          };
          try {
            storage.set(record, () => {
              if (runtimeFailed()) { resolve(false); return; }
              const keys = Object.keys(stored || {}).filter((key) => key.startsWith(DETAIL_CACHE_PREFIX));
              if (keys.length === 0) { resolve(true); return; }
              try { storage.remove(keys, () => resolve(!runtimeFailed())); }
              catch (_error) { resolve(false); }
            });
          } catch (_error) { resolve(false); }
        });
      } catch (_error) {
        resolve(false);
      }
    });
  }

  function subscribe(listener) {
    let changes;
    try {
      changes = root && root.chrome && root.chrome.storage && root.chrome.storage.onChanged;
    } catch (_error) {
      changes = null;
    }
    if (typeof listener !== "function" || !changes || typeof changes.addListener !== "function") {
      return () => {};
    }

    const onChanged = (entries, areaName) => {
      if (areaName !== "local" || !isObject(entries)) return;
      let changed = false;
      const next = { ...cached };

      if (entries[STORAGE_KEYS.theme]) {
        const value = entries[STORAGE_KEYS.theme].newValue;
        next.theme = validTheme(value) ? value : DEFAULTS.theme;
        generations.theme++;
        changed = true;
      }
      if (entries[STORAGE_KEYS.detailConcurrency]) {
        const value = entries[STORAGE_KEYS.detailConcurrency].newValue;
        next.detailConcurrency = validDetailConcurrency(value)
          ? value
          : DEFAULTS.detailConcurrency;
        generations.detailConcurrency++;
        changed = true;
      }
      if (entries[STORAGE_KEYS.enrichGameInfo]) {
        const value = entries[STORAGE_KEYS.enrichGameInfo].newValue;
        next.enrichGameInfo = typeof value === "boolean"
          ? value
          : DEFAULTS.enrichGameInfo;
        generations.enrichGameInfo++;
        changed = true;
      }
      if (entries[STORAGE_KEYS.enrichGameTitle]) {
        const value = entries[STORAGE_KEYS.enrichGameTitle].newValue;
        next.enrichGameTitle = typeof value === "boolean"
          ? value
          : DEFAULTS.enrichGameTitle;
        generations.enrichGameTitle++;
        changed = true;
      }
      if (!changed) return;
      cached = next;
      listener({ ...cached });
    };

    try {
      changes.addListener(onChanged);
    } catch (_error) {
      return () => {};
    }
    return () => {
      try {
        if (typeof changes.removeListener === "function") changes.removeListener(onChanged);
      } catch (_error) { /* extension context may already be unavailable */ }
    };
  }

  return Object.freeze({
    STORAGE_KEY,
    STORAGE_KEYS,
    CACHE_KEYS,
    DETAIL_CACHE_PREFIX,
    SUBSCRIPTION_SUMMARY_KEY,
    DEFAULTS,
    MIN_DETAIL_CONCURRENCY,
    MAX_DETAIL_CONCURRENCY,
    repair,
    load,
    update,
    purgeDetailCaches,
    subscribe,
  });
});
