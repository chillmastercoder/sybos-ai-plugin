import type { Frame, Page } from "playwright-core";
import type { SybosBrowser } from "../browser.js";
import { BASE_URL } from "../config.js";

function materialEventUrl(eventId: string): string {
  return new URL(
    `index.php?comp=sybVeranstaltung&s=VeranstaltungAdd&id=${encodeURIComponent(eventId)}&edit=1&idParent=0`,
    BASE_URL,
  ).toString();
}

export interface MaterialInput {
  material: string | number;
  menge: number;
}

export interface MaterialCatalogItem {
  id: string;
  bezeichnung: string;
  kategorieId: string;
  kategorie: string;
  typ?: string;
  dienststelle?: string;
  inventarNr?: string;
  klasse1?: string;
  klasse2?: string;
  klasse3?: string;
  rufname?: string;
}

export interface ResolvedMaterialRequest {
  materialId: string;
  bezeichnung: string;
  kategorieId: string;
  kategorie: string;
  menge: number;
  inventarNr?: string;
  klasse1?: string;
  klasse2?: string;
  klasse3?: string;
  dienststelle?: string;
}

export interface UnresolvedMaterial {
  eingabe: string;
  grund: "not_found" | "ambiguous";
  kandidaten?: Array<{
    id: string;
    bezeichnung: string;
    kategorie: string;
    inventarNr?: string;
    klasse1?: string;
    klasse2?: string;
    klasse3?: string;
    dienststelle?: string;
  }>;
}

export interface MaterialSummary {
  requested: ResolvedMaterialRequest[];
  added: ResolvedMaterialRequest[];
  alreadyPresent: ResolvedMaterialRequest[];
  failed: Array<ResolvedMaterialRequest & { reason: string }>;
  totalMaterials: number | null;
}

export interface AddMaterialOutcome {
  ok: boolean;
  error?: "material_need_clarification" | "material_add_failed" | "not_found_or_no_permission" | "validation_failed";
  message?: string;
  unresolved: UnresolvedMaterial[];
  summary: MaterialSummary;
  warnings: string[];
}

const MAX_CATALOG_PAGES = 20;
const MAX_BATCHES = 15;

function clean(value: string | null | undefined): string {
  return (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function normalize(value: string): string {
  return clean(value)
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss");
}

function formatMenge(menge: number): string {
  const rounded = Math.round(menge * 1_000_000) / 1_000_000;
  return String(rounded).replace(".", ",");
}

/* -------------------------------------------------------------------------- */
/* Event / Material tab helpers                                                */
/* -------------------------------------------------------------------------- */

async function waitForEventReady(page: Page): Promise<"form" | "login" | "mfa" | "denied" | "unknown"> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try {
      const state = await page.evaluate(() => {
        if (document.querySelector('input[type="password"]')) {
          return "login";
        }
        const text = document.body?.innerText ?? "";
        const hasTextInput = Boolean(
          document.querySelector('input[type="text"], input[type="tel"], input[type="number"]'),
        );
        if (
          hasTextInput &&
          /Einmal-?Passwort|Einmalpasswort|Einmal-Code|Authentifizierungscode|Bestätigungscode/i.test(text)
        ) {
          return "mfa";
        }
        if (document.querySelector("#VAvon") && document.querySelector("#VAstatus") && document.querySelector("#frmMain")) {
          return "form";
        }
        if (/Keine Berechtigung|nicht berechtigt|nicht gefunden/i.test(text)) {
          return "denied";
        }
        return "unknown";
      });
      if (state !== "unknown") {
        return state as "form" | "login" | "mfa" | "denied";
      }
    } catch {
      // navigation in progress
    }
    await page.waitForTimeout(200);
  }
  return "unknown";
}

async function openMaterialTab(page: Page): Promise<{ frame: Frame; paneId: string } | null> {
  const links = page.locator("#tabBar a.otherTab");
  const count = await links.count();
  let target = null as ReturnType<typeof links.nth> | null;
  let paneId = "";
  for (let i = 0; i < count; i += 1) {
    const link = links.nth(i);
    const text = clean(await link.innerText().catch(() => ""));
    if (text === "Material") {
      target = link;
      paneId = ((await link.getAttribute("href")) ?? "").replace(/^#/, "");
      break;
    }
  }
  if (!target || !/^tab-\d+$/.test(paneId)) {
    return null;
  }
  try {
    await target.click({ timeout: 5_000 });
  } catch {
    await target.evaluate((el) => (el as HTMLElement).click());
  }
  await page
    .waitForFunction(
      (selector) => {
        const iframe = document.querySelector(`${selector} iframe`);
        const src = iframe?.getAttribute("src") ?? "";
        return src !== "" && src !== "about:blank";
      },
      `#${paneId}`,
      { timeout: 10_000, polling: 150 },
    )
    .catch(() => undefined);

  const iframe = page.locator(`#${paneId} iframe`).first();
  const handle = await iframe.elementHandle({ timeout: 2_500 }).catch(() => null);
  const frame = handle ? await handle.contentFrame() : null;
  if (!frame) {
    return null;
  }
  await frame.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => undefined);
  await page.waitForTimeout(400);
  return { frame, paneId };
}

async function getMaterialFrame(page: Page, paneId: string): Promise<Frame | null> {
  const iframe = page.locator(`#${paneId} iframe`).first();
  if ((await iframe.count().catch(() => 0)) === 0) {
    return null;
  }
  const handle = await iframe.elementHandle({ timeout: 2_000 }).catch(() => null);
  return handle ? handle.contentFrame() : null;
}

async function readMaterialFrame(frame: Frame): Promise<{ ids: string[]; total: number | null }> {
  return frame.evaluate(() => {
    const clean = (value: string | null | undefined): string =>
      (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    const ids: string[] = [];
    for (const input of Array.from(document.querySelectorAll('.x-grid3-row input[name^="deleted["]'))) {
      const name = input.getAttribute("name") ?? "";
      if (!name.startsWith("deleted[")) {
        continue;
      }
      let rest = name.slice("deleted[".length);
      const tilde = rest.indexOf("~");
      if (tilde >= 0) {
        rest = rest.slice(0, tilde);
      }
      const close = rest.indexOf("]");
      if (close >= 0) {
        rest = rest.slice(0, close);
      }
      if (rest !== "" && Array.from(rest).every((ch) => ch >= "0" && ch <= "9") && !ids.includes(rest)) {
        ids.push(rest);
      }
    }
    const bodyText = clean(document.body?.innerText ?? "");
    const summary = /\((\d+)\s*-\s*(\d+)\s+von\s+(\d+)\)/.exec(bodyText);
    return {
      ids,
      total: summary ? Number(summary[3]) : ids.length === 0 ? 0 : null,
    };
  });
}

async function closePopup(popup: Page | null): Promise<void> {
  if (popup && !popup.isClosed()) {
    await popup.close().catch(() => undefined);
  }
}

/* -------------------------------------------------------------------------- */
/* Selection popup                                                             */
/* -------------------------------------------------------------------------- */

async function waitForMaterialPopupReady(popup: Page): Promise<boolean> {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    try {
      const ready = await popup.evaluate(() => {
        const form = document.querySelector("#frmMain") as HTMLFormElement | null;
        const select = document.querySelector("#frmListeListSelect") as HTMLSelectElement | null;
        const submit = document.querySelector("#action_save");
        return document.readyState === "complete" && Boolean(form && select && submit);
      });
      if (ready) {
        return true;
      }
    } catch {
      // popup is still being filled by the opener's AJAX callback
    }
    await popup.waitForTimeout(150);
  }
  return false;
}

async function openMaterialPopup(page: Page, paneId: string): Promise<Page | null> {
  const context = page.context();
  const popupPromise = context.waitForEvent("page", { timeout: 12_000 }).catch(() => null);
  try {
    await page.locator(`#${paneId} #addfriend`).click({ timeout: 5_000 });
  } catch {
    return null;
  }
  const popup = await popupPromise;
  if (!popup) {
    return null;
  }
  await popup.waitForLoadState("domcontentloaded", { timeout: 12_000 }).catch(() => undefined);
  const ready = await waitForMaterialPopupReady(popup);
  if (!ready) {
    await closePopup(popup);
    return null;
  }
  return popup;
}

interface PopupCatalogState {
  categories: Array<{ id: string; name: string }>;
  categoryId: string;
  categoryName: string;
  ids: string[];
  nextAvailable: boolean;
}

async function readPopupCatalogState(popup: Page): Promise<PopupCatalogState> {
  return popup.evaluate(() => {
    const clean = (value: string | null | undefined): string =>
      (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    const select = document.querySelector("#frmListeListSelect") as HTMLSelectElement | null;
    const categories = select
      ? Array.from(select.options).map((option) => ({ id: option.value, name: clean(option.textContent) }))
      : [];
    const ids: string[] = [];
    for (const input of Array.from(document.querySelectorAll('input[name^="deleted["]'))) {
      const name = input.getAttribute("name") ?? "";
      if (!name.startsWith("deleted[")) {
        continue;
      }
      let rest = name.slice("deleted[".length);
      const close = rest.indexOf("]");
      if (close >= 0) {
        rest = rest.slice(0, close);
      }
      if (rest !== "" && Array.from(rest).every((ch) => ch >= "0" && ch <= "9")) {
        ids.push(rest);
      }
    }
    const weiter = Array.from(document.querySelectorAll("a[href]")).some(
      (a) => clean((a as HTMLElement).innerText).toLowerCase() === "weiter",
    );
    const currentId = select?.value ?? "";
    return {
      categories,
      categoryId: currentId,
      categoryName: clean(select?.selectedOptions[0]?.textContent ?? ""),
      ids,
      nextAvailable: weiter,
    };
  });
}

async function submitPopupCategory(popup: Page, categoryId: string): Promise<boolean> {
  const current = await popup.locator("#frmListeListSelect").inputValue().catch(() => "");
  if (current === categoryId) {
    return true;
  }
  const nav = popup.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 10_000 }).catch(() => null);
  const submitted = await popup
    .evaluate((cat) => {
      const hidden = document.querySelector('input[name="frmListeListSelect"]') as HTMLInputElement | null;
      const select = document.querySelector("#frmListeListSelect") as HTMLSelectElement | null;
      const form = document.querySelector("#frmMain") as HTMLFormElement | null;
      if (!form || (!hidden && !select)) {
        return false;
      }
      if (hidden) {
        hidden.value = cat;
      }
      if (select) {
        select.value = cat;
      }
      const bListFrom = document.querySelector('input[name="BListFrom"]') as HTMLInputElement | null;
      if (bListFrom) {
        bListFrom.value = "";
      }
      form.submit();
      return true;
    }, categoryId)
    .catch(() => false);
  if (!submitted) {
    return false;
  }
  await nav;
  await popup.waitForTimeout(250);
  const deadline = Date.now() + 6_000;
  while (Date.now() < deadline) {
    try {
      const value = await popup.locator("#frmListeListSelect").inputValue();
      if (value === categoryId) {
        await popup.waitForTimeout(350);
        return true;
      }
    } catch {
      // reloading
    }
    await popup.waitForTimeout(150);
  }
  return false;
}

async function disablePopupFilterAndLoadFirstCategory(popup: Page, categoryId: string): Promise<boolean> {
  const nav = popup.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 10_000 }).catch(() => null);
  const submitted = await popup
    .evaluate((cat) => {
      const form = document.querySelector("#frmMain") as HTMLFormElement | null;
      if (!form) {
        return false;
      }
      const filter = document.querySelector("#filter") as HTMLInputElement | null;
      if (filter) {
        filter.checked = false;
      }
      const hidden = document.querySelector('input[name="frmListeListSelect"]') as HTMLInputElement | null;
      const select = document.querySelector("#frmListeListSelect") as HTMLSelectElement | null;
      if (hidden) {
        hidden.value = cat;
      }
      if (select) {
        select.value = cat;
      }
      const bListFrom = document.querySelector('input[name="BListFrom"]') as HTMLInputElement | null;
      if (bListFrom) {
        bListFrom.value = "";
      }
      form.submit();
      return true;
    }, categoryId)
    .catch(() => false);
  if (!submitted) {
    return false;
  }
  await nav;
  await popup.waitForTimeout(250);
  const deadline = Date.now() + 6_000;
  while (Date.now() < deadline) {
    try {
      const ok = await popup.evaluate((cat) => {
        const select = document.querySelector("#frmListeListSelect") as HTMLSelectElement | null;
        const filter = document.querySelector("#filter") as HTMLInputElement | null;
        return select?.value === cat && Boolean(filter && !filter.checked);
      }, categoryId);
      if (ok) {
        await popup.waitForTimeout(350);
        return true;
      }
    } catch {
      // reloading
    }
    await popup.waitForTimeout(150);
  }
  return false;
}

async function clickPopupWeiter(popup: Page): Promise<boolean> {
  const before = await readPopupCatalogState(popup);
  const more = popup.locator("a[href]").filter({ hasText: /^\s*weiter\s*$/i }).first();
  if ((await more.count()) === 0) {
    return false;
  }
  const nav = popup.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 8_000 }).catch(() => null);
  await more.click({ timeout: 4_000 }).catch(() => undefined);
  await nav;
  await popup.waitForTimeout(350);
  await waitForMaterialPopupReady(popup);
  const after = await readPopupCatalogState(popup).catch(() => null);
  if (!after) {
    return false;
  }
  return after.categoryId !== before.categoryId || after.ids.join(",") !== before.ids.join(",");
}

/* -------------------------------------------------------------------------- */
/* Catalog extraction                                                          */
/* -------------------------------------------------------------------------- */

const CATALOG_RAW_MAP: Record<string, string> = {
  WAname: "bezeichnung",
  ABname: "dienststelle",
  WAinvnr: "inventarNr",
  WAGname1: "klasse1",
  WAGname2: "klasse2",
  WAGname3: "klasse3",
  WArufname: "rufname",
};

const CATALOG_LABEL_MAP: Record<string, string> = {
  Bezeichnung: "bezeichnung",
  Dienststelle: "dienststelle",
  Kennzeichen: "inventarNr",
  Inventarnr: "inventarNr",
  "Inventar-Nr.": "inventarNr",
  "Klasse 1": "klasse1",
  "Klasse 2": "klasse2",
  "Klasse 3": "klasse3",
  Rufname: "rufname",
};

async function readPopupCatalogPage(
  popup: Page,
  categoryId: string,
  categoryName: string,
): Promise<MaterialCatalogItem[]> {
  const rawItems = await popup.evaluate(
    ({ rawMap, labelMap }) => {
      const clean = (value: string | null | undefined): string =>
        (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
      const grid =
        Array.from(document.querySelectorAll(".x-grid3")).find((el) => el.querySelector(".x-grid3-hd-row")) ?? null;
      if (!grid) {
        return [];
      }
      const columns: Array<{ rawKey: string; field: string }> = [];
      for (const td of Array.from(grid.querySelectorAll(".x-grid3-hd-row td"))) {
        const rawKey = Array.from(td.classList).find((cls) => cls.startsWith("x-grid3-td-"))?.slice("x-grid3-td-".length);
        if (!rawKey || rawKey === "deleted" || rawKey === "menu" || rawKey === "hinweis") {
          continue;
        }
        const label = clean(td.querySelector(".x-grid3-hd-inner")?.textContent ?? td.textContent);
        const field = rawMap[rawKey] || labelMap[label] || "";
        if (field && !columns.some((col) => col.field === field)) {
          columns.push({ rawKey, field });
        }
      }
      const rows: Array<{ id: string; values: Record<string, string> }> = [];
      for (const rowEl of Array.from(grid.querySelectorAll(".x-grid3-row"))) {
        let id: string | null = null;
        for (const input of Array.from(rowEl.querySelectorAll('input[name^="deleted["]'))) {
          const name = input.getAttribute("name") ?? "";
          if (!name.startsWith("deleted[")) {
            continue;
          }
          let rest = name.slice("deleted[".length);
          const close = rest.indexOf("]");
          if (close >= 0) {
            rest = rest.slice(0, close);
          }
          if (rest !== "" && Array.from(rest).every((ch) => ch >= "0" && ch <= "9")) {
            id = rest;
            break;
          }
        }
        if (!id) {
          continue;
        }
        const cellByKey = new Map<string, Element>();
        for (const td of Array.from(rowEl.querySelectorAll("table.x-grid3-row-table > tbody > tr > td"))) {
          const rawKey = Array.from(td.classList).find((cls) => cls.startsWith("x-grid3-td-"))?.slice("x-grid3-td-".length);
          if (rawKey) {
            cellByKey.set(rawKey, td);
          }
        }
        const values: Record<string, string> = {};
        for (const col of columns) {
          const td = cellByKey.get(col.rawKey);
          if (!td) {
            continue;
          }
          const inner = td.querySelector(".x-grid3-cell-inner") ?? td;
          const value = clean((inner as HTMLElement).innerText ?? "");
          if (value !== "") {
            values[col.field] = value;
          }
        }
        rows.push({ id, values });
      }
      return rows;
    },
    { rawMap: CATALOG_RAW_MAP, labelMap: CATALOG_LABEL_MAP },
  );

  const items: MaterialCatalogItem[] = [];
  for (const raw of rawItems) {
    const bezeichnung = raw.values.bezeichnung;
    if (!bezeichnung) {
      continue;
    }
    items.push({
      id: raw.id,
      bezeichnung,
      kategorieId: categoryId,
      kategorie: categoryName,
      typ: raw.values.typ,
      dienststelle: raw.values.dienststelle,
      inventarNr: raw.values.inventarNr,
      klasse1: raw.values.klasse1,
      klasse2: raw.values.klasse2,
      klasse3: raw.values.klasse3,
      rufname: raw.values.rufname,
    });
  }
  return items;
}

async function scanMaterialCatalog(popup: Page): Promise<{ items: MaterialCatalogItem[]; categories: Array<{ id: string; name: string }> }> {
  const firstState = await readPopupCatalogState(popup);
  const categories = firstState.categories;
  if (categories.length === 0) {
    return { items: [], categories: [] };
  }
  const items: MaterialCatalogItem[] = [];
  const seenIds = new Set<string>();
  const firstCategory = categories[0];
  if (!(await disablePopupFilterAndLoadFirstCategory(popup, firstCategory.id))) {
    return { items: [], categories };
  }

  for (let cIndex = 0; cIndex < categories.length; cIndex += 1) {
    const category = categories[cIndex];
    if (cIndex > 0) {
      const switched = await submitPopupCategory(popup, category.id);
      if (!switched) {
        continue;
      }
    }
    const visited = new Set<string>();
    for (let pageIndex = 0; pageIndex < MAX_CATALOG_PAGES; pageIndex += 1) {
      const state = await readPopupCatalogState(popup).catch(() => null);
      if (!state) {
        break;
      }
      const signature = `${state.categoryId}|${state.ids.join(",")}`;
      if (visited.has(signature)) {
        break;
      }
      visited.add(signature);
      const pageItems = await readPopupCatalogPage(popup, category.id, category.name);
      for (const item of pageItems) {
        if (!seenIds.has(item.id)) {
          seenIds.add(item.id);
          items.push(item);
        }
      }
      if (!state.nextAvailable) {
        break;
      }
      const moved = await clickPopupWeiter(popup);
      if (!moved) {
        break;
      }
    }
  }
  return { items, categories };
}

/* -------------------------------------------------------------------------- */
/* Resolution                                                                  */
/* -------------------------------------------------------------------------- */

function candidateFor(item: MaterialCatalogItem): NonNullable<UnresolvedMaterial["kandidaten"]>[number] {
  return {
    id: item.id,
    bezeichnung: item.bezeichnung,
    kategorie: item.kategorie,
    ...(item.inventarNr ? { inventarNr: item.inventarNr } : {}),
    ...(item.klasse1 ? { klasse1: item.klasse1 } : {}),
    ...(item.klasse2 ? { klasse2: item.klasse2 } : {}),
    ...(item.klasse3 ? { klasse3: item.klasse3 } : {}),
    ...(item.dienststelle ? { dienststelle: item.dienststelle } : {}),
  };
}

function resolveRequests(
  inputs: MaterialInput[],
  catalog: MaterialCatalogItem[],
): { resolved: ResolvedMaterialRequest[]; unresolved: UnresolvedMaterial[] } {
  const resolved: ResolvedMaterialRequest[] = [];
  const unresolved: UnresolvedMaterial[] = [];
  const byId = new Map<string, ResolvedMaterialRequest>();

  for (const input of inputs) {
    const raw = String(input.material).trim();
    let matches: MaterialCatalogItem[] = [];
    if (/^\d+$/.test(raw)) {
      matches = catalog.filter((item) => item.id === raw);
    } else {
      const wanted = normalize(raw);
      matches = catalog.filter((item) => normalize(item.bezeichnung) === wanted);
    }

    if (matches.length === 0) {
      const query = normalize(raw);
      const queryTokens = query.split(/\s+/).filter((token) => token.length >= 3);
      const similar = catalog
        .filter((item) => {
          const name = normalize(item.bezeichnung);
          return name.includes(query) || query.includes(name) || queryTokens.some((token) => name.includes(token));
        })
        .slice(0, 10)
        .map(candidateFor);
      unresolved.push({ eingabe: raw, grund: "not_found", ...(similar.length > 0 ? { kandidaten: similar } : {}) });
      continue;
    }
    if (matches.length > 1) {
      unresolved.push({
        eingabe: raw,
        grund: "ambiguous",
        kandidaten: matches.slice(0, 20).map(candidateFor),
      });
      continue;
    }

    const item = matches[0];
    const existing = byId.get(item.id);
    if (existing) {
      existing.menge = Math.round((existing.menge + input.menge) * 1_000_000) / 1_000_000;
      continue;
    }
    const request: ResolvedMaterialRequest = {
      materialId: item.id,
      bezeichnung: item.bezeichnung,
      kategorieId: item.kategorieId,
      kategorie: item.kategorie,
      menge: input.menge,
      ...(item.inventarNr ? { inventarNr: item.inventarNr } : {}),
      ...(item.klasse1 ? { klasse1: item.klasse1 } : {}),
      ...(item.klasse2 ? { klasse2: item.klasse2 } : {}),
      ...(item.klasse3 ? { klasse3: item.klasse3 } : {}),
      ...(item.dienststelle ? { dienststelle: item.dienststelle } : {}),
    };
    byId.set(item.id, request);
    resolved.push(request);
  }

  return { resolved, unresolved };
}

/* -------------------------------------------------------------------------- */
/* Adding materials                                                            */
/* -------------------------------------------------------------------------- */

interface Step2Result {
  ready: boolean;
  fields: string[];
}

async function waitForMaterialEditForm(popup: Page): Promise<Step2Result> {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    try {
      const state = await popup.evaluate(() => {
        const action = document.querySelector("#frmMain")?.getAttribute("action") ?? "";
        if (action.includes("GeraetAdd") && document.querySelector("#action_next")) {
          const counts = Array.from(document.querySelectorAll('input[name^="VAWAanzahl["]')).map(
            (input) => input.getAttribute("name") ?? "",
          );
          return { state: "edit", counts };
        }
        return { state: "loading", counts: [] };
      });
      if (state.state === "edit") {
        return { ready: true, fields: state.counts };
      }
    } catch {
      // navigation
    }
    await popup.waitForTimeout(200);
  }
  return { ready: false, fields: [] };
}

/**
 * Adds materials to an existing event via "Material" -> "Material hinzufügen".
 * Must be called inside browser.runExclusive(). If a material cannot be resolved unambiguously,
 * nothing is added and unresolved candidates are returned for the caller to ask the user.
 */
export async function addMaterialToEvent(
  browser: SybosBrowser,
  eventId: string,
  inputs: MaterialInput[],
): Promise<AddMaterialOutcome> {
  const warnings: string[] = [];
  const emptySummary: MaterialSummary = {
    requested: [],
    added: [],
    alreadyPresent: [],
    failed: [],
    totalMaterials: null,
  };
  const fail = (
    error: NonNullable<AddMaterialOutcome["error"]>,
    message: string,
    extra?: Partial<AddMaterialOutcome>,
  ): AddMaterialOutcome => ({
    ok: false,
    error,
    message,
    unresolved: [],
    summary: emptySummary,
    warnings,
    ...extra,
  });

  if (!/^\d+$/.test(eventId)) {
    return fail("validation_failed", "event_id muss numerisch sein.");
  }
  if (inputs.length === 0) {
    return { ok: true, unresolved: [], summary: emptySummary, warnings };
  }
  for (const input of inputs) {
    if (String(input.material).trim() === "") {
      return fail("validation_failed", "material darf nicht leer sein.");
    }
    if (!Number.isFinite(input.menge) || input.menge <= 0) {
      return fail("validation_failed", "menge muss eine positive Zahl sein.");
    }
  }

  const page = await browser.ensureAppPage();
  await page.goto(materialEventUrl(eventId), { waitUntil: "domcontentloaded" });
  const state = await waitForEventReady(page);
  if (state === "login" || state === "mfa") {
    return fail(
      "not_found_or_no_permission",
      state === "login"
        ? "Anmeldung erforderlich. Bitte sybos_login aufrufen."
        : "MFA-Code erforderlich. Bitte sybos_login aufrufen.",
    );
  }
  if (state !== "form") {
    return fail(
      "not_found_or_no_permission",
      `Die Veranstaltung ${eventId} wurde nicht gefunden oder ist nicht zugänglich.`,
    );
  }
  await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => undefined);
  await page.waitForTimeout(300);

  const eventTimes = await page.evaluate(() => {
    const value = (id: string): string =>
      (document.querySelector(`#${CSS.escape(id)}`) as HTMLInputElement | null)?.value ?? "";
    return { von: value("VAvon"), vont: value("VAvont"), bis: value("VAbis"), bist: value("VAbist") };
  });

  const tab = await openMaterialTab(page);
  if (!tab) {
    return fail("material_add_failed", "Die Registerkarte Material konnte nicht geöffnet werden.");
  }
  const { paneId } = tab;
  let materialFrame: Frame | null = tab.frame;
  const before = await readMaterialFrame(materialFrame).catch(() => ({ ids: [] as string[], total: null as number | null }));
  const existingIds = new Set(before.ids);
  const totalMaterials = before.total;
  let latestTotal: number | null = totalMaterials;

  // 1) Read the full material catalog through the popup (filter for already-added items disabled).
  let catalog: MaterialCatalogItem[] = [];
  const catalogPopup = await openMaterialPopup(page, paneId);
  if (!catalogPopup) {
    return fail("material_add_failed", "Das Auswahlfenster für Material konnte nicht geöffnet werden.");
  }
  try {
    const scanned = await scanMaterialCatalog(catalogPopup);
    catalog = scanned.items;
  } finally {
    await closePopup(catalogPopup);
  }
  if (catalog.length === 0) {
    return fail("material_add_failed", "Der Materialkatalog konnte nicht gelesen werden.");
  }

  // 2) Resolve inputs before selecting anything.
  const { resolved, unresolved } = resolveRequests(inputs, catalog);
  const requested = resolved;
  if (unresolved.length > 0) {
    return {
      ok: false,
      error: "material_need_clarification",
      message:
        "Einige Materialien konnten nicht eindeutig zugeordnet werden. Bitte beim Benutzer nachfragen und die Materialien mit Material-ID oder exakter, eindeutiger Bezeichnung erneut angeben. Es wurde kein Material hinzugefügt.",
      unresolved,
      summary: {
        requested,
        added: [],
        alreadyPresent: [],
        failed: [],
        totalMaterials,
      },
      warnings,
    };
  }

  const alreadyPresent: ResolvedMaterialRequest[] = [];
  const remaining: ResolvedMaterialRequest[] = [];
  for (const item of requested) {
    if (existingIds.has(item.materialId)) {
      alreadyPresent.push(item);
    } else {
      remaining.push(item);
    }
  }
  const added: ResolvedMaterialRequest[] = [];
  const failed: Array<ResolvedMaterialRequest & { reason: string }> = [];

  // 3) Add remaining items in batches of one category/selection page each.
  let guard = 0;
  while (remaining.length > 0 && guard < MAX_BATCHES) {
    guard += 1;
    const categoryId = remaining[0].kategorieId;
    const categoryTargets = remaining.filter((item) => item.kategorieId === categoryId);
    const popup = await openMaterialPopup(page, paneId);
    if (!popup) {
      warnings.push("Das Auswahlfenster für Material konnte nicht erneut geöffnet werden.");
      break;
    }

    const popupDialogs: string[] = [];
    const onPopupDialog = async (dialog: import("playwright-core").Dialog): Promise<void> => {
      popupDialogs.push(dialog.message());
      await dialog.accept().catch(() => undefined);
    };
    popup.on("dialog", onPopupDialog);

    try {
      const switched = await submitPopupCategory(popup, categoryId);
      if (!switched) {
        warnings.push(`Materialkategorie "${categoryTargets[0].kategorie}" konnte nicht geöffnet werden.`);
        for (const item of categoryTargets) {
          failed.push({ ...item, reason: "Materialkategorie konnte nicht geöffnet werden." });
        }
        for (const item of categoryTargets) {
          const idx = remaining.indexOf(item);
          if (idx >= 0) {
            remaining.splice(idx, 1);
          }
        }
        continue;
      }

      let batch: ResolvedMaterialRequest[] = [];
      const visited = new Set<string>();
      for (let pageIndex = 0; pageIndex < MAX_CATALOG_PAGES; pageIndex += 1) {
        const popupState = await readPopupCatalogState(popup);
        const signature = `${popupState.categoryId}|${popupState.ids.join(",")}`;
        if (visited.has(signature)) {
          break;
        }
        visited.add(signature);
        const available = new Set(popupState.ids);
        batch = categoryTargets.filter((item) => available.has(item.materialId) && remaining.includes(item));
        if (batch.length > 0) {
          break;
        }
        if (!popupState.nextAvailable) {
          break;
        }
        const moved = await clickPopupWeiter(popup);
        if (!moved) {
          break;
        }
      }

      if (batch.length === 0) {
        warnings.push(
          `Material der Kategorie "${categoryTargets[0].kategorie}" wurde im Auswahlfenster nicht gefunden.`,
        );
        for (const item of categoryTargets) {
          failed.push({ ...item, reason: "Im Auswahlfenster nicht auffindbar." });
          const idx = remaining.indexOf(item);
          if (idx >= 0) {
            remaining.splice(idx, 1);
          }
        }
        continue;
      }

      for (const item of batch) {
        await popup.locator(`input[name="deleted[${item.materialId}]"]`).check({ timeout: 5_000 });
      }

      await popup.locator("#action_save").click();
      const step2 = await waitForMaterialEditForm(popup);
      if (!step2.ready) {
        warnings.push(
          `Das Materialformular konnte nicht geöffnet werden${popupDialogs.length ? `: ${popupDialogs.join(" | ")}` : "."}`,
        );
        for (const item of batch) {
          failed.push({ ...item, reason: "Materialformular konnte nicht geöffnet werden." });
          const idx = remaining.indexOf(item);
          if (idx >= 0) {
            remaining.splice(idx, 1);
          }
        }
        continue;
      }

      // Step 2: set quantity for each selected item and fall back to event times if needed.
      let batchFormOk = true;
      for (const item of batch) {
        const fieldName = `VAWAanzahl[${item.materialId}]`;
        const field = popup.locator(`input[name="${fieldName}"]`);
        if ((await field.count()) === 0) {
          warnings.push(`Mengenfeld für "${item.bezeichnung}" (ID ${item.materialId}) nicht gefunden.`);
          batchFormOk = false;
          break;
        }
        await field.fill(formatMenge(item.menge));
      }
      if (batchFormOk) {
        const timeValues: Array<[string, string]> = [
          ["VAWAvon", eventTimes.von],
          ["VAWAvont", eventTimes.vont],
          ["VAWAbis", eventTimes.bis],
          ["VAWAbist", eventTimes.bist],
        ];
        for (const [name, fallback] of timeValues) {
          const field = popup.locator(`input[name="${name}"]`);
          if ((await field.count()) === 0) {
            batchFormOk = false;
            warnings.push(`Zeitfeld ${name} im Materialformular nicht gefunden.`);
            break;
          }
          const current = (await field.inputValue().catch(() => "")).trim();
          if (current === "") {
            if (!fallback) {
              batchFormOk = false;
              warnings.push(`Zeitfeld ${name} ist leer und es gibt keinen Veranstaltungszeit-Fallback.`);
              break;
            }
            await field.fill(fallback);
          }
        }
      }

      if (!batchFormOk) {
        for (const item of batch) {
          failed.push({ ...item, reason: "Materialformular unvollständig." });
          const idx = remaining.indexOf(item);
          if (idx >= 0) {
            remaining.splice(idx, 1);
          }
        }
        continue;
      }

      // Verify quantity fields before saving.
      for (const item of batch) {
        const value = (
          await popup.locator(`input[name="VAWAanzahl[${item.materialId}]"]`).inputValue().catch(() => "")
        ).trim();
        if (value === "") {
          batchFormOk = false;
          warnings.push(`Menge für "${item.bezeichnung}" konnte nicht gesetzt werden.`);
          break;
        }
      }
      if (!batchFormOk) {
        for (const item of batch) {
          failed.push({ ...item, reason: "Menge konnte nicht gesetzt werden." });
          const idx = remaining.indexOf(item);
          if (idx >= 0) {
            remaining.splice(idx, 1);
          }
        }
        continue;
      }

      const closedPromise = popup.waitForEvent("close", { timeout: 15_000 }).then(() => true).catch(() => false);
      await popup.locator("#action_next").click();
      const closed = await Promise.race([
        closedPromise,
        popup.waitForTimeout(15_000).then(() => false).catch(() => false),
      ]);
      if (!closed && !popup.isClosed()) {
        const stillOpenText = await popup.locator("body").innerText().catch(() => "");
        warnings.push(
          `Das Speichern des Materials wurde nicht abgeschlossen${popupDialogs.length ? `: ${popupDialogs.join(" | ")}` : `. Status: ${clean(stillOpenText).slice(0, 160)}`}`,
        );
        for (const item of batch) {
          failed.push({ ...item, reason: "Speichern nicht bestätigt." });
          const idx = remaining.indexOf(item);
          if (idx >= 0) {
            remaining.splice(idx, 1);
          }
        }
        continue;
      }

      // The material frame of the event reloads automatically after the popup closes.
      const batchIds = new Set(batch.map((item) => item.materialId));
      let verified = false;
      let verifiedTotal: number | null = null;
      const verifyDeadline = Date.now() + 9_000;
      while (Date.now() < verifyDeadline) {
        await page.waitForTimeout(300);
        const freshFrame: Frame | null = (await getMaterialFrame(page, paneId)) ?? materialFrame;
        if (!freshFrame) {
          continue;
        }
        try {
          const after = await readMaterialFrame(freshFrame);
          if ([...batchIds].every((id) => after.ids.includes(id))) {
            verified = true;
            verifiedTotal = after.total;
            materialFrame = freshFrame;
            break;
          }
        } catch {
          // frame still reloading
        }
      }

      if (!verified) {
        warnings.push(
          `Material ${batch.map((item) => `${item.bezeichnung} (ID ${item.materialId})`).join(", ")} konnte nach dem Speichern nicht in der Materialliste bestätigt werden.`,
        );
        for (const item of batch) {
          failed.push({ ...item, reason: "Nach dem Speichern nicht in der Materialliste gefunden." });
          const idx = remaining.indexOf(item);
          if (idx >= 0) {
            remaining.splice(idx, 1);
          }
        }
        continue;
      }

      for (const item of batch) {
        added.push(item);
        const idx = remaining.indexOf(item);
        if (idx >= 0) {
          remaining.splice(idx, 1);
        }
      }
      if (verifiedTotal !== null) {
        latestTotal = verifiedTotal;
      }
    } finally {
      popup.off("dialog", onPopupDialog);
      await closePopup(popup);
    }
  }

  for (const item of remaining) {
    if (!failed.some((entry) => entry.materialId === item.materialId)) {
      failed.push({ ...item, reason: "Nicht hinzugefügt (Maximalzahl an Durchgängen erreicht)." });
    }
  }

  let finalTotal = latestTotal;
  try {
    const finalFrame = (await getMaterialFrame(page, paneId)) ?? materialFrame;
    if (finalFrame) {
      const finalState = await readMaterialFrame(finalFrame);
      finalTotal = finalState.total ?? finalTotal;
    }
  } catch {
    // keep last known total
  }

  const summary: MaterialSummary = {
    requested,
    added,
    alreadyPresent,
    failed,
    totalMaterials: finalTotal,
  };

  if (added.length === 0 && failed.length > 0) {
    return {
      ok: false,
      error: "material_add_failed",
      message: "Es konnte kein Material hinzugefügt werden. Hinweise prüfen.",
      unresolved: [],
      summary,
      warnings,
    };
  }

  return { ok: true, unresolved: [], summary, warnings };
}

export type { MaterialCatalogItem as MaterialCatalogEntry };
