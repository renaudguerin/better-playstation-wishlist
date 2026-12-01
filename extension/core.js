(function (root, factory) {
  "use strict";

  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.BetterPlayStationWishlistCore = api;
})(typeof globalThis === "object" ? globalThis : this, function () {
  "use strict";

  const SORTS = new Set([
    "original", "name-asc", "name-desc", "price-asc", "price-desc", "discount-desc", "sale-end",
    "rating-desc", "release-desc", "release-asc",
  ]);
  const MUTATION_STATUSES = new Set([
    "queued", "pending", "success", "failed", "ambiguous", "stop", "cancelled",
  ]);
  // PlayStation Plus includes every lower tier, so ranking orders both the item
  // tier and the member's plan on the same scale. "none" ranks zero.
  const PS_PLUS_TIER_RANKS = new Map([["essential", 1], ["extra", 2], ["premium", 3]]);
  const SUBSCRIPTION_FILTERS = new Set(["", "ps-plus-extra", "ps-plus-premium", "ea-play", "discount", "none"]);
  const PUBLIC_DETAIL_STOP_CODES = new Set([
    "DETAIL_READ_STOPPED", "DETAIL_STOP_FORBIDDEN", "DETAIL_STOP_INVALID_RESPONSE",
    "DETAIL_STOP_RATE_LIMITED", "DETAIL_STOP_UNAUTHENTICATED", "DETAIL_TIMEOUT",
  ]);
  const PRODUCT_DETAIL_FAILURE_CODES = new Set([
    "ALREADY_FETCHED", "BRIDGE_UNAVAILABLE", "BUSY", "CLIENT_UNAVAILABLE",
    "CONTRACT_UNAVAILABLE", "DEFAULT_PRODUCT_INVALID", "DETAIL_READ_STOPPED",
    "DETAIL_STOP_FORBIDDEN", "DETAIL_STOP_INVALID_RESPONSE", "DETAIL_STOP_RATE_LIMITED",
    "DETAIL_STOP_UNAUTHENTICATED", "DETAIL_TIMEOUT", "DETAIL_UNAVAILABLE", "IDENTITY_MISMATCH",
    "INVALID_DETAIL_RESPONSE", "NOT_CURRENT_MEMBER", "NOT_ON_SALE", "PRECONDITION_FAILED",
    "PRICE_CONFLICT", "PRICE_MISMATCH", "WRONG_ROUTE",
  ]);

  const COPY = {
    en: {
      title: "Better wishlist", productTitle: "Better Wishlist for PlayStation Store",
      support: "Enjoying this? Buy me a coffee ☕️", options: "Options",
      search: "Search wishlist", searchPlaceholder: "Search by name",
      sale: "On sale", proEnhanced: "PS5 Pro Enhanced", subscription: "Subscription offer", platform: "Platform", type: "Type",
      sort: "Sort", all: "All", original: "Original order", nameAsc: "Name A–Z",
      nameDesc: "Name Z–A", priceAsc: "Price: low to high", priceDesc: "Price: high to low",
      discountDesc: "Biggest discount", saleEnd: "Sale ending soon",
      ratingDesc: "Highest rated", releaseDesc: "Release date: newest first", releaseAsc: "Release date: oldest first",
      releaseSortHelp: "Release date sorts place partial or unknown dates last.",
      gameTitleUnavailableHelp: "PS5 Pro Enhanced filter and Highest rated sort are unavailable while ratings and PS5 Pro badge loading is off in Options.",
      gameTitleCachedOnlyHelp: "PS5 Pro Enhanced filter and Highest rated sort use cached data only while ratings and PS5 Pro badge loading is off in Options.",
      announced: "Announced", showing: "Showing {visible} of {total}",
      noMatches: "No wishlist items match these controls.", reset: "Reset",
      cancel: "Cancel", confirmTitle: "Confirm removal",
      restoreTitle: "Confirm restoration",
      confirmRemove: "Remove {count} from wishlist", removing: "Removing {current} of {total}…",
      staleSelection: "The wishlist changed. Nothing was removed.", restore: "Restore removed items",
      confirmRestore: "Restore {count} to wishlist", restoring: "Restoring {current} of {total}…",
      reconciledRemoved: "Removed {count} item(s) and confirmed the fresh wishlist.",
     
      ambiguous: "The result is uncertain. No retry was attempted; reload and verify the exact item.",
      failed: "The request was not sent. Nothing changed.", mutationsPaused: "Authenticated wishlist changes are paused after an account-safety stop.",
      storePage: "Store page", storePageFor: "{name} — Store page", detailsToggle: "Details",
      removeSelected: "Delete selected", clearSelection: "Clear selection", select: "Select", selectItem: "Select {name}",
      selectedSummary: "{visible} selected here; {hidden} selected but filtered out.",
      hiddenExcluded: "{count} selected item(s) are filtered out and will not be removed.",
      reviews: "Search reviews",
      reviewsAria: "Search reviews for {name} on Google (opens in a new tab)",
      saleDetailsFetched: "Sale details fetched; no extra price fields were returned.",
      loadingDetails: "Loading details…", detailProgress: "Loading details {done} of {total}",
      detailReadStopped: "Details loading stopped after a Store error or limit ({code}). Cached and completed results remain available.",
      genre: "Genre", subscriptionAny: "Any", subscriptionExtra: "PS Plus Extra",
      subscriptionPremium: "PS Plus Premium (incl. Extra)", subscriptionEa: "EA Play",
      subscriptionDiscount: "Member discount", subscriptionNone: "No subscription offer", dlc: "DLC", unreleased: "Unreleased",
      saleEnds: "Sale ends {date}", releasesOn: "Releases {date}", comingSoon: "Coming soon",
      productDetailsPartial: "Some details were unavailable ({codes}).",
      productDetailsFailed: "Product details unavailable. No retry was attempted.",
      productDetailsFailedReason: "Product details unavailable ({code}). No retry was attempted.",
      launchPrice: "Launch price: {price}", launchDate: "Launch date: {date}",
      playableFrom: "Playable from: {date}", subscriptionDetails: "Subscription: {details}",
      releaseDate: "Release date: {date}", publisher: "Publisher: {publisher}", typeLabel: "Type: {type}",
      genres: "Genres: {genres}", languages: "Languages: {languages}",
      spokenLanguages: "Spoken languages: {languages}", screenLanguages: "Screen languages: {languages}",
      edition: "Edition: {edition}",
      rating: "Rating: {average}/5 ({count})", enhancedGraphics: "PS5 Pro Enhanced",
      journalQueued: "Not attempted", journalPending: "Pending", journalSuccess: "Confirmed",
      journalFailed: "Not sent", journalAmbiguous: "Uncertain", journalStop: "Safety stop",
      journalCancelled: "Not attempted",
    },
    fr: {
      title: "Liste améliorée", search: "Rechercher", searchPlaceholder: "Rechercher par nom",
      sale: "En promotion", subscription: "Offre d’abonnement", platform: "Plateforme",
      unreleased: "À paraître", releasesOn: "Sortie le {date}", comingSoon: "Bientôt disponible", subscriptionAny: "Toutes",
      subscriptionPremium: "PS Plus Premium (Extra inclus)",
      subscriptionDiscount: "Remise membre", subscriptionNone: "Aucune offre d’abonnement",
      type: "Type", sort: "Trier", all: "Tout", original: "Ordre d’origine",
      nameAsc: "Nom A–Z", nameDesc: "Nom Z–A", priceAsc: "Prix croissant",
      priceDesc: "Prix décroissant", discountDesc: "Meilleure remise", announced: "Annoncé",
      showing: "{visible} sur {total}", noMatches: "Aucun élément ne correspond.", reset: "Réinitialiser",
      cancel: "Annuler",
      confirmTitle: "Confirmer la suppression", restoreTitle: "Confirmer la restauration", confirmRemove: "Supprimer {count} de la liste",
      removing: "Suppression {current} sur {total}…",
      staleSelection: "La liste a changé. Aucun élément supprimé.",
      restore: "Restaurer les éléments supprimés", confirmRestore: "Restaurer {count} élément(s)",
      restoring: "Restauration {current} sur {total}…", reconciledRemoved: "{count} élément(s) supprimé(s) et vérifié(s).",
      ambiguous: "Résultat incertain. Aucun nouvel essai ; vérifiez l’élément.",
      failed: "La requête n’a pas été envoyée. Aucun changement.", mutationsPaused: "Les modifications authentifiées sont suspendues après un arrêt de sécurité.",
      storePage: "Page Store",
    },
    de: {
      title: "Bessere Wunschliste", search: "Wunschliste durchsuchen", searchPlaceholder: "Nach Name suchen",
      sale: "Im Angebot", subscription: "Abo-Angebot", platform: "Plattform", type: "Typ",
      unreleased: "Noch nicht erschienen", releasesOn: "Erscheint {date}", comingSoon: "Demnächst", subscriptionAny: "Alle",
      subscriptionPremium: "PS Plus Premium (inkl. Extra)",
      subscriptionDiscount: "Mitgliederrabatt", subscriptionNone: "Kein Abo-Angebot",
      sort: "Sortieren", all: "Alle", original: "Ursprüngliche Reihenfolge", nameAsc: "Name A–Z",
      nameDesc: "Name Z–A", priceAsc: "Preis aufsteigend", priceDesc: "Preis absteigend",
      discountDesc: "Größter Rabatt", announced: "Angekündigt", showing: "{visible} von {total}",
      noMatches: "Keine passenden Wunschlisteneinträge.", reset: "Zurücksetzen",
      cancel: "Abbrechen", confirmTitle: "Entfernen bestätigen", restoreTitle: "Wiederherstellen bestätigen",
      confirmRemove: "{count} aus der Wunschliste entfernen", removing: "Entfernen {current} von {total}…",
      staleSelection: "Die Wunschliste wurde geändert. Nichts wurde entfernt.", restore: "Entfernte Elemente wiederherstellen",
      confirmRestore: "{count} Element(e) wiederherstellen", restoring: "Wiederherstellen {current} von {total}…",
      reconciledRemoved: "{count} Element(e) entfernt und geprüft.",
      ambiguous: "Ungewisses Ergebnis. Kein neuer Versuch; Element bitte prüfen.", failed: "Anfrage nicht gesendet. Nichts geändert.",
      mutationsPaused: "Authentifizierte Änderungen sind nach einem Sicherheitsstopp pausiert.", storePage: "Store-Seite",
    },
    es: {
      title: "Lista mejorada", search: "Buscar en la lista", searchPlaceholder: "Buscar por nombre",
      sale: "En oferta", subscription: "Oferta de suscripción", platform: "Plataforma", type: "Tipo",
      unreleased: "Sin lanzar", releasesOn: "Lanzamiento: {date}", comingSoon: "Próximamente", subscriptionAny: "Todas",
      subscriptionPremium: "PS Plus Premium (incluye Extra)",
      subscriptionDiscount: "Descuento para miembros", subscriptionNone: "Sin oferta de suscripción",
      sort: "Ordenar", all: "Todo", original: "Orden original", nameAsc: "Nombre A–Z",
      nameDesc: "Nombre Z–A", priceAsc: "Precio ascendente", priceDesc: "Precio descendente",
      discountDesc: "Mayor descuento", announced: "Anunciado", showing: "{visible} de {total}",
      noMatches: "No hay elementos que coincidan.", reset: "Restablecer",
      cancel: "Cancelar", confirmTitle: "Confirmar eliminación", restoreTitle: "Confirmar restauración",
      confirmRemove: "Eliminar {count} de la lista", removing: "Eliminando {current} de {total}…",
      staleSelection: "La lista cambió. No se eliminó nada.", restore: "Restaurar elementos eliminados",
      confirmRestore: "Restaurar {count} elemento(s)", restoring: "Restaurando {current} de {total}…",
      reconciledRemoved: "{count} elemento(s) eliminado(s) y verificado(s).",
      ambiguous: "Resultado incierto. No se reintentó; verifica el elemento.", failed: "No se envió la solicitud. Nada cambió.",
      mutationsPaused: "Los cambios autenticados están pausados tras una parada de seguridad.", storePage: "Página de Store",
    },
    it: {
      title: "Lista desideri migliorata", search: "Cerca nella lista", searchPlaceholder: "Cerca per nome",
      sale: "In offerta", subscription: "Offerta abbonamento", platform: "Piattaforma", type: "Tipo",
      unreleased: "In uscita", releasesOn: "Uscita: {date}", comingSoon: "Prossimamente", subscriptionAny: "Tutte",
      subscriptionPremium: "PS Plus Premium (include Extra)",
      subscriptionDiscount: "Sconto per gli abbonati", subscriptionNone: "Nessuna offerta abbonamento",
      sort: "Ordina", all: "Tutto", original: "Ordine originale", nameAsc: "Nome A–Z",
      nameDesc: "Nome Z–A", priceAsc: "Prezzo crescente", priceDesc: "Prezzo decrescente",
      discountDesc: "Sconto maggiore", announced: "Annunciato", showing: "{visible} di {total}",
      noMatches: "Nessun elemento corrispondente.", reset: "Reimposta",
      cancel: "Annulla", confirmTitle: "Conferma rimozione", restoreTitle: "Conferma ripristino",
      confirmRemove: "Rimuovi {count} dalla lista", removing: "Rimozione {current} di {total}…",
      staleSelection: "La lista è cambiata. Nessuna rimozione.", restore: "Ripristina elementi rimossi",
      confirmRestore: "Ripristina {count} elemento/i", restoring: "Ripristino {current} di {total}…",
      reconciledRemoved: "{count} elemento/i rimosso/i e verificato/i.",
      ambiguous: "Risultato incerto. Nessun nuovo tentativo; verifica l’elemento.", failed: "Richiesta non inviata. Nessuna modifica.",
      mutationsPaused: "Le modifiche autenticate sono sospese dopo un arresto di sicurezza.", storePage: "Pagina Store",
    },
    nl: {
      title: "Betere verlanglijst", search: "Verlanglijst doorzoeken", searchPlaceholder: "Zoeken op naam",
      sale: "In de aanbieding", subscription: "Abonnementsaanbieding", platform: "Platform", type: "Type",
      unreleased: "Nog niet uitgebracht", releasesOn: "Verschijnt {date}", comingSoon: "Binnenkort", subscriptionAny: "Alle",
      subscriptionPremium: "PS Plus Premium (inclusief Extra)",
      subscriptionDiscount: "Ledenkorting", subscriptionNone: "Geen abonnementsaanbieding",
      sort: "Sorteren", all: "Alles", original: "Oorspronkelijke volgorde", nameAsc: "Naam A–Z",
      nameDesc: "Naam Z–A", priceAsc: "Prijs oplopend", priceDesc: "Prijs aflopend",
      discountDesc: "Hoogste korting", announced: "Aangekondigd", showing: "{visible} van {total}",
      noMatches: "Geen overeenkomende items.", reset: "Herstellen",
      cancel: "Annuleren", confirmTitle: "Verwijderen bevestigen", restoreTitle: "Herstellen bevestigen",
      confirmRemove: "{count} uit verlanglijst verwijderen", removing: "Verwijderen {current} van {total}…",
      staleSelection: "De verlanglijst is gewijzigd. Niets verwijderd.", restore: "Verwijderde items herstellen",
      confirmRestore: "{count} item(s) herstellen", restoring: "Herstellen {current} van {total}…",
      reconciledRemoved: "{count} item(s) verwijderd en gecontroleerd.",
      ambiguous: "Onzeker resultaat. Niet opnieuw geprobeerd; controleer het item.", failed: "Verzoek niet verzonden. Niets gewijzigd.",
      mutationsPaused: "Geverifieerde wijzigingen zijn gepauzeerd na een veiligheidsstop.", storePage: "Store-pagina",
    },
  };
  function isWishlistUrl(value) {
    try {
      const url = value instanceof URL ? value : new URL(value);
      return url.origin === "https://library.playstation.com" && url.pathname === "/wishlist";
    } catch {
      return false;
    }
  }

  function languageFor(locale) {
    const primary = String(locale || "en").toLowerCase().split(/[-_]/)[0];
    return Object.hasOwn(COPY, primary) ? primary : "en";
  }

  function translations(locale) {
    return { ...COPY.en, ...COPY[languageFor(locale)] };
  }

  function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function parseLocalePrice(value, locale) {
    if (typeof value !== "string" || !value.trim()) return null;
    let parts;
    try {
      parts = new Intl.NumberFormat(locale || "en-GB").formatToParts(12345.6);
    } catch {
      parts = new Intl.NumberFormat("en-GB").formatToParts(12345.6);
    }
    const group = parts.find((part) => part.type === "group")?.value || ",";
    const decimal = parts.find((part) => part.type === "decimal")?.value || ".";
    const numericRuns = value.match(new RegExp(`[+-]?[0-9${escapeRegExp(group)}${escapeRegExp(decimal)}\\s\\u00a0\\u202f]+`, "g"))
      ?.map((candidate) => candidate.trim()).filter((candidate) => /\d/.test(candidate)) || [];
    if (numericRuns.length !== 1) return null;
    let normalized = numericRuns[0].replace(/[\s\u00a0\u202f]/g, "");
    normalized = normalized.replace(new RegExp(escapeRegExp(group), "g"), "");
    if (decimal !== ".") normalized = normalized.replace(new RegExp(escapeRegExp(decimal), "g"), ".");
    normalized = normalized.replace(/[^0-9.-]/g, "");
    if (!/^-?\d+(?:\.\d+)?$/.test(normalized)) return null;
    const result = Number(normalized);
    return Number.isFinite(result) ? result : null;
  }

  function nullableString(value) {
    return value === null || value === undefined ? null : typeof value === "string" ? value : undefined;
  }

  function stringArray(value) {
    return Array.isArray(value) && value.every((item) => typeof item === "string") ? [...value] : null;
  }

  function normalizePrice(value, locale) {
    if (value === null || value === undefined) return null;
    if (typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid price");
    const basePrice = nullableString(value.basePrice);
    const discountedPrice = nullableString(value.discountedPrice);
    const discountText = nullableString(value.discountText);
    const upsellText = nullableString(value.upsellText);
    const brands = stringArray(value.upsellServiceBranding);
    if ([basePrice, discountedPrice, discountText, upsellText].includes(undefined) || !brands) {
      throw new Error("Invalid price fields");
    }
    if (typeof value.isFree !== "boolean") throw new Error("Invalid free state");
    const discountMatch = discountText?.match(/^-?(\d{1,3})%$/);
    const discountPercent = discountMatch ? Number(discountMatch[1]) : null;
    const currentPrice = value.isFree ? 0 : parseLocalePrice(discountedPrice || basePrice, locale);
    return {
      basePrice, discountedPrice, discountText,
      discountPercent: discountPercent && discountPercent <= 100 ? discountPercent : null,
      currentPrice, isFree: value.isFree, upsellText, upsellServiceBranding: brands,
      subscriptionOffer: Boolean(upsellText && brands.some((brand) => brand !== "NONE")),
    };
  }

  // Native upsell fields only name a service and a display label; this is the
  // single place that interprets them. Upsell text such as "Save 10%" is a
  // member discount, not catalog access, so it never yields a tier.
  function subscriptionInfo(price) {
    const source = price && typeof price === "object" && !Array.isArray(price) ? price : null;
    const brands = source && Array.isArray(source.upsellServiceBranding)
      ? source.upsellServiceBranding.filter((brand) => typeof brand === "string") : [];
    const service = brands.includes("PS_PLUS") ? "PS_PLUS" :
      brands.includes("EA_ACCESS") ? "EA_ACCESS" : null;
    if (!service) return { service: null, tier: null, discount: false, label: null };
    // `access` is true only for wording known to mean catalogue access; unknown offers stay unknown.
    const upsellText = typeof source.upsellText === "string" ? source.upsellText.trim() || null : null;
    const normalizedUpsell = upsellText ? upsellText.toLowerCase() : null;
    const tier = service === "PS_PLUS" && normalizedUpsell && PS_PLUS_TIER_RANKS.has(normalizedUpsell)
      ? normalizedUpsell : null;
    // A "%" marks a member discount in every locale; tier names never contain one.
    const discount = Boolean(upsellText && upsellText.includes("%"));
    const serviceName = service === "PS_PLUS" ? "PS Plus" : "EA Play";
    const isRawEnum = upsellText && (
      upsellText === "NONE" || upsellText.includes("_") ||
      (upsellText === upsellText.toUpperCase() && /[A-Z]/.test(upsellText) && !discount && tier === null)
    );
    const label = upsellText && !isRawEnum && normalizedUpsell !== serviceName.toLowerCase()
      ? `${serviceName} · ${upsellText}` : serviceName;
    if (service === "EA_ACCESS") {
      return { service, tier: null, discount, label, access: normalizedUpsell === "included" };
    }
    return {
      service, tier, discount, label, access: tier !== null,
    };
  }

  function validateBoxArtUrl(value) {
    if (!value || typeof value !== "object" || Array.isArray(value) || typeof value.url !== "string") {
      throw new Error("Invalid box art");
    }
    let url;
    try {
      url = new URL(value.url);
    } catch {
      throw new Error("Invalid box art URL");
    }
    if (url.protocol !== "https:" || url.hostname !== "image.api.playstation.com" ||
        url.username || url.password || url.hash) {
      throw new Error("Untrusted box art URL");
    }
    return url.href;
  }

  function normalizeSnapshot(nextData, locale) {
    if (!nextData || typeof nextData !== "object" || Array.isArray(nextData)) throw new Error("Missing Next data");
    const state = nextData.props?.apolloState;
    const refs = state?.ROOT_QUERY?.storeWishlistSecure;
    if (!state || !Array.isArray(refs)) throw new Error("Missing wishlist cache");
    const seen = new Set();
    const items = refs.map((reference, originalIndex) => {
      if (!reference || typeof reference.__ref !== "string") throw new Error("Invalid wishlist reference");
      const entity = state[reference.__ref];
      if (!entity || (entity.__typename !== "Product" && entity.__typename !== "Concept")) {
        throw new Error("Invalid wishlist entity");
      }
      if (typeof entity.id !== "string" || !entity.id || seen.has(entity.id)) {
        throw new Error("Invalid or duplicate provider identity");
      }
      seen.add(entity.id);
      if (typeof entity.name !== "string" || !entity.name.trim()) throw new Error("Invalid display name");
      const platforms = stringArray(entity.platforms);
      if (!platforms) throw new Error("Invalid platforms");
      const classification = nullableString(entity.localizedStoreDisplayClassification);
      if (classification === undefined) throw new Error("Invalid classification");
      const itemPrice = normalizePrice(entity.price, locale);
      return {
        id: entity.id, kind: entity.__typename, name: entity.name.trim(),
        boxArtUrl: validateBoxArtUrl(entity.boxArt),
        searchName: entity.name.trim().toLocaleLowerCase(locale || "en-GB"), platforms, classification,
        typeKey: entity.__typename === "Concept" ? "__concept" : classification || "__product",
        price: itemPrice, originalIndex,
        onSale: itemPrice?.discountPercent !== null && itemPrice?.discountPercent > 0,
        subscriptionOffer: Boolean(itemPrice?.subscriptionOffer),
      };
    });
    return { items, locale: locale || "en-GB" };
  }

  function providerIdFromStoreUrl(value) {
    try {
      const url = new URL(value);
      if (url.origin !== "https://store.playstation.com") return null;
      const match = url.pathname.match(/^\/[a-z]{2}-[a-z]{2}\/(?:product|concept)\/([^/]+)\/?$/i);
      return match ? decodeURIComponent(match[1]) : null;
    } catch {
      return null;
    }
  }

  function matchItemsToRows(items, rows) {
    if (!Array.isArray(items) || !Array.isArray(rows) || items.length !== rows.length) {
      throw new Error("Wishlist entity and row counts differ");
    }
    const byId = new Map(items.map((item) => [item.id, item]));
    const matched = new Map();
    for (const row of rows) {
      const ids = Array.from(row.querySelectorAll("a[href]"))
        .map((anchor) => providerIdFromStoreUrl(anchor.href)).filter(Boolean);
      const uniqueIds = [...new Set(ids)].filter((id) => byId.has(id));
      if (uniqueIds.length !== 1 || matched.has(uniqueIds[0])) throw new Error("Native row identity mismatch");
      matched.set(uniqueIds[0], row);
    }
    if (matched.size !== items.length) throw new Error("Incomplete native row identity match");
    return items.map((item) => ({ item, row: matched.get(item.id) }));
  }

  function availableValues(items) {
    return {
      platforms: new Set(items.flatMap((item) => item.platforms)),
      types: new Set(items.map((item) => item.typeKey)),
    };
  }

  function genrePreference(value) {
    return typeof value === "string" && value.length <= 64 && !/\p{Cc}/u.test(value) ? value : "";
  }

  function validatePreferences(value, items) {
    const available = availableValues(items || []);
    const source = value && typeof value === "object" && !Array.isArray(value) && value.version === 1 ? value : {};
    return {
      version: 1,
      saleOnly: source.saleOnly === true,
      proEnhancedOnly: source.proEnhancedOnly === true,
      subscription: SUBSCRIPTION_FILTERS.has(source.subscription) ? source.subscription : "",
      genre: genrePreference(source.genre),
      hiddenPlatforms: Array.isArray(source.hiddenPlatforms) ? [...new Set(source.hiddenPlatforms.filter((platform) => available.platforms.has(platform)))] : [],
      unreleasedOnly: source.unreleasedOnly === true,
      type: typeof source.type === "string" && source.type !== "__concept" && available.types.has(source.type) ? source.type : "",
      sort: SORTS.has(source.sort) ? source.sort : "original",
    };
  }

  function daysInMonth(year, month) {
    if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
    return [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month];
  }

  function isValidCalendarDay(year, month, day) {
    return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
  }

  function utcDateFromParts(year, month, day) {
    const date = new Date(0);
    date.setUTCFullYear(year, month - 1, day);
    return date;
  }

  // The Store's ReleaseDate.type names the precision Sony commits to. Observed live:
  // DAY_MONTH_YEAR, COMING_SOON (value null). MONTH_YEAR and YEAR follow the same naming;
  // DAY and MONTH are accepted as aliases. Any other type with a date shows the year only,
  // so an unrecognised precision never invents a day or prints a raw timestamp.
  const RELEASE_PRECISION_TYPES = {
    DAY_MONTH_YEAR: "DAY", DAY: "DAY", MONTH_YEAR: "MONTH", MONTH: "MONTH", YEAR: "YEAR",
  };

  function parseReleaseDate(value, releaseDateType, locale = "en-GB") {
    const raw = typeof value === "string" ? value.trim() : "";
    const rawType = typeof releaseDateType === "string" && releaseDateType.trim()
      ? releaseDateType.trim().toUpperCase() : null;
    if (rawType === "COMING_SOON") return { precision: "coming-soon", sortKey: null, text: null };
    if (!raw) return { precision: null, sortKey: null, text: null };
    const type = rawType === null ? null : RELEASE_PRECISION_TYPES[rawType] || "YEAR";

    const dayMatch = raw.match(
      /^(\d{4})-(\d{2})-(\d{2})(?:$|T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$)/
    );
    const monthMatch = !dayMatch && raw.match(/^(\d{4})-(\d{2})$/);
    const yearMatch = !dayMatch && !monthMatch && raw.match(/^(\d{4})$/);

    const formatMonth = (year, month) => {
      try {
        return new Intl.DateTimeFormat(locale || "en-GB", {
          year: "numeric", month: "short", timeZone: "UTC",
        }).format(utcDateFromParts(year, month, 1));
      } catch {
        return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
      }
    };

    if (dayMatch) {
      const year = Number(dayMatch[1]);
      const month = Number(dayMatch[2]);
      const day = Number(dayMatch[3]);
      if (!isValidCalendarDay(year, month, day) ||
          (raw.includes("T") && !Number.isFinite(Date.parse(raw)))) {
        return { precision: "invalid", sortKey: null, text: raw };
      }
      if (type === "YEAR") {
        return { precision: "year", sortKey: null, text: dayMatch[1] };
      }
      if (type === "MONTH") {
        return { precision: "month", sortKey: null, text: formatMonth(year, month) };
      }
      const date = utcDateFromParts(year, month, day);
      let text;
      try {
        text = new Intl.DateTimeFormat(locale || "en-GB", {
          dateStyle: "medium", timeZone: "UTC",
        }).format(date);
      } catch {
        text = `${dayMatch[1]}-${dayMatch[2]}-${dayMatch[3]}`;
      }
      return { precision: "day", sortKey: date.getTime(), text };
    }

    if (monthMatch) {
      const year = Number(monthMatch[1]);
      const month = Number(monthMatch[2]);
      if (month < 1 || month > 12) return { precision: "invalid", sortKey: null, text: raw };
      if (type === "YEAR") return { precision: "year", sortKey: null, text: monthMatch[1] };
      return { precision: "month", sortKey: null, text: formatMonth(year, month) };
    }

    if (yearMatch) {
      return { precision: "year", sortKey: null, text: yearMatch[1] };
    }

    return { precision: "unknown", sortKey: null, text: raw };
  }

  function validRating(item) {
    const rating = item?.rating;
    return rating && typeof rating.average === "number" && Number.isFinite(rating.average) &&
      Number.isSafeInteger(rating.count) && rating.count > 0 ? rating : null;
  }

  function compareMissingLast(a, b, direction, collator) {
    const aMissing = a === null || a === undefined;
    const bMissing = b === null || b === undefined;
    if (aMissing || bMissing) return aMissing === bMissing ? 0 : aMissing ? 1 : -1;
    const result = collator ? collator.compare(a, b) : a === b ? 0 : a < b ? -1 : 1;
    return result * direction;
  }

  // Unreleased means announced with no product yet, marked coming soon, or a release date after
  // today. Partial dates compare at their own precision; a missing or unknown date counts as released.
  function isUnreleased(item, now = Date.now()) {
    if (item.typeKey === "__concept") return true;
    const parsed = parseReleaseDate(item.releaseDate, item.releaseDateType);
    if (parsed.precision === "coming-soon") return true;
    if (parsed.precision === "day") return parsed.sortKey > now;
    if (parsed.precision !== "year" && parsed.precision !== "month") return false;
    const match = String(item.releaseDate).trim().match(/^(\d{4})(?:-(\d{2}))?/);
    if (!match) return false;
    const today = new Date(now);
    const year = Number(match[1]);
    const currentYear = today.getUTCFullYear();
    if (parsed.precision === "year" || !match[2]) return year > currentYear;
    const month = Number(match[2]);
    return year > currentYear || (year === currentYear && month > today.getUTCMonth() + 1);
  }

  function filterAndSort(items, preferences, search, locale) {
    const prefs = validatePreferences(preferences, items);
    const now = Date.now();
    const needle = String(search || "").trim().toLocaleLowerCase(locale || "en-GB");
    const matchesSubscription = (item) => {
      if (!prefs.subscription) return true;
      if (prefs.subscription === "none") return !item.subscriptionOffer;
      const info = subscriptionInfo(item.price);
      if (prefs.subscription === "discount") return info.discount;
      if (prefs.subscription === "ea-play") return info.service === "EA_ACCESS" && info.access === true;
      const rank = info.service === "PS_PLUS" ? PS_PLUS_TIER_RANKS.get(info.tier) || 0 : 0;
      return rank > 0 && rank <= (prefs.subscription === "ps-plus-extra" ? 2 : 3);
    };
    const filtered = items.filter((item) => (!needle || item.searchName.includes(needle)) &&
      (!prefs.saleOnly || item.onSale) &&
      (!prefs.proEnhancedOnly || item.enhancedGraphics === true) &&
      matchesSubscription(item) &&
      (!prefs.genre || (Array.isArray(item.genres) && item.genres.includes(prefs.genre))) &&
      (!item.platforms.length || item.platforms.some((platform) => !prefs.hiddenPlatforms.includes(platform))) &&
      (!prefs.unreleasedOnly || isUnreleased(item, now)) && (!prefs.type || item.typeKey === prefs.type));
    const collator = new Intl.Collator(locale || "en-GB", { sensitivity: "base", numeric: true });
    // Parse and localize once per item, never repeatedly inside the comparison loop.
    const releaseKeys = prefs.sort === "release-desc" || prefs.sort === "release-asc"
      ? new Map(filtered.map((item) => [item, parseReleaseDate(item.releaseDate, item.releaseDateType, locale).sortKey]))
      : null;
    return [...filtered].sort((a, b) => {
      let result = 0;
      if (prefs.sort === "name-asc") result = compareMissingLast(a.name, b.name, 1, collator);
      if (prefs.sort === "name-desc") result = compareMissingLast(a.name, b.name, -1, collator);
      if (prefs.sort === "price-asc") result = compareMissingLast(a.price?.currentPrice, b.price?.currentPrice, 1);
      if (prefs.sort === "price-desc") result = compareMissingLast(a.price?.currentPrice, b.price?.currentPrice, -1);
      if (prefs.sort === "discount-desc") result = compareMissingLast(a.price?.discountPercent, b.price?.discountPercent, -1);
      if (prefs.sort === "sale-end") {
        const now = Date.now();
        const aEnd = Number.isInteger(a.saleDetails?.saleEndMs) && a.saleDetails.saleEndMs > now
          ? a.saleDetails.saleEndMs : null;
        const bEnd = Number.isInteger(b.saleDetails?.saleEndMs) && b.saleDetails.saleEndMs > now
          ? b.saleDetails.saleEndMs : null;
        result = compareMissingLast(aEnd, bEnd, 1);
      }
      if (prefs.sort === "rating-desc") {
        const aRating = validRating(a);
        const bRating = validRating(b);
        if (!aRating || !bRating) result = aRating === bRating ? 0 : aRating ? -1 : 1;
        else result = bRating.average - aRating.average || bRating.count - aRating.count;
      }
      if (prefs.sort === "release-desc" || prefs.sort === "release-asc") {
        const aDate = releaseKeys.get(a);
        const bDate = releaseKeys.get(b);
        result = compareMissingLast(aDate, bDate, prefs.sort === "release-desc" ? -1 : 1);
      }
      return result || a.originalIndex - b.originalIndex;
    });
  }

  function formatMessage(template, values) {
    return Object.entries(values).reduce((message, [key, value]) => message.replace(`{${key}}`, String(value)), template);
  }

  function reviewSearchUrl(name, platforms) {
    if (typeof name !== "string" || !name.trim() || !Array.isArray(platforms) ||
        !platforms.every((platform) => typeof platform === "string" && platform.trim())) {
      throw new Error("Invalid review search input");
    }
    const query = `${name.trim()} ${platforms.map((platform) => platform.trim()).join(" ")} reviews`;
    return `https://www.google.com/search?q=${encodeURIComponent(query)}`;
  }

  function selectionSummary(selectedIds, visibleIds) {
    if (!Array.isArray(selectedIds) || !Array.isArray(visibleIds) ||
        selectedIds.some((id) => !isValidProviderId(id)) || visibleIds.some((id) => !isValidProviderId(id)) ||
        new Set(selectedIds).size !== selectedIds.length || new Set(visibleIds).size !== visibleIds.length) {
      throw new Error("Invalid selection state");
    }
    const visible = new Set(visibleIds);
    const visibleSelectedIds = selectedIds.filter((id) => visible.has(id));
    return Object.freeze({
      visibleSelectedIds: Object.freeze(visibleSelectedIds),
      selectedVisibleCount: visibleSelectedIds.length,
      hiddenSelectedCount: selectedIds.length - visibleSelectedIds.length,
    });
  }

  function removalReconciliation(targets, currentIds) {
    if (!Array.isArray(targets) || !Array.isArray(currentIds) ||
        targets.length < 1 ||
        targets.some((target) => !isValidProviderId(target?.id) || !MUTATION_STATUSES.has(target.status)) ||
        currentIds.some((id) => !isValidProviderId(id)) ||
        new Set(targets.map((target) => target.id)).size !== targets.length ||
        new Set(currentIds).size !== currentIds.length) {
      throw new Error("Invalid removal reconciliation input");
    }
    const present = new Set(currentIds);
    const confirmedRemoved = targets.filter((target) => target.status === "success" && !present.has(target.id));
    const unresolved = targets.filter((target) =>
      (target.status === "success" && present.has(target.id)) ||
      ["pending", "ambiguous", "stop"].includes(target.status) ||
      (["queued", "failed", "cancelled"].includes(target.status) && !present.has(target.id)));
    const knownFailures = targets.filter((target) =>
      ["failed", "cancelled"].includes(target.status) && present.has(target.id));
    return Object.freeze({
      confirmedRemoved: Object.freeze(confirmedRemoved),
      unresolved: Object.freeze(unresolved),
      knownFailures: Object.freeze(knownFailures),
      canRestore: confirmedRemoved.length > 0 && unresolved.length === 0,
    });
  }

  function snapshotSignature(snapshot) {
    return JSON.stringify([
      snapshot.locale,
      snapshot.items.map((item) => [
        item.id, item.kind, item.name, item.platforms, item.classification, item.typeKey,
        item.boxArtUrl,
        item.price?.basePrice ?? null, item.price?.discountedPrice ?? null,
        item.price?.discountText ?? null, item.price?.isFree ?? null,
        item.price?.upsellText ?? null, item.price?.upsellServiceBranding ?? null,
      ]),
    ]);
  }

  function isValidProviderId(value) {
    return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
  }

  function createMutationSnapshot(records, selectedIds) {
    if (!Array.isArray(records) || !Array.isArray(selectedIds)) {
      throw new Error("Invalid mutation snapshot input");
    }
    if (selectedIds.length < 1 || selectedIds.length > records.length ||
        new Set(selectedIds).size !== selectedIds.length) {
      throw new Error("Invalid mutation selection");
    }
    const byId = new Map(records.map((record) => [record?.id, record]));
    const targets = selectedIds.map((id) => {
      const record = byId.get(id);
      if (!record || !isValidProviderId(id) || typeof record.name !== "string" || !record.name.trim() ||
          providerIdFromStoreUrl(record.storeUrl) !== id) {
        throw new Error("Invalid mutation target");
      }
      return Object.freeze({ id, name: record.name.trim(), storeUrl: new URL(record.storeUrl).href });
    });
    return Object.freeze(targets);
  }

  function createMutationJournal(operation, targets) {
    if (operation !== "remove" && operation !== "add") throw new Error("Invalid mutation operation");
    const snapshot = createMutationSnapshot(targets, targets.map((target) => target?.id));
    return {
      version: 3, operation, status: "pending", code: null,
      targets: snapshot.map((target) => ({ ...target, status: "queued", code: null })),
    };
  }

  function updateMutationJournal(record, index, status, code = null, cancelLater = false) {
    if (!record || record.version !== 3 || (record.operation !== "remove" && record.operation !== "add") ||
        !Array.isArray(record.targets) || record.targets.length < 1 ||
        !Number.isInteger(index) || index < 0 || index >= record.targets.length ||
        !MUTATION_STATUSES.has(status) || (code !== null && typeof code !== "string") ||
        record.targets.some((target) => !MUTATION_STATUSES.has(target?.status))) {
      throw new Error("Invalid mutation journal update");
    }
    return {
      ...record,
      status: status === "success" && record.targets.every((target, targetIndex) =>
        targetIndex === index ? true : target.status === "success") ? "success" :
        status === "success" ? "pending" : status,
      code: status === "success" ? null : code,
      targets: record.targets.map((target, targetIndex) => {
        if (targetIndex === index) return { ...target, status, code };
        if (cancelLater && targetIndex > index && target.status === "queued") {
          return { ...target, status: "cancelled", code: "ABORTED" };
        }
        return { ...target };
      }),
    };
  }

  function validateMutationResult(operation, itemId, payload) {
    if ((operation !== "remove" && operation !== "add") || !isValidProviderId(itemId)) {
      throw new Error("Invalid mutation result input");
    }
    const field = operation === "remove" ? "storeWishlistRemoveItem" : "storeWishlistAddItem";
    const returned = payload?.data?.[field]?.itemId;
    if (typeof returned !== "string" || returned !== itemId) throw new Error("Mutation identity mismatch");
    return returned;
  }

  function priceFingerprint(item) {
    if (!item || !isValidProviderId(item.id) || (item.kind !== "Product" && item.kind !== "Concept")) {
      throw new Error("Invalid sale-detail item");
    }
    return JSON.stringify([
      item.price?.basePrice ?? null, item.price?.discountedPrice ?? null, item.price?.discountText ?? null,
    ]);
  }

  function safeDetailText(value) {
    if (value === null || value === undefined) return null;
    if (typeof value !== "string") throw new Error("Invalid sale-detail text");
    const text = value.trim();
    if (!text || text.length > 200 || /[\u0000-\u001f\u007f]/.test(text)) {
      throw new Error("Invalid sale-detail text");
    }
    return text;
  }

  function safeDetailTextArray(value) {
    if (!Array.isArray(value) || value.length > 50) throw new Error("Invalid detail list");
    const result = value.map((entry) => safeDetailText(entry));
    if (result.some((entry) => !entry) || new Set(result).size !== result.length) {
      throw new Error("Invalid detail list");
    }
    return Object.freeze(result);
  }

  function safeOptionalBoolean(value) {
    if (typeof value !== "boolean") throw new Error("Invalid detail boolean");
    return value;
  }

  function validateSaleDetails(value, item, now = Date.now()) {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        value.itemId !== item?.id || value.kind !== item?.kind ||
        !Number.isInteger(value.fetchedAt) || value.fetchedAt < 0 || value.fetchedAt > now + 300000 ||
        value.priceFingerprint !== priceFingerprint(item)) {
      throw new Error("Invalid sale details");
    }
    let saleEndMs = value.saleEndMs;
    if (saleEndMs !== null && (!Number.isInteger(saleEndMs) || saleEndMs <= 0)) {
      throw new Error("Invalid sale end");
    }
    if (saleEndMs !== null && saleEndMs <= now) saleEndMs = null;
    const launch = value.launchPrice;
    let launchPrice = null;
    if (launch !== null && launch !== undefined) {
      if (typeof launch !== "object" || Array.isArray(launch)) throw new Error("Invalid launch price");
      launchPrice = Object.freeze({
        price: safeDetailText(launch.price), startDate: safeDetailText(launch.startDate),
      });
      if (!launchPrice.price && !launchPrice.startDate) launchPrice = null;
    }
    return Object.freeze({
      itemId: item.id, kind: item.kind, saleEndMs,
      lowestRecentPriceText: safeDetailText(value.lowestRecentPriceText),
      launchPrice,
      playabilityDate: safeDetailText(value.playabilityDate),
      tierLabel: safeDetailText(value.tierLabel),
      membershipType: safeDetailText(value.membershipType),
      serviceBranding: value.serviceBranding === null || value.serviceBranding === undefined
        ? null : safeDetailTextArray(value.serviceBranding),
      upsellText: safeDetailText(value.upsellText),
      upSellService: safeDetailText(value.upSellService),
      fetchedAt: value.fetchedAt, priceFingerprint: value.priceFingerprint,
    });
  }

  function validateGameInfo(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid game info");
    const result = {
      releaseDate: safeDetailText(value.releaseDate),
      releaseDateType: safeDetailText(value.releaseDateType),
      publisherName: safeDetailText(value.publisherName),
      genres: safeDetailTextArray(value.genres),
      screenLanguages: safeDetailTextArray(value.screenLanguages),
      spokenLanguages: safeDetailTextArray(value.spokenLanguages),
    };
    return Object.freeze(result);
  }

  function validateGameTitle(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid game title");
    let rating = null;
    if (value.rating !== null && value.rating !== undefined) {
      const average = value.rating?.average;
      const count = value.rating?.count;
      if (typeof average !== "number" || !Number.isFinite(average) || average < 0 || average > 5 ||
          !Number.isSafeInteger(count) || count < 0) {
        throw new Error("Invalid game rating");
      }
      rating = Object.freeze({ average, count });
    }
    return Object.freeze({
      releaseDate: safeDetailText(value.releaseDate),
      releaseDateType: safeDetailText(value.releaseDateType),
      publisherName: safeDetailText(value.publisherName),
      editionName: safeDetailText(value.editionName),
      rating,
      enhancedGraphics: safeOptionalBoolean(value.enhancedGraphics),
    });
  }

  const PRODUCT_DETAIL_OPERATIONS = Object.freeze(["saleDetails", "gameInfo", "gameTitle"]);

  function requestedProductOperations(requested) {
    if (!requested || typeof requested !== "object" || Array.isArray(requested)) {
      throw new Error("Invalid product-detail request");
    }
    const result = new Set();
    if (requested.includeSaleDetails === true) result.add("saleDetails");
    if (requested.includeGameInfo === true) result.add("gameInfo");
    if (requested.includeGameTitle === true) result.add("gameTitle");
    if (result.size === 0) throw new Error("Empty product-detail request");
    return result;
  }

  function validateProductDetails(value, item, requested, now = Date.now()) {
    const expected = requestedProductOperations(requested);
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        value.itemId !== item?.id || value.kind !== item?.kind ||
        !Number.isInteger(value.fetchedAt) || value.fetchedAt < 0 || value.fetchedAt > now + 300000 ||
        !Array.isArray(value.failures) || value.failures.length > expected.size) {
      throw new Error("Invalid product details");
    }
    const failed = new Set();
    const failures = value.failures.map((failure) => {
      if (!failure || typeof failure !== "object" || Array.isArray(failure) ||
          !expected.has(failure.operation) || failed.has(failure.operation)) {
        throw new Error("Invalid product-detail failure");
      }
      failed.add(failure.operation);
      const rawCode = safeDetailText(failure.code);
      if (!rawCode) throw new Error("Invalid product-detail failure");
      const code = PRODUCT_DETAIL_FAILURE_CODES.has(rawCode) ? rawCode : "DETAIL_UNAVAILABLE";
      return Object.freeze({ operation: failure.operation, code });
    });
    const result = { itemId: item.id, kind: item.kind, fetchedAt: value.fetchedAt, failures: Object.freeze(failures) };
    for (const operation of PRODUCT_DETAIL_OPERATIONS) {
      const raw = value[operation];
      if (!expected.has(operation)) {
        if (raw !== null) throw new Error("Unexpected product-detail result");
        result[operation] = null;
        continue;
      }
      if (failed.has(operation)) {
        if (raw !== null) throw new Error("Conflicting product-detail result");
        result[operation] = null;
        continue;
      }
      if (raw === null) throw new Error("Missing product-detail result");
      result[operation] = operation === "saleDetails" ? validateSaleDetails(raw, item, now) :
        operation === "gameInfo" ? validateGameInfo(raw) : validateGameTitle(raw);
    }
    return Object.freeze(result);
  }

  function validateCatalogDetails(value, item, now = Date.now(), maxAgeMs = 30 * 24 * 60 * 60 * 1000) {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        value.itemId !== item?.id || value.kind !== item?.kind) {
      throw new Error("Invalid catalog details");
    }
    const validateFetchedAt = (fetchedAt) => Number.isInteger(fetchedAt) && fetchedAt >= 0 &&
      fetchedAt <= now + 300000 && now - fetchedAt <= maxAgeMs;
    const repairEntry = (entry, fetchedAt, validator) => {
      if (entry === null && fetchedAt === null) return { entry: null, fetchedAt: null };
      if (entry === null || !validateFetchedAt(fetchedAt)) return { entry: null, fetchedAt: null };
      try {
        return { entry: validator(entry), fetchedAt };
      } catch {
        return { entry: null, fetchedAt: null };
      }
    };
    const gameInfo = repairEntry(value.gameInfo, value.gameInfoFetchedAt, validateGameInfo);
    const gameTitle = repairEntry(value.gameTitle, value.gameTitleFetchedAt, validateGameTitle);
    if (gameInfo.entry === null && gameTitle.entry === null) throw new Error("Empty catalog details");
    return Object.freeze({
      itemId: item.id, kind: item.kind,
      gameInfo: gameInfo.entry, gameInfoFetchedAt: gameInfo.fetchedAt,
      gameTitle: gameTitle.entry, gameTitleFetchedAt: gameTitle.fetchedAt,
    });
  }

  function productDetailPlan(item, settings, saleDetail, catalogDetail, attempted = new Set()) {
    if (!item || !settings || !(attempted instanceof Set)) throw new Error("Invalid product-detail plan");
    const includeSaleDetails = item.onSale === true && !saleDetail && !attempted.has("saleDetails");
    const includeGameInfo = settings.enrichGameInfo === true && !catalogDetail?.gameInfo && !attempted.has("gameInfo");
    const includeGameTitle = settings.enrichGameTitle === true && !catalogDetail?.gameTitle && !attempted.has("gameTitle");
    return Object.freeze({
      includeSaleDetails, includeGameInfo, includeGameTitle,
      count: Number(includeSaleDetails) + Number(includeGameInfo) + Number(includeGameTitle),
    });
  }

  function isCachePurgeTombstone(value, now = Date.now()) {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        Object.keys(value).sort().join(",") !== "purgedAt,records,version" ||
        value.version !== 1 || !value.records || typeof value.records !== "object" ||
        Array.isArray(value.records) || Object.keys(value.records).length !== 0 ||
        !Number.isInteger(value.purgedAt) || value.purgedAt < 0 || value.purgedAt > now + 300000) {
      return false;
    }
    return true;
  }

  function cachePurgeEpoch(value) {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }

  function cacheRecordSurvivesPurge(record, purgeEpoch) {
    const epoch = cachePurgeEpoch(purgeEpoch);
    if (epoch === null) return true;
    return Boolean(record && Number.isSafeInteger(record.requestStartedAt) &&
      record.requestStartedAt > epoch);
  }

  function isPublicDetailStopCode(code) {
    return typeof code === "string" && PUBLIC_DETAIL_STOP_CODES.has(code);
  }

  function productDetailFailureMessage(copy, code) {
    if (!copy || typeof copy.productDetailsFailedReason !== "string") {
      throw new Error("Invalid product-detail failure copy");
    }
    const safeCode = PRODUCT_DETAIL_FAILURE_CODES.has(code) ? code : "DETAIL_UNAVAILABLE";
    return formatMessage(copy.productDetailsFailedReason, { code: safeCode });
  }

  return {
    SORTS, availableValues, createMutationJournal, createMutationSnapshot, filterAndSort, formatMessage,
    cachePurgeEpoch, cacheRecordSurvivesPurge, isCachePurgeTombstone, isPublicDetailStopCode,
    isValidProviderId, isWishlistUrl, languageFor,
    matchItemsToRows, normalizeSnapshot, parseLocalePrice, parseReleaseDate,
    providerIdFromStoreUrl, removalReconciliation,
    priceFingerprint, productDetailFailureMessage, reviewSearchUrl,
    isUnreleased, selectionSummary, snapshotSignature, subscriptionInfo,
    translations, updateMutationJournal, validateBoxArtUrl,
    productDetailPlan, validateCatalogDetails, validateGameInfo, validateGameTitle,
    validateMutationResult, validatePreferences, validateProductDetails, validateSaleDetails,
  };
});
