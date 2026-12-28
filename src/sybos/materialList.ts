import type { Page } from "playwright-core";
import type { SybosBrowser } from "../browser.js";
import { BASE_URL } from "../config.js";

export const MATERIAL_LIST_URL = new URL("index.php?comp=sybMaterial&s=WartikelList", BASE_URL).toString();

export type MaterialListStatus = "aktiv" | "inaktiv" | "alle";

export interface MaterialListOptions {
  watcode?: string | string[];
  status?: MaterialListStatus;
  suche?: string;
  maxResults?: number;
}

export interface MaterialListRow {
  materialId: string;
  watcode: string;
  kategorie: string;
  bezeichnung?: string;
  behoerdlichesKennzeichen?: string;
  rufname?: string;
  standort?: string;
  inventarNr?: string;
  zusatzInventarNr?: string;
  raum?: string;
  hersteller?: string;
  herstellerTyp?: string;
  baujahr?: string;
  seriennummer?: string;
  klasse1?: string;
  klasse1Kurz?: string;
  klasse2?: string;
  klasse2Kurz?: string;
  klasse3?: string;
  klasse3Kurz?: string;
  dienststelle?: string;
  bemerkung?: string;
  zubehoer?: string;
  anschaffungsdatum?: string;
  verfuegbarVon?: string;
  verfuegbarBis?: string;
  vorlage?: string;
}

export interface MaterialCategorySummary {
  watcode: string;
  kategorie: string;
  total: number | null;
  read: number;
  pagesRead: number;
  complete: boolean;
}

export interface MaterialListSuccess {
  ok: true;
  readAt: string;
  sourceUrl: string;
  filters: {
    watcodes: string[];
    status: MaterialListStatus;
    suche: string | null;
  };
  categories: MaterialCategorySummary[];
  total: number;
  returned: number;
  truncated: boolean;
  materials: MaterialListRow[];
}

export interface MaterialListFailure {
  ok: false;
  error: "login_required" | "validation_failed" | "unexpected_page";
  state?: "login_required" | "mfa_required";
  message: string;
  details?: Record<string, unknown>;
}

export type MaterialListResult = MaterialListSuccess | MaterialListFailure;

const MAX_CATEGORY_PAGES = 30;
const DEFAULT_MAX_RESULTS = 500;

function clean(value: string | null | undefined): string {
  return (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

interface CategoryInfo {
  watcode: string;
  kategorie: string;
}

const RAW_KEY_MAP: Record<string, string> = {
  WAname: "bezeichnung",
  WAbehoerdnr: "behoerdlichesKennzeichen",
  WArufname: "rufname",
  Standort: "standort",
  WARTIKEL_WAinvnr: "inventarNr",
  WARTIKEL_WAinvnr2: "zusatzInventarNr",
  WALagerort: "raum",
  WAherst: "hersteller",
  WAhersttyp: "herstellerTyp",
  WAherstj: "baujahr",
  WARTIKEL_WAseriennr: "seriennummer",
  WAGname1: "klasse1",
  WAGkurz1: "klasse1Kurz",
  WAGname2: "klasse2",
  WAGkurz2: "klasse2Kurz",
  WAGname3: "klasse3",
  WAGkurz3: "klasse3Kurz",
  ABname: "dienststelle",
  WAtxt: "bemerkung",
  WAtxt2: "zubehoer",
  id: "materialId",
  WAansch: "anschaffungsdatum",
  WAverfvon: "verfuegbarVon",
  WAverfbis: "verfuegbarBis",
  VorlageBezeichnung: "vorlage",
};

const LABEL_MAP: Record<string, string> = {
  Bezeichnung: "bezeichnung",
  "Behördliches Kennzeichen": "behoerdlichesKennzeichen",
  Rufname: "rufname",
  Standort: "standort",
  "Inventar-Nummer": "inventarNr",
  "Zusatz-Inventar-Nummer": "zusatzInventarNr",
  Raum: "raum",
  "Hersteller Marke": "hersteller",
  "Hersteller Type": "herstellerTyp",
  "Baujahr / Herstellungs-Jahr": "baujahr",
  Seriennummer: "seriennummer",
  "Klasse 1": "klasse1",
  "Kurzbezeichnung Klasse 1": "klasse1Kurz",
  "Klasse 2": "klasse2",
  "Kurzbezeichnung Klasse 2": "klasse2Kurz",
  "Klasse 3": "klasse3",
  "Kurzbezeichnung Klasse 3": "klasse3Kurz",
  Dienststelle: "dienststelle",
  Bemerkung: "bemerkung",
  Zubehör: "zubehoer",
  "syBOS-ID": "materialId",
  "Anschaffungs-Datum": "anschaffungsdatum",
  "Verfügbar von": "verfuegbarVon",
  "Verfügbar bis": "verfuegbarBis",
  Vorlage: "vorlage",
};

const IGNORED_KEYS = ["deleted", "menu", "status", "symbol"];

function categoryUrl(watcode: string): string {
  return `${MATERIAL_LIST_URL}&WATcode=${encodeURIComponent(watcode)}`;
}

type ListState = "form" | "login" | "mfa" | "denied" | "unknown";

async function waitForMaterialListState(page: Page): Promise<ListState> {
  const deadline = Date.now() + 12_000;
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
        if (/Keine Berechtigung|nicht berechtigt/i.test(text) && !document.querySelector("#frmListeListSelectRight2")) {
          return "denied";
        }
        if (
          document.querySelector("#frmMain") &&
          (document.querySelector("#frmListeListSelectRight2") ||
            document.querySelector('a[href*="WATcode="]') ||
            document.querySelector(".x-grid3-hd-row")) &&
          !document.querySelector('input[type="password"]')
        ) {
          return "form";
        }
        return "unknown";
      });
      if (state !== "unknown") {
        return state as ListState;
      }
    } catch {
      // navigation in progress
    }
    await page.waitForTimeout(200);
  }
  return "unknown";
}

async function readCategories(page: Page): Promise<CategoryInfo[]> {
  return page.evaluate(() => {
    const clean = (value: string | null | undefined): string =>
      (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    const seen = new Set<string>();
    const result: Array<{ watcode: string; kategorie: string }> = [];
    for (const anchor of Array.from(document.querySelectorAll("a[href]"))) {
      const href = anchor.getAttribute("href") ?? "";
      if (!/WartikelList/.test(href) || !/[?&]WATcode=/.test(href)) {
        continue;
      }
      const match = /[?&]WATcode=([A-Za-z0-9_]+)/.exec(href);
      const label = clean((anchor as HTMLElement).innerText);
      if (!match || label === "" || seen.has(match[1])) {
        continue;
      }
      seen.add(match[1]);
      result.push({ watcode: match[1], kategorie: label });
    }
    return result;
  });
}

interface RawMaterialListPage {
  summaryTotal: number | null;
  nextHref: string | null;
  currentUrl: string;
  rows: Array<Record<string, string>>;
}

function extractMaterialListPage(page: Page): Promise<RawMaterialListPage> {
  return page.evaluate(
    ({ rawMap, labelMap, ignoredKeys }) => {
      const clean = (value: string | null | undefined): string =>
        (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
      const grid =
        document.querySelector("#grid") ??
        Array.from(document.querySelectorAll(".x-grid3")).find((el) => el.querySelector(".x-grid3-hd-row"));
      const bodyText = clean(document.body?.innerText ?? "");
      const summary = /-Liste\s*\((\d+)\s*-\s*(\d+)\s+von\s+(\d+)\)/.exec(bodyText);
      const summaryTotal = summary ? Number(summary[3]) : null;
      const anchors = Array.from(document.querySelectorAll("a[href]")).map((a) => ({
        text: clean((a as HTMLElement).innerText || a.getAttribute("title") || "").toLowerCase(),
        href: a.getAttribute("href") ?? "",
      }));
      const next = anchors.find(
        (link) => (link.text === "weiter" || link.text === "next") && /[?&]from=\d+/.test(link.href),
      );
      const nextHref = next && !/^(#|javascript:)/i.test(next.href) ? next.href : null;

      if (!grid) {
        return { summaryTotal, nextHref, currentUrl: window.location.href, rows: [] };
      }

      const columns: Array<{ rawKey: string; field: string }> = [];
      for (const td of Array.from(grid.querySelectorAll(".x-grid3-hd-row td"))) {
        const rawKey = Array.from(td.classList).find((cls) => cls.startsWith("x-grid3-td-"))?.slice("x-grid3-td-".length);
        if (!rawKey || ignoredKeys.includes(rawKey)) {
          continue;
        }
        const label = clean(td.querySelector(".x-grid3-hd-inner")?.textContent ?? td.textContent);
        if (label === "" || label === "Aktion") {
          continue;
        }
        const field = rawMap[rawKey] || labelMap[label] || "";
        if (field && !columns.some((col) => col.field === field)) {
          columns.push({ rawKey, field });
        }
      }

      const parseBracketId = (name: string, prefix: string): string | null => {
        if (!name.startsWith(prefix)) {
          return null;
        }
        let rest = name.slice(prefix.length);
        const close = rest.indexOf("]");
        if (close >= 0) {
          rest = rest.slice(0, close);
        }
        return rest !== "" && Array.from(rest).every((ch) => ch >= "0" && ch <= "9") ? rest : null;
      };

      const rows: Array<Record<string, string>> = [];
      for (const rowEl of Array.from(grid.querySelectorAll(".x-grid3-row"))) {
        const cellByKey = new Map<string, Element>();
        for (const td of Array.from(rowEl.querySelectorAll("table.x-grid3-row-table > tbody > tr > td"))) {
          const rawKey = Array.from(td.classList).find((cls) => cls.startsWith("x-grid3-td-"))?.slice("x-grid3-td-".length);
          if (rawKey) {
            cellByKey.set(rawKey, td);
          }
        }
        const row: Record<string, string> = {};
        for (const col of columns) {
          const td = cellByKey.get(col.rawKey);
          if (!td) {
            continue;
          }
          const inner = td.querySelector(".x-grid3-cell-inner") ?? td;
          const value = clean((inner as HTMLElement).innerText ?? "");
          if (value !== "") {
            row[col.field] = value;
          }
        }
        if (!row.materialId) {
          for (const input of Array.from(rowEl.querySelectorAll('input[name^="selected["]'))) {
            const id = parseBracketId(input.getAttribute("name") ?? "", "selected[");
            if (id) {
              row.materialId = id;
              break;
            }
          }
        }
        if (!row.materialId) {
          for (const input of Array.from(rowEl.querySelectorAll('input[name^="id_tbl["]'))) {
            const value = clean(input.getAttribute("value") ?? "");
            if (/^\d+$/.test(value)) {
              row.materialId = value;
              break;
            }
          }
        }
        rows.push(row);
      }

      return { summaryTotal, nextHref, currentUrl: window.location.href, rows };
    },
    { rawMap: RAW_KEY_MAP, labelMap: LABEL_MAP, ignoredKeys: IGNORED_KEYS },
  );
}

function loginFailure(state: "login_required" | "mfa_required"): MaterialListFailure {
  return {
    ok: false,
    error: "login_required",
    state,
    message:
      state === "mfa_required"
        ? "MFA-Code erforderlich. Bitte sybos_login aufrufen und den Code im Browser eingeben."
        : "Anmeldung erforderlich oder abgelaufen. Bitte sybos_login aufrufen und im Browser anmelden.",
  };
}

export async function readMaterialList(
  browser: SybosBrowser,
  options: MaterialListOptions = {},
): Promise<MaterialListResult> {
  const status: MaterialListStatus = options.status ?? "aktiv";
  const maxResults = Math.max(1, Math.min(2000, Math.floor(options.maxResults ?? DEFAULT_MAX_RESULTS)));
  const search = options.suche?.trim() ? options.suche.trim() : null;

  const page = await browser.ensureAppPage();
  await page.goto(categoryUrl("fuhrp"), { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => undefined);
  await page.waitForTimeout(350);
  let state = await waitForMaterialListState(page);
  if (state === "login" || state === "mfa") {
    return loginFailure(state === "login" ? "login_required" : "mfa_required");
  }
  if (state !== "form") {
    return {
      ok: false,
      error: "unexpected_page",
      message: "Die Materialliste konnte nicht geladen werden.",
    };
  }

  let categories = await readCategories(page);
  if (categories.length === 0) {
    return {
      ok: false,
      error: "unexpected_page",
      message: "Die Materialkategorien (WATcodes) konnten nicht gelesen werden.",
    };
  }

  const rawWatcodes = options.watcode === undefined ? [] : Array.isArray(options.watcode) ? options.watcode : [options.watcode];
  let selectedCodes: string[];
  if (rawWatcodes.length === 0) {
    selectedCodes = categories.map((category) => category.watcode);
  } else {
    const available = new Map(categories.map((category) => [category.watcode.toLowerCase(), category.watcode]));
    selectedCodes = [];
    for (const raw of rawWatcodes) {
      const wanted = raw.trim().toLowerCase();
      const code = available.get(wanted);
      if (!code) {
        return {
          ok: false,
          error: "validation_failed",
          message: `Unbekannter WATcode "${raw}".`,
          details: {
            verfuegbareWatcodes: categories.map((category) => ({
              watcode: category.watcode,
              kategorie: category.kategorie,
            })),
          },
        };
      }
      if (!selectedCodes.includes(code)) {
        selectedCodes.push(code);
      }
    }
  }
  const categoryByCode = new Map(categories.map((category) => [category.watcode, category]));
  categories = selectedCodes.map((code) => categoryByCode.get(code)).filter((c): c is CategoryInfo => Boolean(c));

  const collected: MaterialListRow[] = [];
  const categorySummaries: MaterialCategorySummary[] = [];

  for (const category of categories) {
    await page.goto(categoryUrl(category.watcode), { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => undefined);
    await page.waitForTimeout(300);
    state = await waitForMaterialListState(page);
    if (state === "login" || state === "mfa") {
      return loginFailure(state === "login" ? "login_required" : "mfa_required");
    }
    if (state !== "form") {
      return {
        ok: false,
        error: "unexpected_page",
        message: `Die Materialkategorie "${category.kategorie}" (${category.watcode}) konnte nicht geladen werden.`,
      };
    }

    // Apply filters explicitly; syBOS remembers list filters in the PHP session.
    const navPromise = page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 12_000 }).catch(() => null);
    const submitted = await page
      .evaluate((wantedStatus) => {
        const form = document.querySelector("#frmMain") as HTMLFormElement | null;
        if (!form) {
          return false;
        }
        const setValue = (selector: string, value: string): void => {
          const element = document.querySelector(selector) as HTMLInputElement | HTMLSelectElement | null;
          if (element) {
            element.value = value;
          }
        };
        const subSelect = document.querySelector("#frmMselectItem") as HTMLSelectElement | null;
        if (subSelect) {
          const allSubs = Array.from(subSelect.options)
            .map((option) => option.value)
            .filter((value) => value !== "")
            .join(",");
          setValue('input[name="frmMselectItem"]', allSubs);
        }
        const statusSelect = document.querySelector("#frmListeListSelectRight2") as HTMLSelectElement | null;
        let statusValue = wantedStatus;
        if (statusSelect && wantedStatus === "2") {
          const allOption = Array.from(statusSelect.options).find((option) => {
            const text = (option.textContent ?? "").replace(/\u00a0/g, " ").trim();
            return text === "-";
          });
          if (allOption) {
            statusValue = allOption.value;
          }
        }
        setValue('input[name="frmListeListSelectRight2"]', statusValue);
        setValue("#frmListeListAnf", "");
        setValue("#extsWAGnr2", "0");
        setValue("#extsWAGnr3", "");
        setValue("#extsWArefnr", "0");
        setValue("#extsWAseriennr", "");
        setValue("#extsWAinvnr", "");
        setValue("#extsWAinvnr2", "");
        setValue("#extsWAbesitzerStr", "");
        setValue("#extsWAlieferantnrStr", "");
        setValue('input[name="extsWAbesitzer"]', "");
        setValue('input[name="extsWAlieferantnr"]', "");
        form.submit();
        return true;
      }, status === "aktiv" ? "0" : status === "inaktiv" ? "1" : "2")
      .catch(() => false);
    if (!submitted) {
      return {
        ok: false,
        error: "unexpected_page",
        message: `Die Filter für "${category.kategorie}" konnten nicht angewendet werden.`,
      };
    }
    await navPromise;
    await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => undefined);
    await page.waitForTimeout(300);
    state = await waitForMaterialListState(page);
    if (state === "login" || state === "mfa") {
      return loginFailure(state === "login" ? "login_required" : "mfa_required");
    }

    let categoryTotal: number | null = null;
    let categoryRows = 0;
    let pagesRead = 0;
    let complete = false;
    const visited = new Set<string>();

    while (pagesRead < MAX_CATEGORY_PAGES) {
      const raw = await extractMaterialListPage(page);
      if (raw.summaryTotal !== null) {
        categoryTotal = raw.summaryTotal;
      }
      if (visited.has(raw.currentUrl)) {
        complete = true;
        break;
      }
      visited.add(raw.currentUrl);
      pagesRead += 1;
      for (const values of raw.rows) {
        const materialId = values.materialId ?? "";
        const rest: Record<string, string> = { ...values };
        delete rest.materialId;
        collected.push({
          materialId,
          watcode: category.watcode,
          kategorie: category.kategorie,
          ...rest,
        });
        categoryRows += 1;
      }
      if (!raw.nextHref) {
        complete = true;
        break;
      }
      const nextUrl = new URL(raw.nextHref, page.url()).toString();
      if (visited.has(nextUrl)) {
        complete = true;
        break;
      }
      await page.goto(nextUrl, { waitUntil: "domcontentloaded" });
      await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => undefined);
      await page.waitForTimeout(250);
      const nextState = await waitForMaterialListState(page);
      if (nextState === "login" || nextState === "mfa") {
        return loginFailure(nextState === "login" ? "login_required" : "mfa_required");
      }
    }

    if (categoryTotal === null) {
      categoryTotal = complete ? categoryRows : null;
    }
    categorySummaries.push({
      watcode: category.watcode,
      kategorie: category.kategorie,
      total: categoryTotal,
      read: categoryRows,
      pagesRead,
      complete,
    });
  }

  const searchLower = search?.toLowerCase() ?? null;
  const filtered = searchLower
    ? collected.filter((row) => {
        const haystack = Object.values(row).filter(Boolean).join(" ").toLowerCase();
        return haystack.includes(searchLower);
      })
    : collected;
  const returnedRows = filtered.slice(0, maxResults);

  return {
    ok: true,
    readAt: new Date().toISOString(),
    sourceUrl: MATERIAL_LIST_URL,
    filters: {
      watcodes: categories.map((category) => category.watcode),
      status,
      suche: search,
    },
    categories: categorySummaries,
    total: filtered.length,
    returned: returnedRows.length,
    truncated: filtered.length > returnedRows.length,
    materials: returnedRows,
  };
}
