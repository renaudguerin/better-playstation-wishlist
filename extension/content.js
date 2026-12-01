(() => {
  "use strict";

  const core = globalThis.BetterPlayStationWishlistCore;
  const settingsApi = globalThis.BetterPlayStationWishlistSettings;
  if (!core || typeof document !== "object") return;

  const BUILD = typeof chrome === "object" && typeof chrome.runtime?.getManifest === "function"
    ? chrome.runtime.getManifest().version : "development";
  const STORAGE_KEY = "betterPlayStationWishlist.preferences.v1";
  const TOOLBAR_ID = "better-playstation-wishlist";
  const GRID_ID = "better-playstation-wishlist-grid";
  const NATIVE_HIDDEN_CLASS = "bpw-native-hidden";
  const HIDDEN_CLASS = "bpw-hidden";
  const BRIDGE_SOURCE = "better-playstation-wishlist";
  const RECONCILIATION_KEY = "betterPlayStationWishlist.reconciliation.v1";
  const RECOVERY_KEY = "betterPlayStationWishlist.recoveryIds.v1";
  const RECOVERY_SCOPE_KEY = "betterPlayStationWishlist.recoveryScope.v1";
  const STOP_KEY = "betterPlayStationWishlist.mutationStopped.v1";
  const BRIDGE_TIMEOUT_MS = 10000;
  const PRODUCT_DETAIL_TIMEOUT_MS = 30000;
  const BATCH_DELAY_MS = 1200;
  const SALE_DETAILS_KEY = "betterPlayStationWishlist.saleDetails.v1";
  const SALE_DETAILS_MAX_AGE_MS = 24 * 60 * 60 * 1000;
  const CATALOG_DETAILS_KEY = "betterPlayStationWishlist.catalogDetails.v1";
  const CATALOG_DETAILS_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
  const DETAIL_CACHE_PREFIX = settingsApi?.DETAIL_CACHE_PREFIX || "betterPlayStationWishlist.detail.v2|";
  const CACHE_PURGE_EPOCH_KEY = settingsApi?.CACHE_KEYS?.purgeEpoch ||
    "betterPlayStationWishlist.cachePurgeEpoch.v1";
  const SALE_URGENT_MS = 7 * 24 * 60 * 60 * 1000;
  const PRODUCT_DETAIL_OPERATIONS = ["saleDetails", "gameInfo", "gameTitle"];
  const TARGET_STATUSES = new Set([
    "queued", "pending", "success", "failed", "ambiguous", "stop", "cancelled",
  ]);
  const bridgeNonce = [...crypto.getRandomValues(new Uint8Array(16))]
    .map((value) => value.toString(16).padStart(2, "0")).join("");
  const selectedIds = new Set();
  let mounted = null;
  let theme = "system";

  function setTheme(value) {
    theme = value || "system";
    if (mounted?.main) mounted.main.dataset.bpwTheme = theme;
  }
  let scheduled = false;
  let activeDialog = null;
  let mutationInProgress = false;
  let detailGeneration = 0;
  let cacheGeneration = 0;
  let automaticDetailsStarted = false;
  let detailsInFlight = 0;
  let publicDetailStopCode = null;
  // Operations already sent from this document. They outlive a remount because the bridge
  // refuses to repeat them, so a rebuilt view must not request them again.
  const queriedOperationsById = new Map();
  let mutationStopped = (() => {
    try {
      return Boolean(localStorage.getItem(STOP_KEY));
    } catch {
      return true;
    }
  })();

  function readNextData() {
    const source = document.getElementById("__NEXT_DATA__")?.textContent;
    if (!source) throw new Error("Missing Next data element");
    return JSON.parse(source);
  }

  function readPreferences(items) {
    try {
      return core.validatePreferences(JSON.parse(localStorage.getItem(STORAGE_KEY) || "null"), items);
    } catch {
      return core.validatePreferences(null, items);
    }
  }

  function writePreferences(preferences) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
    } catch {
      // Persistence is optional; the live controls still work.
    }
  }

  function storageGetMany(keys) {
    return new Promise((resolve, reject) => {
      if (typeof chrome !== "object" || !chrome.storage?.local) {
        reject(new Error("Extension storage unavailable"));
        return;
      }
      chrome.storage.local.get(keys, (value) => {
        const error = chrome.runtime?.lastError;
        if (error) reject(new Error(error.message));
        else resolve(value || {});
      });
    });
  }

  async function storageGet(key) {
    return (await storageGetMany(key))[key];
  }

  function storageSetMany(record) {
    return new Promise((resolve, reject) => {
      if (typeof chrome !== "object" || !chrome.storage?.local) {
        reject(new Error("Extension storage unavailable"));
        return;
      }
      chrome.storage.local.set(record, () => {
        const error = chrome.runtime?.lastError;
        if (error) reject(new Error(error.message));
        else resolve();
      });
    });
  }

  function storageSet(key, value) {
    return storageSetMany({ [key]: value });
  }

  // Diagnostic only: ask the MAIN-world bridge for the subscription fields Sony's own toolbar already
  // loaded into the page cache (no network request) and keep them for the options page.
  function normalizeSubscriptionSummary(value) {
    const fields = ["type", "status", "tier", "duration", "flag", "loyaltyTier"];
    const validText = (entry) => entry === null || (typeof entry === "string" && entry.length <= 64);
    const valid = value && typeof value === "object" && !Array.isArray(value) &&
      (value.isPsPlusMember === null || typeof value.isPsPlusMember === "boolean") &&
      Array.isArray(value.subscriptions) && value.subscriptions.length <= 12 &&
      value.subscriptions.every((entry) => entry && typeof entry === "object" && !Array.isArray(entry) &&
        fields.every((field) => validText(entry[field])));
    if (!valid) return null;
    return {
      isPsPlusMember: value.isPsPlusMember,
      subscriptions: value.subscriptions.map((entry) =>
        Object.fromEntries(fields.map((field) => [field, entry[field]]))),
    };
  }

  function captureSubscriptionSummary(attempt = 0) {
    const key = settingsApi?.SUBSCRIPTION_SUMMARY_KEY;
    if (!key) return;
    const request = {
      source: BRIDGE_SOURCE, version: 4, direction: "request", nonce: bridgeNonce,
      requestId: crypto.randomUUID(), operation: "read-subscription-summary",
    };
    let settled = false;
    const finish = (summary) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      if (summary) {
        storageSet(key, { version: 1, capturedAt: Date.now(), summary }).catch(() => {});
      } else if (attempt === 0) {
        // Sony's toolbar may not have loaded the profile yet.
        setTimeout(() => captureSubscriptionSummary(1), 5000);
      }
    };
    const onMessage = (event) => {
      const value = event.data;
      // The page also receives its own request message, so only the response may settle the call.
      if (event.source !== window || !value || value.direction !== "response" ||
          value.requestId !== request.requestId ||
          value.nonce !== bridgeNonce || value.source !== BRIDGE_SOURCE || value.version !== 4 ||
          value.operation !== request.operation) return;
      finish(value.status === "success" ? normalizeSubscriptionSummary(value.details) : null);
    };
    const timer = setTimeout(() => finish(null), BRIDGE_TIMEOUT_MS);
    window.addEventListener("message", onMessage);
    window.postMessage(request, location.origin);
  }

  function legacyDetailKey(locale, item) {
    return `${locale}|${item.kind}|${item.id}`;
  }

  function detailRecordKey(locale, item, operation) {
    return `${DETAIL_CACHE_PREFIX}${encodeURIComponent(locale)}|${encodeURIComponent(item.kind)}|` +
      `${encodeURIComponent(item.id)}|${operation}`;
  }

  function legacyRecords(value) {
    return value && typeof value === "object" && !Array.isArray(value) && value.version === 1 &&
      value.records && typeof value.records === "object" && !Array.isArray(value.records)
      ? value.records : {};
  }

  function validRecord(record, snapshot, item, operation, purgeEpoch, now) {
    const maxAge = operation === "saleDetails" ? SALE_DETAILS_MAX_AGE_MS : CATALOG_DETAILS_MAX_AGE_MS;
    return Boolean(record && typeof record === "object" && !Array.isArray(record) &&
      record.version === 2 && record.locale === snapshot.locale && record.kind === item.kind &&
      record.itemId === item.id && record.operation === operation &&
      Number.isSafeInteger(record.fetchedAt) && record.fetchedAt >= 0 &&
      record.fetchedAt <= now + 300000 && now - record.fetchedAt <= maxAge &&
      Number.isSafeInteger(record.requestStartedAt) && record.requestStartedAt >= 0 &&
      core.cacheRecordSurvivesPurge(record, purgeEpoch) &&
      (operation !== "saleDetails" || (record.priceFingerprint === core.priceFingerprint(item) &&
        record.value?.fetchedAt === record.fetchedAt)));
  }

  async function readDetailCaches(snapshot) {
    const details = new Map();
    const catalog = new Map();
    const keys = [SALE_DETAILS_KEY, CATALOG_DETAILS_KEY, CACHE_PURGE_EPOCH_KEY];
    for (const item of snapshot.items) {
      for (const operation of PRODUCT_DETAIL_OPERATIONS) {
        keys.push(detailRecordKey(snapshot.locale, item, operation));
      }
    }
    let stored;
    try { stored = await storageGetMany(keys); } catch { return [details, catalog]; }
    const purgeEpoch = stored[CACHE_PURGE_EPOCH_KEY];
    const saleRecords = legacyRecords(stored[SALE_DETAILS_KEY]);
    const catalogRecords = legacyRecords(stored[CATALOG_DETAILS_KEY]);
    const now = Date.now();

    for (const item of snapshot.items) {
      const key = legacyDetailKey(snapshot.locale, item);
      const sale = stored[detailRecordKey(snapshot.locale, item, "saleDetails")];
      let saleDetail = null;
      if (validRecord(sale, snapshot, item, "saleDetails", purgeEpoch, now)) {
        try { saleDetail = core.validateSaleDetails(sale.value, item, now); } catch { /* use a valid fallback */ }
      }
      const oldSale = saleRecords[key];
      if (!saleDetail && oldSale?.locale === snapshot.locale &&
          Number.isInteger(oldSale.fetchedAt) && oldSale.fetchedAt <= now + 300000 &&
          now - oldSale.fetchedAt <= SALE_DETAILS_MAX_AGE_MS &&
          core.cacheRecordSurvivesPurge(oldSale, purgeEpoch)) {
        try { saleDetail = core.validateSaleDetails(oldSale, item, now); } catch { /* invalid legacy entry */ }
      }
      if (saleDetail) details.set(item.id, saleDetail);

      const oldCatalog = catalogRecords[key];
      let fallback = null;
      if (oldCatalog?.locale === snapshot.locale && core.cacheRecordSurvivesPurge(oldCatalog, purgeEpoch)) {
        try { fallback = core.validateCatalogDetails(oldCatalog, item, now, CATALOG_DETAILS_MAX_AGE_MS); }
        catch { /* invalid legacy entry */ }
      }
      const combined = { itemId: item.id, kind: item.kind };
      for (const operation of ["gameInfo", "gameTitle"]) {
        const record = stored[detailRecordKey(snapshot.locale, item, operation)];
        let value = null;
        let fetchedAt = null;
        if (validRecord(record, snapshot, item, operation, purgeEpoch, now)) {
          try {
            value = operation === "gameInfo" ? core.validateGameInfo(record.value) : core.validateGameTitle(record.value);
            fetchedAt = record.fetchedAt;
          } catch { /* use a valid fallback */ }
        }
        combined[operation] = value || fallback?.[operation] || null;
        combined[`${operation}FetchedAt`] = value ? fetchedAt : fallback?.[`${operation}FetchedAt`] ?? null;
      }
      try { catalog.set(item.id, core.validateCatalogDetails(combined, item, now, CATALOG_DETAILS_MAX_AGE_MS)); }
      catch { /* no valid catalog fields */ }
    }
    return [details, catalog];
  }

  function mergeCatalogDetails(item, current, result) {
    return core.validateCatalogDetails({
      itemId: item.id,
      kind: item.kind,
      gameInfo: result.gameInfo || current?.gameInfo || null,
      gameInfoFetchedAt: result.gameInfo ? result.fetchedAt : current?.gameInfoFetchedAt ?? null,
      gameTitle: result.gameTitle || current?.gameTitle || null,
      gameTitleFetchedAt: result.gameTitle ? result.fetchedAt : current?.gameTitleFetchedAt ?? null,
    }, item, Date.now(), CATALOG_DETAILS_MAX_AGE_MS);
  }

  async function storeProductDetails(snapshot, item, result, expectedCacheGeneration, requestStartedAt) {
    let purgeEpoch;
    try { purgeEpoch = await storageGet(CACHE_PURGE_EPOCH_KEY); } catch { return false; }
    if (expectedCacheGeneration !== cacheGeneration ||
        !core.cacheRecordSurvivesPurge({ requestStartedAt }, purgeEpoch)) return false;
    const records = {};
    for (const operation of PRODUCT_DETAIL_OPERATIONS) {
      const value = result[operation];
      if (!value) continue;
      records[detailRecordKey(snapshot.locale, item, operation)] = {
        version: 2, locale: snapshot.locale, itemId: item.id, kind: item.kind, operation,
        fetchedAt: operation === "saleDetails" ? value.fetchedAt : result.fetchedAt,
        requestStartedAt, ...(operation === "saleDetails" ? { priceFingerprint: value.priceFingerprint } : {}),
        value,
      };
    }
    try { await storageSetMany(records); } catch { /* in-memory display may continue */ }
    try { purgeEpoch = await storageGet(CACHE_PURGE_EPOCH_KEY); } catch { return false; }
    return expectedCacheGeneration === cacheGeneration &&
      core.cacheRecordSurvivesPurge({ requestStartedAt }, purgeEpoch);
  }

  function element(tag, attributes = {}, text = "") {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) {
      if (name === "className") node.className = value;
      else if (name === "htmlFor") node.htmlFor = value;
      else if (value !== null && value !== undefined) node.setAttribute(name, value);
    }
    if (text) node.textContent = text;
    return node;
  }

  function storeUrlFor(item, row) {
    const urls = [...row.querySelectorAll("a[href]")]
      .map((anchor) => anchor.href)
      .filter((href) => core.providerIdFromStoreUrl(href) === item.id);
    if (new Set(urls).size !== 1) throw new Error("Native Store URL mismatch");
    return urls[0];
  }

  function mutationRecords(pairs) {
    return pairs.map(({ item, row }) => ({
      id: item.id, name: item.name, storeUrl: storeUrlFor(item, row),
    }));
  }

  function normalizeJournal(value) {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        (value.operation !== "remove" && value.operation !== "add") ||
        !Array.isArray(value.targets) || value.targets.length < 1) return null;
    const baseTargets = core.createMutationSnapshot(
      value.targets, value.targets.map((target) => target?.id)
    );
    if (value.version === 2 && value.targets.length === 1 &&
        ["pending", "success", "failed", "ambiguous", "stop"].includes(value.status) &&
        (value.code === null || typeof value.code === "string")) {
      return {
        version: 3, operation: value.operation, status: value.status, code: value.code,
        targets: [{ ...baseTargets[0], status: value.status, code: value.code }],
      };
    }
    if (value.version !== 3 || !TARGET_STATUSES.has(value.status) ||
        (value.code !== null && typeof value.code !== "string")) return null;
    const targets = baseTargets.map((target, index) => {
      const source = value.targets[index];
      if (!TARGET_STATUSES.has(source.status) || (source.code !== null && typeof source.code !== "string")) {
        throw new Error("Invalid journal target state");
      }
      return { ...target, status: source.status, code: source.code };
    });
    return { version: 3, operation: value.operation, status: value.status, code: value.code, targets };
  }

  function readReconciliation() {
    try {
      return normalizeJournal(JSON.parse(sessionStorage.getItem(RECONCILIATION_KEY) || "null"));
    } catch {
      return null;
    }
  }

  function hasReconciliation() {
    try {
      return sessionStorage.getItem(RECONCILIATION_KEY) !== null;
    } catch {
      return true;
    }
  }

  function writeReconciliation(record) {
    const normalized = normalizeJournal(record);
    if (!normalized || normalized.version !== 3) throw new Error("Invalid reconciliation journal");
    const serialized = JSON.stringify(normalized);
    sessionStorage.setItem(RECONCILIATION_KEY, serialized);
    if (sessionStorage.getItem(RECONCILIATION_KEY) !== serialized) {
      throw new Error("Reconciliation journal unavailable");
    }
    return normalized;
  }

  function newJournal(operation, targets) {
    return writeReconciliation(core.createMutationJournal(operation, targets));
  }

  function updateJournal(record, index, status, code = null, cancelLater = false) {
    return writeReconciliation(core.updateMutationJournal(record, index, status, code, cancelLater));
  }

  function clearReconciliation() {
    sessionStorage.removeItem(RECONCILIATION_KEY);
  }

  function clearConfirmedRemoval(record) {
    const removed = new Set(record.targets.map((target) => target.id));
    try {
      if (localStorage.getItem(STOP_KEY)) return false;
      for (const key of [RECOVERY_KEY, RECOVERY_SCOPE_KEY]) {
        const raw = sessionStorage.getItem(key);
        if (raw === null) continue; // Older records or interrupted cleanup may lack a key.
        const ids = JSON.parse(raw);
        if (!Array.isArray(ids) || ids.length !== removed.size ||
            new Set(ids).size !== removed.size || ids.some((id) => !removed.has(id))) return false;
      }
      // Keep the journal until both recovery keys are cleared, so interrupted cleanup can resume.
      sessionStorage.removeItem(RECOVERY_KEY);
      sessionStorage.removeItem(RECOVERY_SCOPE_KEY);
      clearReconciliation();
      return true;
    } catch {
      return false;
    }
  }

  function validBridgeResponse(value, request) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const keys = Object.keys(value).sort().join(",");
    return keys === "code,direction,itemId,nonce,operation,requestId,source,status,version" &&
      value.source === BRIDGE_SOURCE && value.version === 1 && value.direction === "response" &&
      value.nonce === bridgeNonce && value.requestId === request.requestId &&
      value.operation === request.operation && ["ack", "success", "failed", "ambiguous", "stop"].includes(value.status) &&
      typeof value.code === "string" && (value.itemId === null || typeof value.itemId === "string");
  }

  function validDetailBridgeResponse(value, request) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const hasDetails = value.status === "success" || value.status === "partial";
    const keys = Object.keys(value).sort().join(",");
    const expectedKeys = hasDetails
      ? "code,details,direction,nonce,operation,requestId,source,status,version"
      : "code,direction,nonce,operation,requestId,source,status,version";
    if (keys !== expectedKeys || value.source !== BRIDGE_SOURCE || value.version !== 4 ||
        value.direction !== "response" || value.nonce !== bridgeNonce ||
        value.requestId !== request.requestId || value.operation !== "fetch-product-details" ||
        !["ack", "success", "partial", "failed", "stop"].includes(value.status) ||
        typeof value.code !== "string") return false;
    return !hasDetails || Boolean(value.details && typeof value.details === "object" && !Array.isArray(value.details) &&
      value.details.itemId === request.itemId);
  }

  function bridgeRequest(operation, itemId) {
    const request = {
      source: BRIDGE_SOURCE, version: 1, direction: "request", nonce: bridgeNonce,
      requestId: crypto.randomUUID(), operation, itemId,
    };
    return new Promise((resolve) => {
      let settled = false;
      let acknowledged = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        window.removeEventListener("message", onMessage);
        resolve(result);
      };
      const onMessage = (event) => {
        if (event.source !== window || !validBridgeResponse(event.data, request)) return;
        if (event.data.status === "ack") acknowledged = true;
        else finish(event.data);
      };
      const timer = setTimeout(() => finish({
        ...request, direction: "response", status: acknowledged ? "ambiguous" : "failed",
        code: acknowledged ? "TIMEOUT" : "BRIDGE_UNAVAILABLE", itemId: null,
      }), BRIDGE_TIMEOUT_MS);
      window.addEventListener("message", onMessage);
      window.postMessage(request, location.origin);
    });
  }

  function detailBridgeRequest(itemId, plan) {
    const request = {
      source: BRIDGE_SOURCE, version: 4, direction: "request", nonce: bridgeNonce,
      requestId: crypto.randomUUID(), operation: "fetch-product-details", itemId,
      includeSaleDetails: plan.includeSaleDetails,
      includeGameInfo: plan.includeGameInfo,
      includeGameTitle: plan.includeGameTitle,
    };
    let requestStartedAt = null;
    const response = new Promise((resolve) => {
      let settled = false;
      let acknowledged = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        window.removeEventListener("message", onMessage);
        resolve(result);
      };
      const onMessage = (event) => {
        if (event.source !== window || !validDetailBridgeResponse(event.data, request)) return;
        if (event.data.status === "ack") acknowledged = true;
        else finish(event.data);
      };
      const timer = setTimeout(() => finish({
        ...request, direction: "response", status: "failed",
        code: acknowledged ? "DETAIL_TIMEOUT" : "BRIDGE_UNAVAILABLE",
      }), PRODUCT_DETAIL_TIMEOUT_MS);
      window.addEventListener("message", onMessage);
      requestStartedAt = Date.now();
      window.postMessage(request, location.origin);
    });
    return { requestStartedAt, response };
  }

  function closeDialog(force = false) {
    if (!activeDialog) return;
    const { dialog, trigger } = activeDialog;
    if (activeDialog.locked && !force) return;
    activeDialog = null;
    if (dialog.open) dialog.close();
    dialog.remove();
    if (trigger?.isConnected) trigger.focus();
  }

  function dialogShell(title, help, trigger) {
    closeDialog(true);
    const dialog = element("dialog", {
      className: "bpw-dialog", role: "dialog", "aria-modal": "true",
      "aria-labelledby": "bpw-dialog-title", "aria-describedby": "bpw-dialog-help",
    });
    dialog.append(
      element("h2", { id: "bpw-dialog-title", className: "bpw-dialog-title", tabindex: "-1", autofocus: "" }, title),
      element("p", { id: "bpw-dialog-help", className: "bpw-dialog-help" }, help)
    );
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      if (!activeDialog?.locked) closeDialog();
    });
    document.body.append(dialog);
    activeDialog = { dialog, trigger };
    return dialog;
  }

  function appendTargets(dialog, targets, copy) {
    const list = element("ul", { className: "bpw-manage-list" });
    for (const target of targets) {
      const entry = element("li", { className: "bpw-manage-item" });
      entry.append(
        element("a", { href: target.storeUrl, target: "_blank", rel: "noopener noreferrer" }, target.name),
        element("span", { className: "bpw-store-label" }, copy.storePage)
      );
      list.append(entry);
    }
    dialog.append(list);
  }

  function appendDialogActions(dialog, copy, primaryLabel, onPrimary) {
    const actions = element("div", { className: "bpw-dialog-actions" });
    const cancel = element("button", { type: "button", className: "bpw-dialog-cancel" }, copy.cancel);
    const primary = element("button", { type: "button", className: "bpw-dialog-primary" }, primaryLabel);
    cancel.addEventListener("click", closeDialog);
    primary.addEventListener("click", onPrimary);
    actions.append(cancel, primary);
    dialog.append(actions);
    return { primary, cancel };
  }

  function revalidateTargets(operation, targets, expectedSignature) {
    if (!mounted || !mounted.toolbar.isConnected || mounted.signature !== expectedSignature) return false;
    const current = new Map(mounted.pairs.map(({ item, row }) => [item.id, { item, row }]));
    return targets.every((target) => {
      const pair = current.get(target.id);
      if (operation === "add") return !pair;
      return pair && pair.row.isConnected && pair.item.name === target.name &&
        storeUrlFor(pair.item, pair.row) === target.storeUrl;
    });
  }

  async function waitForDetailsIdle() {
    const deadline = Date.now() + PRODUCT_DETAIL_TIMEOUT_MS + 2000;
    while (detailsInFlight > 0) {
      if (Date.now() > deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return true;
  }

  async function executeTargets(operation, targets, expectedSignature, copy, dialog, status) {
    const expectedView = mounted;
    const confirmationValid = () => Boolean(
      mounted && mounted === expectedView && dialog.isConnected && activeDialog?.dialog === dialog &&
      !mutationStopped && (operation === "remove" ? !hasReconciliation() : readReconciliation()) &&
      revalidateTargets(operation, targets, expectedSignature)
    );
    if (targets.length < 1 || !confirmationValid()) {
      status.textContent = copy.staleSelection;
      return mutationStopped ? "locked" : "retryable";
    }
    // The bridge refuses a mutation while a read is pending; no new reads start while a dialog is open.
    if (!await waitForDetailsIdle()) {
      status.textContent = copy.failed;
      return "retryable";
    }
    // A remount during the wait invalidates what the user confirmed.
    if (!confirmationValid()) {
      status.textContent = copy.staleSelection;
      return mutationStopped ? "locked" : "retryable";
    }
    let journal;
    try {
      journal = newJournal(operation, targets);
    } catch {
      status.textContent = copy.failed;
      return "retryable";
    }
    mutationInProgress = true;
    let earlierSuccess = false;
    for (let index = 0; index < targets.length; index += 1) {
      const target = targets[index];
      try {
        journal = updateJournal(journal, index, "pending");
      } catch {
        mutationInProgress = false;
        status.textContent = copy.failed;
        if (earlierSuccess) {
          closeDialog(true);
          location.reload();
          return "complete";
        }
        return "retryable";
      }
      status.textContent = core.formatMessage(operation === "remove" ? copy.removing : copy.restoring, {
        current: index + 1, total: targets.length,
      });
      const result = await bridgeRequest(operation, target.id);
      if (result.status === "success") {
        try {
          core.validateMutationResult(operation, target.id, {
            data: { [operation === "remove" ? "storeWishlistRemoveItem" : "storeWishlistAddItem"]: { itemId: result.itemId } },
          });
          journal = updateJournal(journal, index, "success", result.code);
          earlierSuccess = true;
          if (index + 1 < targets.length) {
            await new Promise((resolve) => setTimeout(resolve, BATCH_DELAY_MS));
          }
          continue;
        } catch {
          try { journal = updateJournal(journal, index, "ambiguous", "IDENTITY_OR_JOURNAL_FAILURE", true); } catch { /* pending remains */ }
          closeDialog(true);
          location.reload();
          return "complete";
        }
      }

      const failureStatus = result.status === "stop" ? "stop" :
        result.status === "ambiguous" ? "ambiguous" : "failed";
      try { journal = updateJournal(journal, index, failureStatus, result.code, true); } catch { /* pending remains */ }
      if (result.status === "stop") {
        mutationStopped = true;
        try { localStorage.setItem(STOP_KEY, result.code); } catch { /* in-memory stop remains */ }
        document.documentElement.dataset.betterPlaystationWishlistMutationStopped = result.code;
        document.querySelectorAll(".bpw-remove-selected, .bpw-dialog-primary, .bpw-card-select input")
          .forEach((control) => { control.disabled = true; });
      }
      // A failed restore already owns recovery from an earlier batch. Let reconciliation
      // present its retry and Store links instead of discarding the journal.
      if (result.status === "ambiguous" || result.status === "stop" || earlierSuccess || operation === "add") {
        closeDialog(true);
        location.reload();
        return "complete";
      }
      mutationInProgress = false;
      status.textContent = `${copy.failed} ${target.name}`;
      clearReconciliation();
      return "retryable";
    }
    closeDialog(true);
    location.reload();
    return "complete";
  }

  function showConfirmation(operation, targets, expectedSignature, copy, trigger, hiddenExcluded = 0) {
    let help = core.formatMessage(operation === "remove" ? copy.confirmRemove : copy.confirmRestore, {
      count: targets.length,
    });
    if (operation === "remove" && hiddenExcluded) {
      help += ` ${core.formatMessage(copy.hiddenExcluded, { count: hiddenExcluded })}`;
    }
    const dialog = dialogShell(operation === "remove" ? copy.confirmTitle : copy.restoreTitle, help, trigger);
    appendTargets(dialog, targets, copy);
    const status = element("p", { className: "bpw-dialog-status", role: "status", "aria-live": "polite" });
    dialog.append(status);
    const label = core.formatMessage(operation === "remove" ? copy.confirmRemove : copy.confirmRestore, {
      count: targets.length,
    });
    const { primary, cancel } = appendDialogActions(dialog, copy, label, async () => {
      primary.disabled = true;
      cancel.disabled = true;
      if (activeDialog?.dialog === dialog) activeDialog.locked = true;
      const outcome = await executeTargets(operation, targets, expectedSignature, copy, dialog, status);
      if (outcome === "retryable" && dialog.isConnected && activeDialog?.dialog === dialog) {
        activeDialog.locked = false;
        cancel.disabled = false;
      }
    });
    dialog.showModal();
  }

  function appendRecoveryLinks(toolbar, targets, copy) {
    const list = element("ul", { className: "bpw-recovery-list" });
    for (const target of targets) {
      const entry = element("li");
      entry.append(element("a", {
        className: "bpw-recovery-link", href: target.storeUrl, target: "_blank", rel: "noopener noreferrer",
      }, `${target.name} — ${copy.storePage}`));
      const statusKey = `journal${target.status[0].toUpperCase()}${target.status.slice(1)}`;
      entry.append(element("span", { className: "bpw-target-status" },
        ` — ${copy[statusKey]}${target.code ? ` (${target.code})` : ""}`));
      list.append(entry);
    }
    toolbar.append(list);
  }

  function showReconciliation(snapshot, copy, toolbar) {
    const record = readReconciliation();
    if (!record) {
      if (hasReconciliation()) toolbar.append(element("p", {
        className: "bpw-mutation-status bpw-status-error", role: "status",
      }, copy.ambiguous));
      return;
    }
    const currentIds = new Set(snapshot.items.map((item) => item.id));
    if (record.status === "stop") mutationStopped = true;

    const plan = record.operation === "remove"
      ? core.removalReconciliation(record.targets, [...currentIds]) : null;
    const confirmed = plan
      ? plan.confirmedRemoved.length === record.targets.length
      : record.targets.every((target) => target.status === "success" && currentIds.has(target.id));
    if (confirmed && record.status !== "stop") {
      if (!plan) {
        clearReconciliation();
        return;
      }
      if (!mutationStopped && record.status === "success" && clearConfirmedRemoval(record)) return;
    }

    const status = element("p", { className: "bpw-mutation-status", role: "status", "aria-live": "polite" });
    toolbar.append(status);

    if (plan) {
      appendRecoveryLinks(toolbar, record.targets, copy);
      if (plan.confirmedRemoved.length) {
        status.textContent = core.formatMessage(copy.reconciledRemoved, { count: plan.confirmedRemoved.length });
      }
      if (plan.canRestore && !confirmed) {
        const restore = element("button", { type: "button", className: "bpw-restore" }, copy.restore);
        restore.disabled = mutationStopped;
        restore.addEventListener("click", () => {
          if (!mutationStopped) showConfirmation("add", plan.confirmedRemoved, mounted?.signature, copy, restore);
        });
        toolbar.append(restore);
      }
      if (plan.unresolved.length || record.status === "stop" || confirmed) {
        status.textContent = `${status.textContent ? `${status.textContent} ` : ""}${copy.ambiguous}`;
        status.classList.add("bpw-status-error");
      } else if (plan.knownFailures.length && plan.confirmedRemoved.length) {
        status.textContent = `${status.textContent} ${copy.failed}`;
      } else if (!plan.confirmedRemoved.length) {
        status.textContent = copy.failed;
        clearReconciliation();
      }
      return;
    }

    const unresolved = record.targets.filter((target) =>
      target.status !== "success" || !currentIds.has(target.id));
    appendRecoveryLinks(toolbar, record.targets, copy);
    const retryable = record.status === "failed" && unresolved.every((target) =>
      ["failed", "cancelled"].includes(target.status) && !currentIds.has(target.id))
      ? unresolved : [];
    if (retryable.length) {
      status.textContent = copy.failed;
      const restore = element("button", { type: "button", className: "bpw-restore" }, copy.restore);
      restore.disabled = mutationStopped;
      restore.addEventListener("click", () => {
        if (!mutationStopped) showConfirmation("add", retryable, mounted?.signature, copy, restore);
      });
      toolbar.append(restore);
      return;
    }
    status.textContent = record.status === "failed" ? copy.failed : copy.ambiguous;
    status.classList.add("bpw-status-error");
  }

  function addSelect(container, id, labelText, options) {
    const field = element("label", { className: "bpw-field", htmlFor: id });
    field.append(element("span", { className: "bpw-label" }, labelText));
    const select = element("select", { id, className: "bpw-select" });
    for (const [value, label] of options) select.append(element("option", { value }, label));
    field.append(select);
    container.append(field);
    return select;
  }

  function addFilterButton(container, id, labelText) {
    const button = element("button", {
      id, type: "button", className: "bpw-filter-button", "aria-pressed": "false",
    }, labelText);
    container.append(button);
    return button;
  }

  function isPressed(button) {
    return button.getAttribute("aria-pressed") === "true";
  }

  function setPressed(button, pressed) {
    button.setAttribute("aria-pressed", String(pressed));
  }

  // GameInfo is preferred over GameTitle. A type alone (COMING_SOON has a null value) still counts.
  function releaseSourceFor(catalog) {
    for (const source of [catalog?.gameInfo, catalog?.gameTitle]) {
      if (source?.releaseDate || source?.releaseDateType) {
        return { value: source.releaseDate, type: source.releaseDateType };
      }
    }
    return null;
  }

  function badge(text, kind = "") {
    return element("span", { className: `bpw-badge${kind ? ` bpw-badge-${kind}` : ""}` }, text);
  }

  function createCard(pair, copy, onSelectionChange) {
    const { item, row } = pair;
    const storeUrl = storeUrlFor(item, row);
    const card = element("article", { className: "bpw-card", "data-bpw-id": item.id });
    const selection = element("label", { className: "bpw-card-select" });
    const checkbox = element("input", {
      type: "checkbox", "data-bpw-id": item.id,
      "aria-label": core.formatMessage(copy.selectItem, { name: item.name }),
    });
    selection.append(checkbox, element("span", {}, copy.select));
    card.append(selection);

    const imageLink = element("a", {
      className: "bpw-cover-link", href: storeUrl, target: "_blank", rel: "noopener noreferrer",
      "aria-label": core.formatMessage(copy.storePageFor, { name: item.name }),
    });
    imageLink.append(element("img", {
      className: "bpw-cover", src: item.boxArtUrl, alt: "", width: "150", height: "150",
      loading: "lazy", decoding: "async",
    }));
    card.append(imageLink);

    const body = element("div", { className: "bpw-card-body" });
    const heading = element("h3", { className: "bpw-card-heading" });
    heading.append(element("a", {
      className: "bpw-card-title", href: storeUrl, target: "_blank", rel: "noopener noreferrer",
    }, item.name));
    body.append(heading);

    if (item.price) {
      const prices = element("div", { className: "bpw-prices" });
      const current = item.price.discountedPrice || item.price.basePrice || "";
      if (item.onSale && item.price.basePrice) {
        prices.append(
          element("s", { className: "bpw-price-base" }, item.price.basePrice),
          element("strong", { className: "bpw-price-current" }, current)
        );
      } else if (current) {
        prices.append(element("strong", { className: "bpw-price-current" }, current));
      }
      if (item.onSale && item.price.discountText) {
        prices.append(badge(item.price.discountText, "discount"));
      }
      body.append(prices);
    } else if (item.kind === "Concept") {
      const prices = element("div", { className: "bpw-prices" });
      prices.append(element("span", { className: "bpw-price-announced" }, copy.announced));
      body.append(prices);
    }

    const badges = element("div", { className: "bpw-badges" });
    for (const platform of item.platforms) {
      const platformBadge = badge(platform, "platform");
      platformBadge.dataset.bpwPlatform = platform;
      badges.append(platformBadge);
    }
    // Sony classification values vary by locale; these English values alone identify DLC.
    if (["Add-On Pack", "Episode"].includes(item.classification)) badges.append(badge(copy.dlc, "dlc"));
    if (item.subscriptionOffer) {
      badges.append(badge(core.subscriptionInfo(item.price).label || copy.subscription, "subscription"));
    }
    const proBadge = badge(copy.enhancedGraphics, "pro");
    body.append(badges);

    const summaryMeta = element("div", { className: `bpw-summary-meta ${HIDDEN_CLASS}` });
    body.append(summaryMeta);

    const moreDetails = element("details", { className: "bpw-more" });
    const moreSummary = element("summary", { className: "bpw-more-summary" }, copy.detailsToggle);
    const moreBody = element("div", { className: "bpw-more-body" });
    moreDetails.append(moreSummary, moreBody);

    const reviewLine = element("div", { className: "bpw-review-line" });
    reviewLine.append(element("a", {
      className: "bpw-reviews", href: core.reviewSearchUrl(item.name, item.platforms),
      target: "_blank", rel: "noopener noreferrer",
      "aria-label": core.formatMessage(copy.reviewsAria, { name: item.name }),
    }, copy.reviews));
    body.append(reviewLine, moreDetails);
    card.append(body);

    checkbox.addEventListener("change", () => onSelectionChange(item.id, checkbox.checked));
    return { card, checkbox, badges, proBadge, summaryMeta, reviewLine, moreDetails, moreBody };
  }

  function reconcileSelection(items) {
    const valid = new Set(items.map((item) => item.id));
    for (const id of selectedIds) if (!valid.has(id)) selectedIds.delete(id);
  }

  function teardown() {
    detailGeneration += 1;
    automaticDetailsStarted = false;
    closeDialog(true);
    selectedIds.clear();
    document.getElementById(TOOLBAR_ID)?.remove();
    document.getElementById(GRID_ID)?.remove();
    mounted?.list?.classList.remove(NATIVE_HIDDEN_CLASS);
    if (mounted?.main) {
      mounted.main.classList.remove("bpw-theme-host");
      delete mounted.main.dataset.bpwTheme;
    }
    document.documentElement.removeAttribute("data-better-playstation-wishlist-build");
    mounted = null;
  }

  function createManagedView(snapshot, pairs, list, main) {
    const locale = snapshot.locale;
    const copy = core.translations(locale);
    const preferences = readPreferences(snapshot.items);
    const toolbar = element("section", {
      id: TOOLBAR_ID, className: "bpw-toolbar", "aria-label": copy.title,
    });
    const header = element("header", { className: "bpw-header" });
    const heading = element("div", { className: "bpw-heading" });
    heading.append(
      element("h2", { className: "bpw-title" }, copy.productTitle),
      element("a", {
        className: "bpw-support", href: "https://ko-fi.com/renaudguerin", target: "_blank",
        rel: "noopener noreferrer",
      }, copy.support)
    );
    header.append(heading);
    if (typeof chrome === "object" && typeof chrome.runtime?.getURL === "function") {
      const options = element("a", {
        className: "bpw-options", href: chrome.runtime.getURL("options.html"), target: "_blank",
        rel: "noopener noreferrer", "aria-label": copy.options, title: copy.options,
      });
      options.append(element("span", { "aria-hidden": "true" }, "⚙"));
      header.append(options);
    }
    toolbar.append(header);
    const controls = element("div", { className: "bpw-controls" });

    const searchField = element("label", { className: "bpw-field bpw-search", htmlFor: "bpw-search" });
    searchField.append(element("span", { className: "bpw-label" }, copy.search));
    const search = element("input", {
      id: "bpw-search", className: "bpw-input", type: "search",
      placeholder: copy.searchPlaceholder, autocomplete: "off",
    });
    searchField.append(search);
    controls.append(searchField);

    const sale = addFilterButton(controls, "bpw-sale", copy.sale);
    const platforms = [...new Set(snapshot.items.flatMap((item) => item.platforms))]
      .sort((a, b) => a.localeCompare(b, locale));
    const platformControls = platforms.map((value, index) => {
      const button = addFilterButton(controls, `bpw-platform-${index}`, value);
      button.dataset.bpwPlatform = value;
      return { value, button };
    });
    const proEnhanced = addFilterButton(controls, "bpw-pro-enhanced", copy.proEnhanced);
    const unreleased = addFilterButton(controls, "bpw-unreleased", copy.unreleased);
    const typeLabels = new Map();
    for (const item of snapshot.items) {
      if (item.typeKey !== "__concept" && !typeLabels.has(item.typeKey)) {
        typeLabels.set(item.typeKey, item.classification || item.kind);
      }
    }
    const types = [...typeLabels].sort((a, b) => a[1].localeCompare(b[1], locale));
    const type = addSelect(controls, "bpw-type", copy.type, [["", copy.all], ...types]);
    const sort = addSelect(controls, "bpw-sort", copy.sort, [
      ["original", copy.original], ["name-asc", copy.nameAsc], ["name-desc", copy.nameDesc],
      ["price-asc", copy.priceAsc], ["price-desc", copy.priceDesc], ["discount-desc", copy.discountDesc],
      ["sale-end", copy.saleEnd], ["rating-desc", copy.ratingDesc],
      ["release-desc", copy.releaseDesc], ["release-asc", copy.releaseAsc],
    ]);
    const ratingOption = sort.querySelector('option[value="rating-desc"]');
    const subscription = addSelect(controls, "bpw-subscription", copy.subscription, [
      ["", copy.subscriptionAny], ["ps-plus-extra", copy.subscriptionExtra],
      ["ps-plus-premium", copy.subscriptionPremium], ["ea-play", copy.subscriptionEa],
      ["discount", copy.subscriptionDiscount], ["none", copy.subscriptionNone],
    ]);
    const genre = addSelect(controls, "bpw-genre", copy.genre, [["", copy.all]]);
    const reset = element("button", { type: "button", className: "bpw-reset" }, copy.reset);
    controls.append(reset);
    toolbar.append(controls);
    const controlsHelp = element("p", { className: `bpw-controls-help ${HIDDEN_CLASS}` });
    toolbar.append(controlsHelp);

    const management = element("div", { className: "bpw-management" });
    const status = element("p", { className: "bpw-status", "aria-live": "polite" });
    const managementActions = element("div", { className: "bpw-management-actions" });
    const clear = element("button", { type: "button", className: "bpw-clear-selection" }, copy.clearSelection);
    const remove = element("button", { type: "button", className: "bpw-remove-selected" }, copy.removeSelected);
    managementActions.append(clear, remove);
    management.append(status, managementActions);
    toolbar.append(management);

    const progress = element("div", { className: `bpw-progress ${HIDDEN_CLASS}` });
    const progressText = element("span", { className: "bpw-progress-text", role: "status", "aria-live": "off" });
    const progressTrack = element("div", { className: "bpw-progress-track", "aria-hidden": "true" });
    const progressFill = element("div", { className: "bpw-progress-fill" });
    progressTrack.append(progressFill);
    progress.append(progressText, progressTrack);
    toolbar.append(progress);
    const detailStopStatus = element("p", {
      className: `bpw-detail-stop-status bpw-status-error ${HIDDEN_CLASS}`, role: "status", "aria-live": "polite",
    });
    toolbar.append(detailStopStatus);
    if (mutationStopped) {
      toolbar.append(element("p", {
        className: "bpw-mutation-status bpw-status-error", role: "status", "aria-live": "polite",
      }, copy.mutationsPaused));
    }

    for (const control of platformControls) setPressed(control.button, !preferences.hiddenPlatforms.includes(control.value));
    setPressed(unreleased, preferences.unreleasedOnly);
    type.value = preferences.type;
    sort.value = preferences.sort;
    setPressed(sale, preferences.saleOnly);
    setPressed(proEnhanced, preferences.proEnhancedOnly);
    subscription.value = preferences.subscription;

    const grid = element("section", {
      id: GRID_ID, className: "bpw-grid", "aria-label": copy.title,
    });
    const cards = new Map();
    let detailsById = new Map();
    let catalogById = new Map();
    let genreOptionsReady = false;
    let detailsSettled = false;

    // Genres are the provider's own strings (one array entry each), so the list is whatever the
    // loaded GameInfo records contain; the saved selection stays valid while details are loading.
    function refreshGenreOptions() {
      const wanted = genreOptionsReady ? genre.value : preferences.genre;
      const names = new Set();
      for (const entry of catalogById.values()) {
        for (const name of entry?.gameInfo?.genres || []) names.add(name);
      }
      // A saved genre is kept while details load; once loading settles an unknown one is dropped so it cannot empty the list.
      if (wanted && (!detailsSettled || names.has(wanted))) names.add(wanted);
      const sorted = [...names].sort((a, b) => a.localeCompare(b, locale));
      const signature = sorted.join("\u0000");
      genreOptionsReady = true;
      if (genre.dataset.options === signature) return;
      genre.dataset.options = signature;
      genre.replaceChildren(element("option", { value: "" }, copy.all),
        ...sorted.map((name) => element("option", { value: name }, name)));
      genre.value = names.has(wanted) ? wanted : "";
    }
    const productSettingsDefaults = {
      enrichGameInfo: true, enrichGameTitle: true, detailConcurrency: 5,
      psPlusPlan: "none", eaPlay: false,
    };
    let settings = { ...productSettingsDefaults, ...(settingsApi?.DEFAULTS || {}) };
    const detailMessages = new Map();
    const loadingIds = new Set();
    let applyTimer = null;
    const generation = detailGeneration;
    let visibleIds = [];

    function attemptedOperations(itemId) {
      if (!queriedOperationsById.has(itemId)) queriedOperationsById.set(itemId, new Set());
      return queriedOperationsById.get(itemId);
    }

    function detailPlan(item) {
      return core.productDetailPlan(
        item, settings, detailsById.get(item.id), catalogById.get(item.id), attemptedOperations(item.id)
      );
    }

    function showPublicReadStop(code) {
      detailStopStatus.textContent = core.formatMessage(copy.detailReadStopped, {
        code: code || "DETAIL_READ_STOPPED",
      });
      detailStopStatus.classList.remove(HIDDEN_CLASS);
      progress.classList.add(HIDDEN_CLASS);
    }

    function recordPublicReadStop(code) {
      if (!publicDetailStopCode || publicDetailStopCode === "DETAIL_READ_STOPPED") {
        publicDetailStopCode = code;
      }
      mounted?.showPublicReadStop?.(publicDetailStopCode);
    }

    function renderSaleDetails(item) {
      const cardData = cards.get(item.id);
      if (!cardData?.moreBody) return;
      const detail = detailsById.get(item.id);
      const catalog = catalogById.get(item.id);
      const gameInfo = catalog?.gameInfo;
      const gameTitle = catalog?.gameTitle;

      if (gameTitle?.enhancedGraphics === true) {
        if (!cardData.proBadge.isConnected) {
          // Pro Enhanced is platform information, so it sits right after the platform badges.
          const platformBadges = cardData.badges.querySelectorAll(".bpw-badge-platform");
          if (platformBadges.length) platformBadges[platformBadges.length - 1].after(cardData.proBadge);
          else cardData.badges.prepend(cardData.proBadge);
        }
      } else {
        cardData.proBadge.remove();
      }

      cardData.summaryMeta.replaceChildren();
      cardData.card.classList.remove("bpw-sale-ending-soon");
      if (detail?.saleEndMs) {
        const formatted = new Intl.DateTimeFormat(locale, {
          dateStyle: "medium", timeStyle: "short",
        }).format(new Date(detail.saleEndMs));
        cardData.summaryMeta.append(element("span", { className: "bpw-sale-end" },
          core.formatMessage(copy.saleEnds, { date: formatted })));
        if (detail.saleEndMs - Date.now() <= SALE_URGENT_MS) {
          cardData.card.classList.add("bpw-sale-ending-soon");
        }
      }
      // Unreleased cards carry their release date (or "Coming soon") above the reviews line,
      // whatever the filter; Details keeps the date only for released items.
      const releaseSource = releaseSourceFor(catalog);
      const parsedRelease = releaseSource
        ? core.parseReleaseDate(releaseSource.value, releaseSource.type, locale)
        : null;
      const unreleased = core.isUnreleased({
        typeKey: item.typeKey, releaseDate: releaseSource?.value, releaseDateType: releaseSource?.type,
      });
      // A concept with no catalog data yet may still gain a date, so it waits rather than flash
      // "Coming soon".
      const releaseText = !unreleased ? null
        : parsedRelease?.text ? core.formatMessage(copy.releasesOn, { date: parsedRelease.text })
          : parsedRelease?.precision === "coming-soon" || gameInfo || gameTitle ? copy.comingSoon
            : null;
      const releasePromoted = releaseText !== null;
      if (releasePromoted) {
        cardData.summaryMeta.append(element("span", { className: "bpw-release-upcoming" }, releaseText));
      }
      cardData.reviewLine.querySelector(".bpw-rating")?.remove();
      if (gameTitle?.rating && gameTitle.rating.count > 0) {
        const averageText = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 })
          .format(gameTitle.rating.average);
        const countText = new Intl.NumberFormat(locale).format(gameTitle.rating.count);
        const rating = element("span", { className: "bpw-rating" },
          core.formatMessage(copy.rating, { average: averageText, count: countText }));
        rating.append(" ", element("span", { "aria-hidden": "true" }, "·"), " ");
        cardData.reviewLine.prepend(rating);
      }
      cardData.summaryMeta.classList.toggle(HIDDEN_CLASS, cardData.summaryMeta.children.length === 0);

      cardData.moreBody.replaceChildren();
      const addDetailLine = (className, text) => {
        cardData.moreBody.append(element("div", { className }, text));
      };

      const itemTypeLabel = item.kind === "Concept" ? copy.announced : item.classification || item.kind;
      if (itemTypeLabel) {
        addDetailLine("bpw-type-detail", core.formatMessage(copy.typeLabel, { type: itemTypeLabel }));
      }
      if (gameTitle?.editionName) {
        addDetailLine("bpw-edition", core.formatMessage(copy.edition, { edition: gameTitle.editionName }));
      }
      if (parsedRelease?.text && !releasePromoted) {
        addDetailLine("bpw-release-date", core.formatMessage(copy.releaseDate, { date: parsedRelease.text }));
      }
      const publisher = gameInfo?.publisherName || gameTitle?.publisherName;
      if (publisher) {
        addDetailLine("bpw-publisher", core.formatMessage(copy.publisher, { publisher }));
      }
      if (gameInfo?.genres.length) {
        addDetailLine("bpw-genres", core.formatMessage(copy.genres, { genres: gameInfo.genres.join(", ") }));
      }
      if (gameInfo?.spokenLanguages.length) {
        addDetailLine("bpw-spoken-languages",
          core.formatMessage(copy.spokenLanguages, { languages: gameInfo.spokenLanguages.join(", ") }));
      }
      if (gameInfo?.screenLanguages.length) {
        addDetailLine("bpw-screen-languages",
          core.formatMessage(copy.screenLanguages, { languages: gameInfo.screenLanguages.join(", ") }));
      }
      if (detail) {
        if (detail.lowestRecentPriceText) {
          addDetailLine("bpw-lowest-price", detail.lowestRecentPriceText);
        }
        if (detail.launchPrice?.price) {
          addDetailLine("bpw-launch-price",
            core.formatMessage(copy.launchPrice, { price: detail.launchPrice.price }));
        }
        if (detail.launchPrice?.startDate) {
          const parsedLaunch = core.parseReleaseDate(detail.launchPrice.startDate, null, locale);
          if (parsedLaunch.text && parsedLaunch.text !== parsedRelease?.text) {
            addDetailLine("bpw-launch-date", core.formatMessage(copy.launchDate, { date: parsedLaunch.text }));
          }
        }
        if (detail.playabilityDate) {
          const parsedPlayable = core.parseReleaseDate(detail.playabilityDate, null, locale);
          if (parsedPlayable.text) {
            addDetailLine("bpw-playability-date",
              core.formatMessage(copy.playableFrom, { date: parsedPlayable.text }));
          }
        }
      }
      if (detailMessages.has(item.id)) {
        addDetailLine("bpw-detail-message", detailMessages.get(item.id));
      }
    }

    function scheduleApply() {
      if (applyTimer !== null) return;
      applyTimer = setTimeout(() => {
        applyTimer = null;
        if (!grid.isConnected) return;
        refreshGenreOptions();
        if (genre.value || isPressed(proEnhanced) || isPressed(unreleased) ||
            ["sale-end", "rating-desc", "release-desc", "release-asc"].includes(sort.value)) {
          apply({ persist: false });
        }
      }, 250);
    }

    function renderAllSaleDetails() {
      for (const item of snapshot.items) renderSaleDetails(item);
    }

    // Deliver a completed read to the current view, including when its originating view was replaced.
    function receiveProductDetails(sourceSnapshot, sourceItem, detailResult, result, requestCacheGeneration) {
      if (generation !== detailGeneration || !grid.isConnected || !core.isWishlistUrl(location.href) ||
          requestCacheGeneration !== cacheGeneration || sourceSnapshot.locale !== snapshot.locale) return;
      const item = snapshot.items.find((entry) => entry.id === sourceItem.id && entry.kind === sourceItem.kind);
      if (!item) return;
      if (detailResult.saleDetails) {
        try { detailsById.set(item.id, core.validateSaleDetails(detailResult.saleDetails, item)); }
        catch { /* price changed while the request was in flight */ }
      }
      if (detailResult.gameInfo || detailResult.gameTitle) {
        try { catalogById.set(item.id, mergeCatalogDetails(item, catalogById.get(item.id), detailResult)); }
        catch { /* invalid or expired result */ }
      }
      const itemFailures = detailResult.failures.filter((failure) => !core.isPublicDetailStopCode(failure.code));
      if (itemFailures.length || (result.status === "partial" && !detailResult.failures.some((f) => core.isPublicDetailStopCode(f.code)))) {
        const codes = [...new Set(itemFailures.map((failure) => failure.code))];
        detailMessages.set(item.id, core.formatMessage(copy.productDetailsPartial, {
          codes: codes.join(", ") || result.code,
        }));
      }
      renderSaleDetails(item);
      scheduleApply();
    }

    // Resolves true on success, false on a per-item failure, "stop" once the bridge halts all reads.
    async function fetchProductDetails(itemId) {
      const item = snapshot.items.find((entry) => entry.id === itemId);
      const cardData = cards.get(itemId);
      if (!item || !cardData?.moreBody || mutationInProgress || activeDialog ||
          generation !== detailGeneration || mutationStopped || publicDetailStopCode) {
        return publicDetailStopCode ? "stop" : false;
      }
      const plan = detailPlan(item);
      if (plan.count === 0) return true;
      const attempted = attemptedOperations(item.id);
      for (const operation of PRODUCT_DETAIL_OPERATIONS) {
        const includeName = `include${operation[0].toUpperCase()}${operation.slice(1)}`;
        if (plan[includeName]) attempted.add(operation);
      }
      detailMessages.delete(itemId);
      loadingIds.add(itemId);
      detailsInFlight += 1;
      renderSaleDetails(item);
      const requestCacheGeneration = cacheGeneration;
      const detailRequest = detailBridgeRequest(itemId, plan);
      const requestStartedAt = detailRequest.requestStartedAt;
      let result;
      try {
        result = await detailRequest.response;
      } finally {
        detailsInFlight -= 1;
        loadingIds.delete(itemId);
      }
      const currentView = generation === detailGeneration && grid.isConnected;
      if (result.status === "stop" && currentView) {
        mutationStopped = true;
        document.documentElement.dataset.betterPlaystationWishlistMutationStopped = result.code;
        try { localStorage.setItem(STOP_KEY, result.code); } catch { /* in-memory stop remains */ }
        detailMessages.set(itemId, copy.productDetailsFailed);
        renderSaleDetails(item);
        document.querySelectorAll(".bpw-remove-selected, .bpw-dialog-primary, .bpw-card-select input")
          .forEach((control) => { control.disabled = true; });
        return "stop";
      }
      if (result.status !== "success" && result.status !== "partial") {
        if (core.isPublicDetailStopCode(result.code)) {
          recordPublicReadStop(result.code);
          if (currentView) renderSaleDetails(item);
          return "stop";
        }
        if (currentView && requestCacheGeneration === cacheGeneration) {
          detailMessages.set(itemId, core.productDetailFailureMessage(copy, result.code));
          renderSaleDetails(item);
        }
        return false;
      }
      let detailResult;
      try {
        detailResult = core.validateProductDetails(result.details, item, plan);
      } catch {
        if (currentView) {
          detailMessages.set(itemId, copy.productDetailsFailed);
          renderSaleDetails(item);
        }
        return false;
      }
      const stopFailure = detailResult.failures.find((failure) => core.isPublicDetailStopCode(failure.code));
      if (stopFailure) {
        recordPublicReadStop(stopFailure.code);
      }
      if (!await storeProductDetails(snapshot, item, detailResult, requestCacheGeneration, requestStartedAt)) {
        if (currentView) renderSaleDetails(item);
        return stopFailure ? "stop" : false;
      }
      mounted?.receiveProductDetails?.(snapshot, item, detailResult, result, requestCacheGeneration);
      return stopFailure ? "stop" : (result.status === "success" && detailResult.failures.length === 0);
    }

    function currentPreferences() {
      return core.validatePreferences({
        version: 1, hiddenPlatforms: platformControls.filter((control) => !isPressed(control.button)).map((control) => control.value),
        unreleasedOnly: isPressed(unreleased), type: type.value, sort: sort.value,
        saleOnly: isPressed(sale), proEnhancedOnly: isPressed(proEnhanced),
        subscription: subscription.value, genre: genre.value,
      }, snapshot.items);
    }

    function updateSelection() {
      const summary = core.selectionSummary([...selectedIds], visibleIds);
      const removalBlocked = mutationStopped || hasReconciliation();
      for (const [id, cardData] of cards) {
        const selected = selectedIds.has(id);
        cardData.checkbox.checked = selected;
        cardData.checkbox.disabled = removalBlocked;
        cardData.card.classList.toggle("bpw-card-selected", selected);
      }
      remove.disabled = removalBlocked || !summary.selectedVisibleCount;
      clear.disabled = selectedIds.size === 0;
      const showing = visibleIds.length
        ? core.formatMessage(copy.showing, { visible: visibleIds.length, total: snapshot.items.length })
        : copy.noMatches;
      status.textContent = selectedIds.size ? `${showing} ${core.formatMessage(copy.selectedSummary, {
        visible: summary.selectedVisibleCount, hidden: summary.hiddenSelectedCount,
      })}` : showing;
      return summary;
    }

    function onSelectionChange(id, checked) {
      if (checked) selectedIds.add(id);
      else selectedIds.delete(id);
      updateSelection();
    }

    for (const pair of pairs) {
      cards.set(pair.item.id, createCard(pair, copy, onSelectionChange));
    }
    if (cards.size !== snapshot.items.length) throw new Error("Incomplete managed card set");

    function reconcileGridOrder(orderedCards) {
      if (grid.children.length === 0) {
        grid.append(...orderedCards);
        return;
      }
      const unchanged = grid.children.length === orderedCards.length &&
        orderedCards.every((card, index) => grid.children[index] === card);
      if (unchanged) return;
      const supportsMoveBefore = typeof grid.moveBefore === "function";
      for (let index = 0; index < orderedCards.length; index += 1) {
        const desired = orderedCards[index];
        const current = grid.children[index];
        if (current === desired) continue;
        const active = document.activeElement;
        const preserveFocus = active && desired.contains(active);
        if (supportsMoveBefore) {
          try {
            grid.moveBefore(desired, current || null);
          } catch {
            grid.insertBefore(desired, current || null);
          }
        } else {
          grid.insertBefore(desired, current || null);
        }
        if (preserveFocus && document.activeElement !== active && active.isConnected) {
          try { active.focus({ preventScroll: true }); } catch { active.focus(); }
        }
      }
    }

    function apply({ persist = true } = {}) {
      const hasCachedGameTitle = Array.from(catalogById.values()).some((entry) => Boolean(entry?.gameTitle));
      const gameTitleUnavailable = settings.enrichGameTitle === false && !hasCachedGameTitle;
      if (gameTitleUnavailable) {
        setPressed(proEnhanced, false);
        if (sort.value === "rating-desc") sort.value = "original";
      }
      proEnhanced.disabled = gameTitleUnavailable;
      if (ratingOption) ratingOption.disabled = gameTitleUnavailable;
      const prefs = currentPreferences();
      const help = [];
      if (prefs.sort === "release-asc" || prefs.sort === "release-desc") help.push(copy.releaseSortHelp);
      if (gameTitleUnavailable) {
        help.push(copy.gameTitleUnavailableHelp);
      } else if (settings.enrichGameTitle === false &&
                 (prefs.proEnhancedOnly || prefs.sort === "rating-desc")) {
        help.push(copy.gameTitleCachedOnlyHelp);
      }
      controlsHelp.textContent = help.join(" ");
      controlsHelp.classList.toggle(HIDDEN_CLASS, help.length === 0);
      const sortableItems = snapshot.items.map((item) => {
        const catalog = catalogById.get(item.id);
        const releaseSource = releaseSourceFor(catalog);
        return {
          ...item,
          saleDetails: detailsById.get(item.id) || null,
          genres: catalog?.gameInfo?.genres || [],
          rating: catalog?.gameTitle?.rating || null,
          enhancedGraphics: catalog?.gameTitle?.enhancedGraphics === true,
          releaseDate: releaseSource?.value || null,
          releaseDateType: releaseSource?.type ?? null,
        };
      });
      const visible = core.filterAndSort(sortableItems, prefs, search.value, locale);
      const visibleSet = new Set(visible.map((item) => item.id));
      visibleIds = visible.map((item) => item.id);
      const orderedCards = [];
      for (const item of visible) {
        const card = cards.get(item.id).card;
        card.classList.remove(HIDDEN_CLASS);
        orderedCards.push(card);
      }
      for (const item of snapshot.items) {
        if (visibleSet.has(item.id)) continue;
        const card = cards.get(item.id).card;
        card.classList.add(HIDDEN_CLASS);
        orderedCards.push(card);
      }
      reconcileGridOrder(orderedCards);
      updateSelection();
      if (persist) writePreferences(prefs);
    }

    search.addEventListener("input", () => apply({ persist: false }));
    for (const button of [sale, ...platformControls.map((entry) => entry.button), proEnhanced, unreleased]) {
      button.addEventListener("click", () => {
        setPressed(button, !isPressed(button));
        apply();
      });
    }
    for (const control of [type, sort, subscription, genre]) {
      control.addEventListener("change", () => apply());
    }
    reset.addEventListener("click", () => {
      search.value = "";
      for (const control of platformControls) setPressed(control.button, true);
      setPressed(unreleased, false);
      type.value = "";
      sort.value = "original";
      setPressed(sale, false);
      setPressed(proEnhanced, false);
      subscription.value = "";
      genre.value = "";
      apply();
      search.focus();
    });
    clear.addEventListener("click", () => {
      selectedIds.clear();
      updateSelection();
    });
    remove.addEventListener("click", () => {
      if (mutationStopped) return;
      try {
        const summary = core.selectionSummary([...selectedIds], visibleIds);
        const targets = core.createMutationSnapshot(
          mutationRecords(pairs), summary.visibleSelectedIds
        );
        showConfirmation("remove", targets, mounted.signature, copy, remove, summary.hiddenSelectedCount);
      } catch {
        status.textContent = copy.staleSelection;
      }
    });

    refreshGenreOptions();
    renderAllSaleDetails();
    apply({ persist: false });
    const nativeSurface = list.closest('section[data-qa="wishlist-list"]');
    const hostContainer = nativeSurface?.parentElement;
    if (!nativeSurface || !hostContainer || !main.contains(hostContainer)) {
      throw new Error("Invalid native wishlist surface");
    }
    main.classList.add("bpw-theme-host");
    main.dataset.bpwTheme = theme;
    nativeSurface.before(toolbar, grid);
    if (!toolbar.isConnected || !grid.isConnected || grid.children.length !== snapshot.items.length) {
      throw new Error("Managed view did not commit");
    }
    list.classList.add(NATIVE_HIDDEN_CLASS);
    showReconciliation(snapshot, copy, toolbar);
    updateSelection();
    async function initializeSaleDetails() {
      const expectedCacheGeneration = cacheGeneration;
      const loadedCaches = await readDetailCaches(snapshot);
      if (generation !== detailGeneration || !grid.isConnected) return;
      if (expectedCacheGeneration === cacheGeneration) {
        const [loadedDetails, loadedCatalog] = loadedCaches;
        for (const [id, value] of detailsById) loadedDetails.set(id, value);
        for (const [id, value] of catalogById) {
          const item = snapshot.items.find((entry) => entry.id === id);
          const previous = loadedCatalog.get(id);
          if (!item) continue;
          try {
            loadedCatalog.set(id, core.validateCatalogDetails({
              itemId: id, kind: item.kind,
              gameInfo: value.gameInfo || previous?.gameInfo || null,
              gameInfoFetchedAt: value.gameInfo ? value.gameInfoFetchedAt : previous?.gameInfoFetchedAt ?? null,
              gameTitle: value.gameTitle || previous?.gameTitle || null,
              gameTitleFetchedAt: value.gameTitle ? value.gameTitleFetchedAt : previous?.gameTitleFetchedAt ?? null,
            }, item, Date.now(), CATALOG_DETAILS_MAX_AGE_MS));
          } catch { /* leave the independently validated loaded entry */ }
        }
        detailsById = loadedDetails;
        catalogById = loadedCatalog;
      }
      refreshGenreOptions();
      try {
        if (typeof settingsApi?.load === "function") {
          settings = { ...productSettingsDefaults, ...await settingsApi.load() };
        }
      } catch {
        // Built-in defaults apply when stored settings cannot be read.
      }
      if (generation !== detailGeneration || !grid.isConnected) return;
      setTheme(settings.theme);
      renderAllSaleDetails();
      apply({ persist: false });
      if (publicDetailStopCode) {
        showPublicReadStop(publicDetailStopCode);
        detailsSettled = true;
        refreshGenreOptions();
        apply({ persist: false });
        return;
      }
      if (generation !== detailGeneration || !grid.isConnected || automaticDetailsStarted) return;
      automaticDetailsStarted = true;
      // Workers share one queue in on-screen order; a dialog or removal pauses new reads, not running ones.
      const queue = visibleIds.length ? [...visibleIds] : snapshot.items.map((item) => item.id);
      for (const item of snapshot.items) if (!queue.includes(item.id)) queue.push(item.id);
      let stopped = false;
      const total = queue.filter((id) => detailPlan(snapshot.items.find((entry) => entry.id === id)).count > 0).length;
      let completed = 0;
      const showProgress = () => {
        progress.classList.toggle(HIDDEN_CLASS,
          total === 0 || completed >= total || stopped || Boolean(publicDetailStopCode));
        progressText.textContent = core.formatMessage(copy.detailProgress, { done: completed, total });
        progressFill.style.width = `${total ? Math.round((completed / total) * 100) : 100}%`;
      };
      showProgress();
      const worker = async () => {
        while (!stopped && !publicDetailStopCode && queue.length &&
               generation === detailGeneration && grid.isConnected) {
          // detailsInFlight spans remounts, so the cap holds even while an earlier view's reads finish.
          if (activeDialog || mutationInProgress || detailsInFlight >= settings.detailConcurrency) {
            await new Promise((resolve) => setTimeout(resolve, activeDialog || mutationInProgress ? 500 : 100));
            continue;
          }
          const item = snapshot.items.find((entry) => entry.id === queue[0]);
          queue.shift();
          if (!item || detailPlan(item).count === 0) continue;
          if (await fetchProductDetails(item.id) === "stop") stopped = true;
          completed += 1;
          showProgress();
        }
      };
      await Promise.all(Array.from({ length: settings.detailConcurrency }, worker));
      if (generation === detailGeneration && grid.isConnected) {
        detailsSettled = true;
        refreshGenreOptions();
        apply({ persist: false });
      }
    }
    function onCacheRemoved(key) {
      if (key !== SALE_DETAILS_KEY && key !== CATALOG_DETAILS_KEY) return;
      cacheGeneration += 1;
      if (key === SALE_DETAILS_KEY) detailsById = new Map();
      else catalogById = new Map();
      detailMessages.clear();
      renderAllSaleDetails();
      refreshGenreOptions();
      apply({ persist: false });
    }
    function onCachePurged() {
      cacheGeneration += 1;
      detailsById = new Map();
      catalogById = new Map();
      detailMessages.clear();
      renderAllSaleDetails();
      refreshGenreOptions();
      apply({ persist: false });
    }
    return {
      apply, cards, grid, toolbar, hostContainer, initializeSaleDetails, onCacheRemoved, onCachePurged,
      receiveProductDetails, showPublicReadStop,
    };
  }

  function mountEmptyReconciliation(snapshot, main, signature) {
    const copy = core.translations(snapshot.locale);
    const toolbar = element("section", {
      id: TOOLBAR_ID, className: "bpw-toolbar", "aria-label": copy.title,
    });
    toolbar.append(element("h2", { className: "bpw-title" }, copy.productTitle));
    main.prepend(toolbar);
    main.classList.add("bpw-theme-host");
    main.dataset.bpwTheme = theme;
    const view = { main, list: null, pairs: [], signature, toolbar, snapshot, apply: () => {} };
    mounted = view;
    settingsApi?.load().then((value) => {
      if (mounted === view) setTheme(value.theme);
    });
    showReconciliation(snapshot, copy, toolbar);
    document.documentElement.dataset.betterPlaystationWishlistBuild = BUILD;
  }

  function bootstrap() {
    if (mutationInProgress) return;
    if (!core.isWishlistUrl(location.href)) {
      teardown();
      return;
    }
    try {
      const locale = document.documentElement.lang || "en-GB";
      const snapshot = core.normalizeSnapshot(readNextData(), locale);
      const signature = core.snapshotSignature(snapshot);
      const main = document.querySelector('main[data-qa="wishlist"]');
      const lists = [...document.querySelectorAll('main[data-qa="wishlist"] section[data-qa="wishlist-list"] ul')];
      const list = lists.length === 1 ? lists[0] : null;
      reconcileSelection(snapshot.items);
      if (snapshot.items.length === 0) {
        const sameEmptyMount = mounted && mounted.list === null && mounted.signature === signature &&
          mounted.toolbar.isConnected;
        if (sameEmptyMount) return;
        teardown();
        if (main && hasReconciliation()) mountEmptyReconciliation(snapshot, main, signature);
        return;
      }
      if (!list) {
        teardown();
        return;
      }
      const rows = [...list.querySelectorAll(":scope > li.wishlist-list__item")];
      const pairs = core.matchItemsToRows(snapshot.items, rows);
      const sameMount = mounted && mounted.main === main && mounted.list === list && mounted.pairs.length === pairs.length &&
        mounted.pairs.every(({ item, row }, index) => item.id === pairs[index].item.id && row === pairs[index].row) &&
        mounted.signature === signature && mounted.toolbar.isConnected && mounted.grid?.isConnected;
      if (sameMount) {
        if (!list.classList.contains(NATIVE_HIDDEN_CLASS)) list.classList.add(NATIVE_HIDDEN_CLASS);
        return;
      }

      teardown();
      mounted = { main, list, pairs, signature, toolbar: element("div"), grid: null, snapshot };
      const view = createManagedView(snapshot, pairs, list, main);
      mounted.apply = view.apply;
      mounted.cards = view.cards;
      mounted.grid = view.grid;
      mounted.toolbar = view.toolbar;
      mounted.hostContainer = view.hostContainer;
      mounted.onCacheRemoved = view.onCacheRemoved;
      mounted.onCachePurged = view.onCachePurged;
      mounted.receiveProductDetails = view.receiveProductDetails;
      mounted.showPublicReadStop = view.showPublicReadStop;
      view.initializeSaleDetails();
      captureSubscriptionSummary();
      document.documentElement.dataset.betterPlaystationWishlistBuild = BUILD;
    } catch {
      teardown();
    }
  }

  function scheduleBootstrap() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      bootstrap();
    }, 50);
  }

  const observer = new MutationObserver((records) => {
    if (!core.isWishlistUrl(location.href) || mutationInProgress) return;
    if (!mounted || (mounted.list && !mounted.list.isConnected) || !mounted.toolbar.isConnected) {
      scheduleBootstrap();
      return;
    }
    const nextData = document.getElementById("__NEXT_DATA__");
    const relevant = records.some((record) => {
      const target = record.target.nodeType === Node.TEXT_NODE ? record.target.parentElement : record.target;
      return target === document.documentElement || target === nextData || target === mounted.main ||
        target === mounted.hostContainer ||
        (mounted.list && (mounted.list === target || mounted.list.contains(target)));
    });
    if (relevant) scheduleBootstrap();
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "href", "lang", "style"],
    characterData: true,
    childList: true,
    subtree: true,
  });
  settingsApi?.subscribe((value) => setTheme(value.theme));
  if (typeof chrome === "object" && chrome.storage?.onChanged?.addListener) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local") return;
      const settingKeys = new Set(Object.entries(settingsApi?.STORAGE_KEYS || {})
        .filter(([field]) => field !== "theme").map(([, key]) => key));
      if (Object.keys(changes).some((key) => settingKeys.has(key))) {
        if (!mutationInProgress && core.isWishlistUrl(location.href)) {
          teardown();
          scheduleBootstrap();
        }
        return;
      }
      if (Object.hasOwn(changes, CACHE_PURGE_EPOCH_KEY) &&
          core.cachePurgeEpoch(changes[CACHE_PURGE_EPOCH_KEY]?.newValue) !== null) {
        mounted?.onCachePurged?.();
        return;
      }
      for (const key of [SALE_DETAILS_KEY, CATALOG_DETAILS_KEY]) {
        const change = changes[key];
        if (Object.hasOwn(changes, key) &&
            (change?.newValue === undefined || core.isCachePurgeTombstone(change.newValue))) {
          mounted?.onCacheRemoved?.(key);
        }
      }
    });
  }
  setInterval(() => {
    if (mutationInProgress) return;
    const onRoute = core.isWishlistUrl(location.href);
    if ((mounted && !onRoute) || (onRoute && (!mounted || !mounted.toolbar.isConnected ||
        (mounted.list && (!mounted.list.isConnected || !mounted.grid?.isConnected))))) {
      scheduleBootstrap();
    }
  }, 500);
  bootstrap();
})();
