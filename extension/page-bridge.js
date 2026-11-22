(() => {
  "use strict";

  const SOURCE = "better-playstation-wishlist";
  const MUTATION_VERSION = 1;
  const PRODUCT_DETAIL_VERSION = 4;
  const RECOVERY_KEY = "betterPlayStationWishlist.recoveryIds.v1";
  const RECOVERY_SCOPE_KEY = "betterPlayStationWishlist.recoveryScope.v1";
  const STOP_KEY = "betterPlayStationWishlist.mutationStopped.v1";
  const RECONCILIATION_KEY = "betterPlayStationWishlist.reconciliation.v1";
  const DETAIL_FETCH_TIMEOUT_MS = 25000;
  const DETAIL_RESPONSE_MAX_CHARS = 1000000;
  const STORE_GRAPHQL_ENDPOINT = "https://web.np.playstation.com/api/graphql/v1/op";
  const WCA_CLIENT_VERSION = "3.46.0-3.0";
  const WCA_APP_VERSION = "@sie-private/web-commerce-anywhere/3.46.0-3.0-579674b72a6c0620569c0038239e2829ba6778b3";
  let mutationInFlight = false;
  let detailsInFlight = 0;
  let stoppedCode = null;
  let detailStoppedCode = null;
  const dispatchedDetailKeys = new Set();
  const unavailableDetailContracts = new Set();

  function isWishlistRoute() {
    return location.origin === "https://library.playstation.com" && location.pathname === "/wishlist";
  }

  function isProviderId(value) {
    return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
  }

  function hasCorrelation(value, version) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    return value.source === SOURCE && value.version === version && value.direction === "request" &&
      /^[a-f0-9]{32}$/.test(value.nonce) && /^[a-f0-9-]{36}$/.test(value.requestId) &&
      isProviderId(value.itemId);
  }

  function isMutationRequest(value) {
    return Object.keys(value || {}).sort().join(",") ===
      "direction,itemId,nonce,operation,requestId,source,version" &&
      hasCorrelation(value, MUTATION_VERSION) &&
      (value.operation === "remove" || value.operation === "add");
  }

  function isProductDetailRequest(value) {
    return Object.keys(value || {}).sort().join(",") ===
      "direction,includeGameInfo,includeGameTitle,includeSaleDetails,itemId,nonce,operation,requestId,source,version" &&
      hasCorrelation(value, PRODUCT_DETAIL_VERSION) && value.operation === "fetch-product-details" &&
      typeof value.includeSaleDetails === "boolean" && typeof value.includeGameInfo === "boolean" &&
      typeof value.includeGameTitle === "boolean" &&
      (value.includeSaleDetails || value.includeGameInfo || value.includeGameTitle);
  }

  function isSubscriptionSummaryRequest(value) {
    return Object.keys(value || {}).sort().join(",") === "direction,nonce,operation,requestId,source,version" &&
      value.source === SOURCE && value.version === PRODUCT_DETAIL_VERSION && value.direction === "request" &&
      /^[a-f0-9]{32}$/.test(value.nonce) && /^[a-f0-9-]{36}$/.test(value.requestId) &&
      value.operation === "read-subscription-summary";
  }

  function respondMutation(request, status, code, itemId = null) {
    window.postMessage({
      source: SOURCE, version: MUTATION_VERSION, direction: "response", nonce: request.nonce,
      requestId: request.requestId, operation: request.operation, status, code, itemId,
    }, location.origin);
  }

  function respondProductDetail(request, status, code, details) {
    const response = {
      source: SOURCE, version: PRODUCT_DETAIL_VERSION, direction: "response", nonce: request.nonce,
      requestId: request.requestId, operation: request.operation, status, code,
    };
    if (status === "success") response.details = details;
    window.postMessage(response, location.origin);
  }

  function wishlistEntities() {
    const source = document.getElementById("__NEXT_DATA__")?.textContent;
    if (!source) throw new Error("Missing hydration state");
    const state = JSON.parse(source).props?.apolloState;
    const references = state?.ROOT_QUERY?.storeWishlistSecure;
    if (!state || !Array.isArray(references)) throw new Error("Missing wishlist cache");
    const entities = new Map();
    for (const reference of references) {
      const entity = reference && typeof reference.__ref === "string" ? state[reference.__ref] : null;
      if (!entity || !isProviderId(entity.id) || entities.has(entity.id) ||
          (entity.__typename !== "Product" && entity.__typename !== "Concept") ||
          reference.__ref !== `${entity.__typename}:${entity.id}`) {
        throw new Error("Invalid wishlist identity");
      }
      entities.set(entity.id, entity);
    }
    return entities;
  }

  function readRecoveryIds() {
    const parsed = JSON.parse(sessionStorage.getItem(RECOVERY_KEY) || "[]");
    if (!Array.isArray(parsed) || !parsed.every(isProviderId) || new Set(parsed).size !== parsed.length) {
      throw new Error("Invalid recovery state");
    }
    return new Set(parsed);
  }

  function writeRecoveryIds(ids) {
    sessionStorage.setItem(RECOVERY_KEY, JSON.stringify([...ids]));
  }

  function readRecoveryScope(recoveryIds) {
    const raw = sessionStorage.getItem(RECOVERY_SCOPE_KEY);
    if (raw === null) return new Set(recoveryIds);
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.every(isProviderId) || new Set(parsed).size !== parsed.length ||
        [...recoveryIds].some((id) => !parsed.includes(id))) {
      throw new Error("Invalid recovery scope");
    }
    return new Set(parsed);
  }

  function writeRecoveryScope(ids) {
    sessionStorage.setItem(RECOVERY_SCOPE_KEY, JSON.stringify([...ids]));
  }

  function journalAllows(request, currentEntities, recoveryIds, recoveryScope) {
    const value = JSON.parse(sessionStorage.getItem(RECONCILIATION_KEY) || "null");
    if (value?.version === 2) {
      return value.operation === request.operation && value.status === "pending" && value.code === null &&
        Array.isArray(value.targets) && value.targets.length === 1 && value.targets[0]?.id === request.itemId
        ? { targets: [{ ...value.targets[0], status: "pending" }], index: 0 }
        : null;
    }
    if (value?.version !== 3 || value.operation !== request.operation || value.status !== "pending" ||
        value.code !== null || !Array.isArray(value.targets) || value.targets.length < 1) {
      return null;
    }
    const allowedStatuses = new Set(["queued", "pending", "success", "failed", "ambiguous", "stop", "cancelled"]);
    if (value.targets.some((target) => !isProviderId(target?.id) || !allowedStatuses.has(target.status) ||
        (target.code !== null && typeof target.code !== "string")) ||
        new Set(value.targets.map((target) => target.id)).size !== value.targets.length) return null;
    const pending = value.targets
      .map((target, index) => ({ target, index }))
      .filter(({ target }) => target.status === "pending");
    if (pending.length !== 1 || pending[0].target.id !== request.itemId) return null;
    const index = pending[0].index;
    if (value.targets.slice(0, index).some((target) => target.status !== "success") ||
        value.targets.slice(index + 1).some((target) => target.status !== "queued")) return null;
    if (request.operation === "remove") {
      if (value.targets.length > currentEntities.size ||
          value.targets.some((target) => !currentEntities.has(target.id))) return null;
    } else if (value.targets.length > recoveryScope.size ||
        value.targets.some((target) => !recoveryScope.has(target.id))) {
      return null;
    }
    return { targets: value.targets, index };
  }

  function name(value) {
    return { kind: "Name", value };
  }

  function mutationDocument(operationName, variableName, inputType, fieldName) {
    return {
      kind: "Document",
      definitions: [{
        kind: "OperationDefinition", operation: "mutation", name: name(operationName),
        variableDefinitions: [{
          kind: "VariableDefinition",
          variable: { kind: "Variable", name: name(variableName) },
          type: { kind: "NamedType", name: name(inputType) }, directives: [],
        }],
        directives: [],
        selectionSet: {
          kind: "SelectionSet",
          selections: [{
            kind: "Field", name: name(fieldName), arguments: [{
              kind: "Argument", name: name("input"),
              value: { kind: "Variable", name: name(variableName) },
            }], directives: [],
            selectionSet: {
              kind: "SelectionSet", selections: [{
                kind: "Field", name: name("itemId"), arguments: [], directives: [],
              }],
            },
          }],
        },
      }],
    };
  }

  const REMOVE_DOCUMENT = mutationDocument(
    "removeWishlistItem", "wishlistItem", "StoreWishlistRemoveItemInput", "storeWishlistRemoveItem"
  );
  const ADD_DOCUMENT = mutationDocument(
    "wcaAddItemToStoreWishlist", "input", "StoreWishlistAddItemInput", "storeWishlistAddItem"
  );

  function stopCode(error) {
    const status = Number(error?.networkError?.statusCode || error?.networkError?.status ||
      error?.statusCode || error?.status);
    if (status === 401) return "STOP_UNAUTHENTICATED";
    if (status === 403) return "STOP_FORBIDDEN";
    if (status === 429) return "STOP_RATE_LIMITED";
    const codes = (error?.graphQLErrors || []).map((entry) => String(entry?.extensions?.code || ""));
    const messages = (error?.graphQLErrors || []).map((entry) => String(entry?.message || ""));
    if (codes.some((code) => /401|unauthenticated|unauthorized|jwt|token.?expired|session.?expired/i.test(code)) ||
        messages.some((message) => /not authenticated|unauthenticated|unauthorized|sign.?in|log.?in|jwt|token.?expired|session.?expired/i.test(message))) {
      return "STOP_UNAUTHENTICATED";
    }
    if (codes.some((code) => /403|forbidden/i.test(code))) return "STOP_FORBIDDEN";
    if (codes.some((code) => /429|rate.?limit/i.test(code))) return "STOP_RATE_LIMITED";
    return "MUTATION_AMBIGUOUS";
  }

  function persistStop(code) {
    stoppedCode = code;
    try {
      localStorage.setItem(STOP_KEY, code);
    } catch {
      // The in-memory bridge remains stopped for this document.
    }
  }

  function httpStatus(error) {
    const status = Number(error?.networkError?.statusCode || error?.networkError?.status ||
      error?.statusCode || error?.status);
    return Number.isInteger(status) ? status : null;
  }

  function isContractError(error) {
    const status = httpStatus(error);
    if (status === 400 || status === 404) return true;
    return (error?.graphQLErrors || []).some((entry) => {
      const code = String(entry?.extensions?.code || "");
      const message = String(entry?.message || "");
      return /GRAPHQL_VALIDATION_FAILED|VALIDATION_FAILED|PERSISTED_?QUERY_?NOT_?FOUND/i.test(code) ||
        /cannot query field|unknown argument|unknown type|variable .* was not provided|persisted.?query.?not.?found/i.test(message);
    });
  }

  function safeText(value) {
    return typeof value === "string" && value.length > 0 && value.length <= 256 ? value : null;
  }

  function normalizedOptionalText(value, maximum = 256) {
    if (value === null || value === undefined || value === "") return null;
    if (typeof value !== "string" || value.length > maximum || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new Error("Invalid text");
    }
    return value;
  }

  function normalizedTextArray(value, maximumItems = 64, maximumLength = 128) {
    if (value === null || value === undefined) return [];
    if (!Array.isArray(value) || value.length > maximumItems) throw new Error("Invalid text array");
    const output = [];
    const seen = new Set();
    for (const entry of value) {
      const text = normalizedOptionalText(entry, maximumLength);
      if (!text) throw new Error("Invalid text array");
      if (!seen.has(text)) {
        seen.add(text);
        output.push(text);
      }
    }
    return output;
  }

  function normalizedServiceBranding(value) {
    const values = normalizedTextArray(value, 8, 64);
    if (values.some((entry) => !/^[A-Za-z0-9_-]+$/.test(entry))) {
      throw new Error("Invalid service branding");
    }
    return values;
  }

  function hydratedSalePrice(entity) {
    const price = entity?.price;
    const discountText = safeText(price?.discountText);
    const match = discountText?.match(/^-?(\d{1,3})%$/);
    const discount = match ? Number(match[1]) : 0;
    const basePrice = safeText(price?.basePrice);
    const discountedPrice = safeText(price?.discountedPrice);
    if (!basePrice || !discountedPrice || !Number.isInteger(discount) || discount < 1 || discount > 100) {
      return null;
    }
    return {
      basePrice, discountedPrice, discountText,
      fingerprint: JSON.stringify([basePrice, discountedPrice, discountText]),
    };
  }

  function normalizedEndTime(value, now) {
    if (value === null || value === undefined || value === "") return null;
    let milliseconds;
    if (typeof value === "number") {
      if (!Number.isSafeInteger(value)) throw new Error("Invalid end time");
      milliseconds = value;
    } else if (typeof value === "string" && /^\d{10,16}$/.test(value)) {
      milliseconds = Number(value);
      if (!Number.isSafeInteger(milliseconds)) throw new Error("Invalid end time");
    } else {
      throw new Error("Invalid end time");
    }
    if (milliseconds > 8640000000000000) throw new Error("Invalid end time");
    return milliseconds > now ? milliseconds : null;
  }

  function normalizedHistory(value) {
    if (value === null || value === undefined) {
      return { lowestRecentPriceText: null, launchPrice: null };
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Invalid price history");
    }
    let lowestRecentPriceText = null;
    if (value.lowestRecentPrice !== null && value.lowestRecentPrice !== undefined) {
      lowestRecentPriceText = safeText(value.lowestRecentPrice);
      if (!lowestRecentPriceText) throw new Error("Invalid recent price");
    }
    let launchPrice = null;
    if (value.launchPrice !== null && value.launchPrice !== undefined) {
      if (!value.launchPrice || typeof value.launchPrice !== "object" || Array.isArray(value.launchPrice)) {
        throw new Error("Invalid launch price");
      }
      const price = safeText(value.launchPrice.price);
      const startDate = safeText(value.launchPrice.startDate);
      if (!price || !startDate) throw new Error("Invalid launch price");
      launchPrice = { price, startDate };
    }
    return { lowestRecentPriceText, launchPrice };
  }

  function normalizeMatchedPrice(value, meta, now) {
    const history = normalizedHistory(value.history);
    const normalized = {
      saleEndMs: normalizedEndTime(value.endTime, now),
      lowestRecentPriceText: history.lowestRecentPriceText,
      launchPrice: history.launchPrice,
    };
    if (meta !== null && meta !== undefined &&
        (!meta || typeof meta !== "object" || Array.isArray(meta))) {
      throw new Error("Invalid CTA metadata");
    }
    return {
      ...normalized,
      playabilityDate: normalizedOptionalText(meta?.playabilityDate, 64),
      serviceBranding: normalizedServiceBranding(value.serviceBranding),
      upsellText: normalizedOptionalText(value.displayUpsellText),
      tierLabel: normalizedOptionalText(value.tierLabel, 128),
      membershipType: normalizedOptionalText(value.membershipType, 128),
      upSellService: normalizedOptionalText(meta?.upSellService, 128),
    };
  }

  function normalizeDetailResult(request, kind, hydratedPrice, result, fetchedAt) {
    let product;
    if (kind === "Product") {
      product = result?.data?.productRetrieve;
      if (!product || product.__typename !== "Product" || product.id !== request.itemId) {
        return { code: "IDENTITY_MISMATCH" };
      }
    } else {
      const concept = result?.data?.conceptRetrieve;
      if (!concept || concept.__typename !== "Concept" || concept.id !== request.itemId) {
        return { code: "IDENTITY_MISMATCH" };
      }
      product = concept.defaultProduct;
      if (!product || product.__typename !== "Product" || !isProviderId(product.id)) {
        return { code: "DEFAULT_PRODUCT_INVALID" };
      }
    }
    if (!Array.isArray(product.webctas)) return { code: "INVALID_DETAIL_RESPONSE" };

    const candidates = [];
    for (const cta of product.webctas) {
      const price = cta?.price;
      if (!price || typeof price !== "object" || Array.isArray(price)) continue;
      if (price.basePrice === hydratedPrice.basePrice &&
          price.discountedPrice === hydratedPrice.discountedPrice) {
        candidates.push({ price, meta: cta?.meta });
      }
    }
    if (candidates.length === 0) return { code: "PRICE_MISMATCH" };

    let selected;
    try {
      if (candidates.length === 1) {
        selected = normalizeMatchedPrice(candidates[0].price, candidates[0].meta, fetchedAt);
      } else {
        const labelMatches = candidates.filter(({ price }) =>
          price.displayDiscountText === hydratedPrice.discountText
        );
        if (labelMatches.length === 1) {
          selected = normalizeMatchedPrice(labelMatches[0].price, labelMatches[0].meta, fetchedAt);
        } else {
          const normalized = candidates.map(({ price, meta }) =>
            normalizeMatchedPrice(price, meta, fetchedAt)
          );
          const tuple = JSON.stringify(normalized[0]);
          if (normalized.some((match) => JSON.stringify(match) !== tuple)) {
            return { code: "PRICE_CONFLICT" };
          }
          selected = normalized[0];
        }
      }
    } catch {
      return { code: "INVALID_DETAIL_RESPONSE" };
    }
    return { details: {
      itemId: request.itemId,
      kind,
      saleEndMs: selected.saleEndMs,
      lowestRecentPriceText: selected.lowestRecentPriceText,
      launchPrice: selected.launchPrice,
      playabilityDate: selected.playabilityDate,
      serviceBranding: selected.serviceBranding,
      upsellText: selected.upsellText,
      tierLabel: selected.tierLabel,
      membershipType: selected.membershipType,
      upSellService: selected.upSellService,
      fetchedAt,
      priceFingerprint: hydratedPrice.fingerprint,
    } };
  }

  function normalizedReleaseDate(value) {
    if (value === null || value === undefined) {
      return { releaseDate: null, releaseDateType: null };
    }
    if (typeof value === "string") {
      return { releaseDate: normalizedOptionalText(value, 128), releaseDateType: null };
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Invalid release date");
    }
    return {
      releaseDate: normalizedOptionalText(value.value, 128),
      releaseDateType: normalizedOptionalText(value.type, 64),
    };
  }

  function normalizedRoot(request, kind, result) {
    const root = kind === "Product" ? result?.data?.productRetrieve : result?.data?.conceptRetrieve;
    if (!root || typeof root !== "object" || Array.isArray(root) || root.id !== request.itemId) {
      return { code: "IDENTITY_MISMATCH" };
    }
    return { root };
  }

  function normalizedGenres(value) {
    if (value === null || value === undefined) return [];
    if (!Array.isArray(value) || value.length > 32) throw new Error("Invalid genres");
    return normalizedTextArray(value.map((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        throw new Error("Invalid genre");
      }
      return entry.value;
    }), 32, 128);
  }

  function normalizedPlatformLanguages(value, property) {
    if (value === null || value === undefined) return [];
    if (!Array.isArray(value) || value.length > 32) throw new Error("Invalid platform languages");
    const output = [];
    for (const entry of value) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        throw new Error("Invalid platform languages");
      }
      // Live GameInfo lists include a trailing entry with an empty platform and no languages.
      if (entry.platform === null || entry.platform === "") continue;
      if (!normalizedOptionalText(entry.platform, 32)) throw new Error("Invalid platform languages");
      output.push(...normalizedTextArray(entry[property], 64, 128));
    }
    return output;
  }

  function uniqueStrings(values) {
    return [...new Set(values)];
  }

  function normalizeGameInfoResult(request, kind, result) {
    const normalized = normalizedRoot(request, kind, result);
    if (!normalized.root) return normalized;
    const root = normalized.root;
    let source = root;
    if (kind === "Concept" && root.defaultProduct !== null && root.defaultProduct !== undefined) {
      if (!root.defaultProduct || typeof root.defaultProduct !== "object" ||
          Array.isArray(root.defaultProduct) || !isProviderId(root.defaultProduct.id)) {
        return { code: "DEFAULT_PRODUCT_INVALID" };
      }
      source = root.defaultProduct;
    }
    try {
      const release = normalizedReleaseDate(source.releaseDate);
      return { details: {
        releaseDate: release.releaseDate,
        releaseDateType: release.releaseDateType,
        publisherName: normalizedOptionalText(source.publisherName),
        genres: normalizedGenres(source.localizedGenres),
        screenLanguages: uniqueStrings([
          ...normalizedTextArray(source.screenLanguages),
          ...normalizedPlatformLanguages(source.screenLanguagesByPlatform, "screenLanguages"),
        ]),
        spokenLanguages: uniqueStrings([
          ...normalizedTextArray(source.spokenLanguages),
          ...normalizedPlatformLanguages(source.spokenLanguagesByPlatform, "spokenLanguages"),
        ]),
      } };
    } catch {
      return { code: "INVALID_DETAIL_RESPONSE" };
    }
  }

  function normalizedRating(value) {
    if (value === null || value === undefined) return null;
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        typeof value.averageRating !== "number" || !Number.isFinite(value.averageRating) ||
        value.averageRating < 0 || value.averageRating > 5 ||
        !Number.isSafeInteger(value.totalRatingsCount) || value.totalRatingsCount < 0) {
      throw new Error("Invalid rating");
    }
    return { average: value.averageRating, count: value.totalRatingsCount };
  }

  function normalizedEnhancedGraphics(value) {
    if (value === null || value === undefined) return false;
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Invalid compatibility notices");
    }
    let enhanced = false;
    for (const platform of ["PS5", "PS4"]) {
      const notices = value[platform];
      if (notices === null || notices === undefined) continue;
      if (!Array.isArray(notices) || notices.length > 32) {
        throw new Error("Invalid compatibility notices");
      }
      for (const notice of notices) {
        if (!notice || typeof notice !== "object" || Array.isArray(notice)) {
          throw new Error("Invalid compatibility notice");
        }
        const type = normalizedOptionalText(notice.type, 64);
        const noticeValue = normalizedOptionalText(notice.value, 64);
        if (!type || !noticeValue) throw new Error("Invalid compatibility notice");
        if (type === "GRAPHICS_ENHANCED" && noticeValue === "true") enhanced = true;
      }
    }
    return enhanced;
  }

  function normalizeGameTitleResult(request, kind, result) {
    const normalized = normalizedRoot(request, kind, result);
    if (!normalized.root) return normalized;
    const root = normalized.root;
    let source = root;
    if (kind === "Concept" && root.defaultProduct !== null && root.defaultProduct !== undefined) {
      if (!root.defaultProduct || typeof root.defaultProduct !== "object" ||
          Array.isArray(root.defaultProduct) || !isProviderId(root.defaultProduct.id)) {
        return { code: "DEFAULT_PRODUCT_INVALID" };
      }
      source = root.defaultProduct;
    }
    try {
      const release = normalizedReleaseDate(source.releaseDate);
      let editionName = null;
      if (source.edition !== null && source.edition !== undefined) {
        if (!source.edition || typeof source.edition !== "object" || Array.isArray(source.edition)) {
          throw new Error("Invalid edition");
        }
        editionName = normalizedOptionalText(source.edition.name);
      }
      return { details: {
        releaseDate: release.releaseDate,
        releaseDateType: release.releaseDateType,
        publisherName: normalizedOptionalText(source.publisherName),
        editionName,
        rating: normalizedRating(source.starRating),
        enhancedGraphics: normalizedEnhancedGraphics(source.compatibilityNoticesByPlatform),
      } };
    } catch {
      return { code: "INVALID_DETAIL_RESPONSE" };
    }
  }

  const READ_OPERATION_NAMES = Object.freeze({
    saleDetails: "saleDetails",
    gameInfo: "gameInfo",
    gameTitle: "gameTitle",
  });

  const READ_CONTRACTS = Object.freeze({
    [`${READ_OPERATION_NAMES.saleDetails}:Product`]: Object.freeze({
      operationName: "productRetrieveForCtasWithPrice",
      variableName: "productId",
      sha256Hash: "1f0ca607e170abbfb7d67bd76c9bbc97f21fe2e807be49e5fe764e14566cb605",
    }),
    [`${READ_OPERATION_NAMES.saleDetails}:Concept`]: Object.freeze({
      operationName: "conceptRetrieveForCtasWithPrice",
      variableName: "conceptId",
      sha256Hash: "c47dab9bb8162ee451bc6f0d8c2e8738ab48c8dd7c50dbe2b30f441c1b8ca119",
    }),
    [`${READ_OPERATION_NAMES.gameInfo}:Product`]: Object.freeze({
      operationName: "productRetrieveForGameInfo",
      variableName: "productId",
      sha256Hash: "da59d24d2613a86618cf6417bd16856da44658a3175d2edf0337d9a0e3186539",
    }),
    [`${READ_OPERATION_NAMES.gameInfo}:Concept`]: Object.freeze({
      operationName: "conceptRetrieveForGameInfo",
      variableName: "conceptId",
      sha256Hash: "156bf37e6d6091b4d584ebf5f430a65e818b6120525dd82a0745352d21619da6",
    }),
    [`${READ_OPERATION_NAMES.gameTitle}:Product`]: Object.freeze({
      operationName: "productRetrieveForGameTitle",
      variableName: "productId",
      sha256Hash: "bafb20a58cc7ef3f5f093047b105e041a09f72e1cfa32b7538901b986275e573",
    }),
    [`${READ_OPERATION_NAMES.gameTitle}:Concept`]: Object.freeze({
      operationName: "conceptRetrieveForGameTitle",
      variableName: "conceptId",
      sha256Hash: "d244286e38044363f1fb6707f719d41558c74542fc421503a38124ca87068812",
    }),
  });

  function detailKey(operation, kind, itemId) {
    return `${operation}:${kind}:${itemId}`;
  }

  function detailContractKey(operation, kind) {
    return `${operation}:${kind}`;
  }

  function storeLocale() {
    const value = document.documentElement?.lang;
    if (typeof value !== "string" || value.length > 32 ||
        !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){1,2}$/.test(value)) {
      throw new Error("Invalid Store locale");
    }
    return value;
  }

  function detailFetchOptions(operation, kind, itemId) {
    const contract = READ_CONTRACTS[detailContractKey(operation, kind)];
    if (!contract) throw new Error("Invalid detail operation");
    const locale = storeLocale();
    const variables = { [contract.variableName]: itemId };
    const extensions = { persistedQuery: { version: 1, sha256Hash: contract.sha256Hash } };
    const url = `${STORE_GRAPHQL_ENDPOINT}?extensions=${encodeURIComponent(JSON.stringify(extensions))}` +
      `&operationName=${encodeURIComponent(contract.operationName)}` +
      `&variables=${encodeURIComponent(JSON.stringify(variables))}`;
    return {
      url,
      options: {
        method: "GET",
        mode: "cors",
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        headers: {
          accept: "application/json",
          "accept-language": locale,
          "content-type": "application/json",
          "disable_query_whitelist": "false",
          "x-psn-store-locale-override": locale,
          "x-psn-app-ver": WCA_APP_VERSION,
          "apollographql-client-name": "@sie-private/web-commerce-anywhere",
          "apollographql-client-version": WCA_CLIENT_VERSION,
        },
      },
    };
  }

  async function fetchDetailResult(operation, kind, itemId, deadline) {
    const request = detailFetchOptions(operation, kind, itemId);
    const remaining = Math.min(DETAIL_FETCH_TIMEOUT_MS, deadline - Date.now());
    if (remaining <= 0) throw { detailTimeout: true };
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), remaining);
    try {
      const response = await window.fetch(request.url, { ...request.options, signal: controller.signal });
      if (!response || !Number.isInteger(response.status) || typeof response.ok !== "boolean" ||
          typeof response.text !== "function") {
        throw { detailInvalidResponse: true };
      }
      if (!response.ok) throw { status: response.status };
      // The body is the contract: an HTML challenge fails JSON.parse below and stops reads for
      // the document. Content-type is deliberately ignored, since a valid JSON body under an
      // unexpected media type is harmless and Sony's live header has not been recorded.
      const text = await response.text();
      if (typeof text !== "string" || text.length < 2 || text.length > DETAIL_RESPONSE_MAX_CHARS) {
        throw { detailInvalidResponse: true };
      }
      let result;
      try {
        result = JSON.parse(text);
      } catch {
        throw { detailInvalidResponse: true };
      }
      if (!result || typeof result !== "object" || Array.isArray(result)) {
        throw { detailInvalidResponse: true };
      }
      return result;
    } catch (error) {
      if (controller.signal.aborted) throw { detailTimeout: true };
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  function normalizeOperationResult(operation, request, kind, hydratedPrice, result, fetchedAt) {
    if (operation === READ_OPERATION_NAMES.saleDetails) {
      return normalizeDetailResult(request, kind, hydratedPrice, result, fetchedAt);
    }
    if (operation === READ_OPERATION_NAMES.gameInfo) {
      return normalizeGameInfoResult(request, kind, result);
    }
    return normalizeGameTitleResult(request, kind, result);
  }

  function stopPublicDetailReads(code) {
    detailStoppedCode ??= code;
    return { status: "failed", code };
  }

  function classifyReadError(operation, kind, error) {
    if (error?.detailTimeout === true) return stopPublicDetailReads("DETAIL_TIMEOUT");
    if (error?.detailInvalidResponse === true) {
      return stopPublicDetailReads("DETAIL_STOP_INVALID_RESPONSE");
    }
    const stop = stopCode(error);
    if (stop.startsWith("STOP_")) return stopPublicDetailReads(`DETAIL_${stop}`);
    if (isContractError(error)) {
      unavailableDetailContracts.add(detailContractKey(operation, kind));
      return { status: "failed", code: "CONTRACT_UNAVAILABLE" };
    }
    return { status: "failed", code: "DETAIL_UNAVAILABLE" };
  }

  async function dispatchDetailOperation(operation, request, kind, hydratedPrice, deadline) {
    const key = detailKey(operation, kind, request.itemId);
    // Recorded synchronously, before the first await, so concurrent duplicate requests
    // cannot both dispatch the same read.
    dispatchedDetailKeys.add(key);
    try {
      const result = await fetchDetailResult(operation, kind, request.itemId, deadline);
      if (Array.isArray(result?.errors) && result.errors.length) {
        return classifyReadError(operation, kind, { graphQLErrors: result.errors });
      }
      const normalized = normalizeOperationResult(
        operation, request, kind, hydratedPrice, result, Date.now()
      );
      return normalized.details
        ? { status: "success", code: "OK", details: normalized.details }
        : { status: "failed", code: normalized.code };
    } catch (error) {
      return classifyReadError(operation, kind, error);
    }
  }

  function currentDetailEntity(request, kind) {
    if (!isWishlistRoute()) return { code: "WRONG_ROUTE" };
    const entity = wishlistEntities().get(request.itemId);
    if (!entity) return { code: "NOT_CURRENT_MEMBER" };
    if (entity.__typename !== kind) return { code: "IDENTITY_MISMATCH" };
    return { entity };
  }

  async function handleMutation(request) {
    if (!isWishlistRoute()) {
      respondMutation(request, "failed", "WRONG_ROUTE");
      return;
    }
    if (mutationInFlight || detailsInFlight > 0) {
      respondMutation(request, "failed", "BUSY");
      return;
    }

    let recoveryIds;
    let recoveryScope;
    try {
      const stopped = stoppedCode || localStorage.getItem(STOP_KEY);
      if (stopped) {
        respondMutation(request, "stop", stopped);
        return;
      }
      const currentEntities = wishlistEntities();
      recoveryIds = readRecoveryIds();
      writeRecoveryIds(recoveryIds);
      recoveryScope = readRecoveryScope(recoveryIds);
      const journal = journalAllows(request, currentEntities, recoveryIds, recoveryScope);
      if (!journal) {
        respondMutation(request, "failed", "RECONCILIATION_REQUIRED");
        return;
      }
      const journalIds = new Set(journal.targets.map((target) => target.id));
      if ([...recoveryIds].some((id) => !journalIds.has(id))) {
        respondMutation(request, "failed", "RECOVERY_PENDING");
        return;
      }
      if (request.operation === "add" && !recoveryIds.has(request.itemId)) {
        respondMutation(request, "failed", "NOT_RECOVERY_MEMBER");
        return;
      }
      if (request.operation === "remove") {
        const expectedRecovery = new Set(journal.targets
          .filter((target) => target.status === "success").map((target) => target.id));
        if (expectedRecovery.size !== recoveryIds.size ||
            [...expectedRecovery].some((id) => !recoveryIds.has(id))) {
          respondMutation(request, "failed", "RECOVERY_PENDING");
          return;
        }
      } else {
        const expectedRecovery = new Set(journal.targets
          .filter((target) => target.status === "queued" || target.status === "pending")
          .map((target) => target.id));
        if (expectedRecovery.size !== recoveryIds.size ||
            [...expectedRecovery].some((id) => !recoveryIds.has(id))) {
          respondMutation(request, "failed", "RECOVERY_PENDING");
          return;
        }
      }
      if (request.operation === "remove" && !currentEntities.has(request.itemId)) {
        respondMutation(request, "failed", "NOT_CURRENT_MEMBER");
        return;
      }
      if (!window.__APOLLO_CLIENT__ || typeof window.__APOLLO_CLIENT__.mutate !== "function") {
        respondMutation(request, "failed", "CLIENT_UNAVAILABLE");
        return;
      }
    } catch {
      respondMutation(request, "failed", "PRECONDITION_FAILED");
      return;
    }

    mutationInFlight = true;
    respondMutation(request, "ack", "READY");
    try {
      const removal = request.operation === "remove";
      const result = await window.__APOLLO_CLIENT__.mutate({
        mutation: removal ? REMOVE_DOCUMENT : ADD_DOCUMENT,
        variables: removal
          ? { wishlistItem: { itemId: request.itemId } }
          : { input: { itemId: request.itemId } },
      });
      if (Array.isArray(result?.errors) && result.errors.length) {
        const code = stopCode({ graphQLErrors: result.errors });
        if (code.startsWith("STOP_")) persistStop(code);
        respondMutation(request, code.startsWith("STOP_") ? "stop" : "ambiguous",
          code === "MUTATION_AMBIGUOUS" ? "GRAPHQL_ERRORS" : code);
        return;
      }
      const field = removal ? "storeWishlistRemoveItem" : "storeWishlistAddItem";
      const returnedId = result?.data?.[field]?.itemId;
      if (returnedId !== request.itemId) {
        respondMutation(request, "ambiguous", "IDENTITY_MISMATCH");
        return;
      }
      if (removal) {
        recoveryIds.add(request.itemId);
        recoveryScope.add(request.itemId);
      } else {
        recoveryIds.delete(request.itemId);
        if (recoveryIds.size === 0) recoveryScope.clear();
      }
      try {
        writeRecoveryScope(recoveryScope);
        writeRecoveryIds(recoveryIds);
      } catch {
        respondMutation(request, "ambiguous", "RECOVERY_STATE_FAILED");
        return;
      }
      respondMutation(request, "success", "OK", returnedId);
    } catch (error) {
      const code = stopCode(error);
      if (code.startsWith("STOP_")) persistStop(code);
      respondMutation(request, code.startsWith("STOP_") ? "stop" : "ambiguous", code);
    } finally {
      mutationInFlight = false;
    }
  }

  async function handleProductDetail(request) {
    if (!isWishlistRoute()) {
      respondProductDetail(request, "failed", "WRONG_ROUTE");
      return;
    }
    if (mutationInFlight) {
      respondProductDetail(request, "failed", "BUSY");
      return;
    }

    let kind;
    let hydratedPrice;
    const failures = [];
    const requestedOperations = [];
    try {
      const stopped = stoppedCode || localStorage.getItem(STOP_KEY);
      if (stopped) {
        respondProductDetail(request, "stop", stopped);
        return;
      }
      const entity = wishlistEntities().get(request.itemId);
      if (!entity) {
        respondProductDetail(request, "failed", "NOT_CURRENT_MEMBER");
        return;
      }
      kind = entity.__typename;
      hydratedPrice = hydratedSalePrice(entity);
      if (request.includeSaleDetails) requestedOperations.push(READ_OPERATION_NAMES.saleDetails);
      if (request.includeGameInfo) requestedOperations.push(READ_OPERATION_NAMES.gameInfo);
      if (request.includeGameTitle) requestedOperations.push(READ_OPERATION_NAMES.gameTitle);
      if (detailStoppedCode) {
        respondProductDetail(request, "failed", "DETAIL_READ_STOPPED");
        return;
      }
      if (typeof window.fetch !== "function" || typeof AbortController !== "function") {
        respondProductDetail(request, "failed", "CLIENT_UNAVAILABLE");
        return;
      }
    } catch {
      respondProductDetail(request, "failed", "PRECONDITION_FAILED");
      return;
    }

    const runnable = [];
    for (const operation of requestedOperations) {
      let code = null;
      if (operation === READ_OPERATION_NAMES.saleDetails && !hydratedPrice) code = "NOT_ON_SALE";
      else if (dispatchedDetailKeys.has(detailKey(operation, kind, request.itemId))) {
        code = "ALREADY_FETCHED";
      } else if (unavailableDetailContracts.has(detailContractKey(operation, kind))) {
        code = "CONTRACT_UNAVAILABLE";
      }
      if (code) failures.push({ operation, code });
      else runnable.push(operation);
    }
    if (runnable.length === 0) {
      respondProductDetail(request, "failed", failures[0]?.code || "DETAIL_UNAVAILABLE");
      return;
    }

    // Concurrent detail reads are allowed; only mutations exclude other work.
    detailsInFlight += 1;
    try {
      respondProductDetail(request, "ack", "READY");
      const deadline = Date.now() + DETAIL_FETCH_TIMEOUT_MS;
      const successes = new Map();
      // Operations inside one request run sequentially against a shared deadline.
      for (let index = 0; index < runnable.length; index += 1) {
        const operation = runnable[index];
        if (detailStoppedCode) {
          for (const pendingOperation of runnable.slice(index)) {
            failures.push({ operation: pendingOperation, code: "DETAIL_READ_STOPPED" });
          }
          break;
        }
        const stopped = stoppedCode || localStorage.getItem(STOP_KEY);
        if (stopped) {
          respondProductDetail(request, "stop", stopped);
          return;
        }
        const current = currentDetailEntity(request, kind);
        if (!current.entity) {
          for (const pendingOperation of runnable.slice(index)) {
            failures.push({ operation: pendingOperation, code: current.code });
          }
          break;
        }
        if (operation === READ_OPERATION_NAMES.saleDetails) {
          const currentPrice = hydratedSalePrice(current.entity);
          if (!currentPrice || currentPrice.fingerprint !== hydratedPrice.fingerprint) {
            failures.push({ operation, code: "NOT_ON_SALE" });
            continue;
          }
        }
        // A concurrent request for the same product may have dispatched this operation while an
        // earlier one of ours was awaiting, so check again immediately before dispatch.
        if (dispatchedDetailKeys.has(detailKey(operation, kind, request.itemId))) {
          failures.push({ operation, code: "ALREADY_FETCHED" });
          continue;
        }
        // A sibling product may have discovered that this contract is unavailable.
        if (unavailableDetailContracts.has(detailContractKey(operation, kind))) {
          failures.push({ operation, code: "CONTRACT_UNAVAILABLE" });
          continue;
        }
        const result = await dispatchDetailOperation(
          operation, request, kind, hydratedPrice, deadline
        );
        if (result.status === "stop") {
          respondProductDetail(request, "stop", result.code);
          return;
        }
        if (result.status === "success") successes.set(operation, result.details);
        else failures.push({ operation, code: result.code });
      }

      if (successes.size === 0) {
        respondProductDetail(request, "failed", detailStoppedCode || failures[0]?.code || "DETAIL_UNAVAILABLE");
        return;
      }
      respondProductDetail(request, "success", "OK", {
        itemId: request.itemId,
        kind,
        fetchedAt: Date.now(),
        failures: failures.slice(0, 3),
        saleDetails: successes.get(READ_OPERATION_NAMES.saleDetails) || null,
        gameInfo: successes.get(READ_OPERATION_NAMES.gameInfo) || null,
        gameTitle: successes.get(READ_OPERATION_NAMES.gameTitle) || null,
      });
    } catch {
      respondProductDetail(request, "failed", "PRECONDITION_FAILED");
    } finally {
      detailsInFlight -= 1;
    }
  }

  // Read-only diagnostic: the page's own Apollo cache already holds the signed-in user's
  // subscription list (fetched by Sony's toolbar). Only allowlisted enum-like fields leave
  // this function; account identifiers and names in the same object are never read.
  function subscriptionSummary() {
    const cache = window.__APOLLO_CLIENT__?.cache?.extract?.();
    if (!cache || typeof cache !== "object") throw new Error("Missing Apollo cache");
    // Apollo versions differ: references are {__ref} or {type: "id", id} (observed live).
    const resolve = (value) => {
      if (value && typeof value.__ref === "string") return cache[value.__ref];
      if (value && value.type === "id" && typeof value.id === "string") return cache[value.id];
      return value;
    };
    const profile = resolve(cache.ROOT_QUERY?.oracleUserProfileRetrieve) ||
      cache["$ROOT_QUERY.oracleUserProfileRetrieve"];
    if (!profile || typeof profile !== "object" || !Array.isArray(profile.userSubscription)) {
      throw new Error("Missing subscription profile");
    }
    const text = (value) => typeof value === "string" && /^[A-Za-z0-9_ -]{0,64}$/.test(value) ? value : null;
    const subscriptions = profile.userSubscription.slice(0, 12).map((entry) => {
      const source = resolve(entry);
      if (!source || typeof source !== "object") throw new Error("Invalid subscription entry");
      return {
        type: text(source.subscriptionType), status: text(source.subscriptionStatus),
        tier: text(source.subscriptionTier), duration: text(source.subscriptionDuration),
        flag: text(source.subscriptionFlag), loyaltyTier: text(source.loyaltyTier),
      };
    });
    return {
      isPsPlusMember: typeof profile.isPsPlusMember === "boolean" ? profile.isPsPlusMember : null,
      subscriptions,
    };
  }

  function handleSubscriptionSummary(request) {
    if (!isWishlistRoute()) {
      respondProductDetail(request, "failed", "WRONG_ROUTE");
      return;
    }
    try {
      respondProductDetail(request, "success", "OK", subscriptionSummary());
    } catch {
      respondProductDetail(request, "failed", "SUBSCRIPTION_UNAVAILABLE");
    }
  }

  window.addEventListener("message", async (event) => {
    if (event.source !== window) return;
    if (isMutationRequest(event.data)) await handleMutation(event.data);
    else if (isProductDetailRequest(event.data)) await handleProductDetail(event.data);
    else if (isSubscriptionSummaryRequest(event.data)) handleSubscriptionSummary(event.data);
  });
})();
