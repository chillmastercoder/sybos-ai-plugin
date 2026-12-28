import type { Frame, Page } from "playwright-core";
import type { SybosBrowser } from "../browser.js";
import { BASE_URL } from "../config.js";
import { eventUrl } from "./eventCreate.js";
import type { ColumnInfo } from "./personList.js";

export const EVENT_LIST_URL = new URL(
  "index.php?comp=sybVeranstaltung&s=VeranstaltungListe",
  BASE_URL,
).toString();

export const EVENT_GET_SECTIONS = ["stammdaten", "teilnehmer", "material", "dokumente", "raeume"] as const;
export type EventGetSection = (typeof EVENT_GET_SECTIONS)[number];

const MAX_EVENT_LIST_PAGES = 30;
const MAX_EVENT_TAB_PAGES = 20;
const DEFAULT_MAX_RESULTS = 200;

/* -------------------------------------------------------------------------- */
/* Option names / shared helpers                                               */
/* -------------------------------------------------------------------------- */

export interface EventListOptions {
  year?: number;
  fachbereich?: string | number;
  vorlage?: string | number;
  status?: string;
  bearbeitungsstatus?: string;
  von?: string;
  bis?: string;
  suche?: string;
  maxResults?: number;
}

export interface EventListRow {
  eventId: string | null;
  von?: string;
  bis?: string;
  vorlage?: string;
  bezeichnung?: string;
  fachbereich?: string;
  ort?: string;
  status?: string;
  typ?: string;
  jahresplanung?: string;
  dienststelle?: string;
  bearbeitungsStatus?: string;
  anzahlTeilnehmer?: string;
  punkte?: string;
}

export interface EventListSuccess {
  ok: true;
  readAt: string;
  sourceUrl: string;
  filters: {
    year: number;
    fachbereich: { id: string; name: string } | null;
    vorlage: { id: string; name: string } | null;
    status: string | null;
    bearbeitungsstatus: string | null;
    von: string | null;
    bis: string | null;
    suche: string | null;
  };
  serverTotal: number | null;
  total: number;
  returned: number;
  truncated: boolean;
  rows: EventListRow[];
}

export interface EventReadFailure {
  ok: false;
  error: "login_required" | "validation_failed" | "not_found_or_no_permission" | "unexpected_page";
  state?: "login_required" | "mfa_required" | "unknown";
  message: string;
  details?: Record<string, unknown>;
  eventId?: string;
}

export type EventListResult = EventListSuccess | EventReadFailure;

export interface EventStammdaten {
  eventId: string;
  fachbereich: string | null;
  fachbereichId: string | null;
  vorlage: string | null;
  vorlageId: string | null;
  bezeichnung: string | null;
  dienststelle: string | null;
  dienststelleId: string | null;
  beginn: string | null;
  ende: string | null;
  dauerStunden: string | null;
  ort: string | null;
  inhalt: string | null;
  voraussetzungen: string | null;
  bemerkung: string | null;
  punkte: string | null;
  typ: string | null;
  zusatzteilnehmer: { gesamt: string | null; weiblich: string | null; maennlich: string | null };
  oeffentlicheHauptveranstaltung: boolean | null;
  referenz: { eventId: string | null; bezeichnung: string | null } | null;
  jahresplanung: boolean | null;
  anmeldung: string | null;
  status: string | null;
  bearbeitungsStatus: string | null;
  objekt: string | null;
  objektId: string | null;
  geaendertAm: string | null;
  geaendertVon: string | null;
  erstelltAm: string | null;
  erstelltVon: string | null;
}

export interface EventGridSectionResult {
  total: number | null;
  complete: boolean;
  hasMore: boolean;
  pagesRead: number;
  columns: ColumnInfo[];
  rows: Array<Record<string, string>>;
}

export interface EventGetSuccess {
  ok: true;
  eventId: string;
  bezeichnung: string | null;
  readAt: string;
  sourceUrl: string;
  includedSections: EventGetSection[];
  data: Partial<Record<EventGetSection, EventStammdaten | EventGridSectionResult>>;
  warnings?: string[];
}

export type EventGetResult = EventGetSuccess | EventReadFailure;

export interface EventGetOptions {
  eventId: string;
  sections?: EventGetSection[];
}

function clean(value: string | null | undefined): string {
  return (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function textOrNull(value: string | null | undefined): string | null {
  const trimmed = (value ?? "").trim();
  return trimmed === "" || trimmed === "-" ? null : trimmed;
}

function labelOrNull(value: string | null | undefined): string | null {
  const trimmed = clean(value);
  return trimmed === "" || trimmed === "-" ? null : trimmed;
}

function loginFailure(state: "login_required" | "mfa_required" | "unknown"): EventReadFailure {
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

function viennaYear(): number {
  return Number(new Intl.DateTimeFormat("en", { timeZone: "Europe/Vienna", year: "numeric" }).format(new Date()));
}

function parseDateOnly(input: string): { formatted: string; stamp: number } | null {
  const value = input.trim();
  let year = 0;
  let month = 0;
  let day = 0;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value);
  if (match) {
    year = Number(match[1]);
    month = Number(match[2]);
    day = Number(match[3]);
  } else {
    match = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value);
    if (!match) {
      return null;
    }
    day = Number(match[1]);
    month = Number(match[2]);
    year = Number(match[3]);
  }
  if (year < 1900 || year > 2200 || month < 1 || month > 12) {
    return null;
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return null;
  }
  const pad = (n: number): string => String(n).padStart(2, "0");
  return { formatted: `${pad(day)}.${pad(month)}.${year}`, stamp: Date.UTC(year, month - 1, day) };
}

type PageKind = "login" | "mfa" | "list" | "event" | "denied" | "unknown";

async function waitForPageKind(page: Page, kind: "list" | "event"): Promise<PageKind> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try {
      const state = await page.evaluate((wanted) => {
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
        if (wanted === "list") {
          if (document.querySelector("#extsFilterJahr") && document.querySelector("#frmMselectItem")) {
            return "list";
          }
        } else if (document.querySelector("#VAvon") && document.querySelector("#VAstatus") && document.querySelector("#frmMain")) {
          return "event";
        }
        if (/Keine Berechtigung|nicht berechtigt|nicht gefunden/i.test(text)) {
          return "denied";
        }
        return "unknown";
      }, kind);
      if (state !== "unknown") {
        return state as PageKind;
      }
    } catch {
      // navigation in progress
    }
    await page.waitForTimeout(200);
  }
  return "unknown";
}

/* -------------------------------------------------------------------------- */
/* Event list                                                                  */
/* -------------------------------------------------------------------------- */

const EVENT_LIST_RAW_MAP: Record<string, string> = {
  von: "von",
  bis: "bis",
  VorlageVAbezeichnung1: "vorlage",
  VAbezeichnung2: "bezeichnung",
  REFERAT: "fachbereich",
  VAort: "ort",
  VAstatusStr: "status",
  VAtypestr: "typ",
  VAjahresplanung: "jahresplanung",
  ABname: "dienststelle",
  VAbest: "bearbeitungsStatus",
  CNT_TN: "anzahlTeilnehmer",
  VApunkte: "punkte",
};

const EVENT_LIST_LABEL_MAP: Record<string, string> = {
  von: "von",
  bis: "bis",
  Vorlage: "vorlage",
  Bezeichnung: "bezeichnung",
  Fachbereich: "fachbereich",
  Ort: "ort",
  Status: "status",
  Typ: "typ",
  Jahresplanung: "jahresplanung",
  Dienststelle: "dienststelle",
  "Bearbeitungs-Status": "bearbeitungsStatus",
  "Anzahl der Teilnehmer": "anzahlTeilnehmer",
  Punkte: "punkte",
};

const EVENT_LIST_IGNORED_KEYS = ["deleted", "menu", "status"];

interface RawEventListPage {
  summaryTotal: number | null;
  nextHref: string | null;
  currentUrl: string;
  rows: Array<{ eventId: string | null; values: Record<string, string> }>;
}

function extractEventListPage(page: Page): Promise<RawEventListPage> {
  return page.evaluate(
    ({ rawMap, labelMap, ignoredKeys }) => {
      const clean = (value: string | null | undefined): string =>
        (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();

      const slug = (label: string): string => {
        const replaced = label
          .toLowerCase()
          .replace(/ä/g, "ae")
          .replace(/ö/g, "oe")
          .replace(/ü/g, "ue")
          .replace(/ß/g, "ss")
          .replace(/[^a-z0-9]+/g, " ")
          .trim();
        if (!replaced) {
          return "";
        }
        const parts = replaced.split(/\s+/);
        return parts[0] + parts.slice(1).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("");
      };

      const grid = document.querySelector("#grid");
      const bodyText = clean(document.body?.innerText ?? "");
      const summary = /Übersicht\s*\((\d+)\s*-\s*(\d+)\s+von\s+(\d+)\)/.exec(bodyText);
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
        const field = rawMap[rawKey] || labelMap[label] || `col_${slug(label)}`;
        if (field === "col_") {
          continue;
        }
        if (!columns.some((col) => col.field === field)) {
          columns.push({ rawKey, field });
        }
      }

      const digitsAfter = (value: string, marker: string): string | null => {
        const index = value.indexOf(marker);
        if (index < 0) {
          return null;
        }
        let pos = index + marker.length;
        let digits = "";
        while (pos < value.length && value[pos] >= "0" && value[pos] <= "9") {
          digits += value[pos];
          pos += 1;
        }
        return digits === "" ? null : digits;
      };

      const rows = Array.from(grid.querySelectorAll(".x-grid3-row")).map((rowEl) => {
        let eventId: string | null = null;
        for (const input of Array.from(rowEl.querySelectorAll('input[name^="deleted["]'))) {
          const name = input.getAttribute("name") ?? "";
          if (name.startsWith("deleted[")) {
            let rest = name.slice("deleted[".length);
            const close = rest.indexOf("]");
            if (close >= 0) {
              rest = rest.slice(0, close);
            }
            if (rest !== "" && Array.from(rest).every((ch) => ch >= "0" && ch <= "9")) {
              eventId = rest;
              break;
            }
          }
        }
        if (!eventId) {
          for (const anchor of Array.from(rowEl.querySelectorAll("a[onclick]"))) {
            const onclick = anchor.getAttribute("onclick") ?? "";
            eventId = digitsAfter(onclick, "delete=") ?? digitsAfter(onclick, "&id=") ?? digitsAfter(onclick, "?id=");
            if (eventId) {
              break;
            }
          }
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
          let value = clean((inner as HTMLElement).innerText ?? "");
          if (!value) {
            const images = Array.from(td.querySelectorAll("img"))
              .map((img) => clean(img.getAttribute("alt") || img.getAttribute("title") || ""))
              .filter((text) => text !== "" && !/^blank$/i.test(text));
            if (images.length > 0) {
              value = images.join(", ");
            }
          }
          if (value !== "") {
            values[col.field] = value;
          }
        }
        return { eventId, values };
      });

      return { summaryTotal, nextHref, currentUrl: window.location.href, rows };
    },
    {
      rawMap: EVENT_LIST_RAW_MAP,
      labelMap: EVENT_LIST_LABEL_MAP,
      ignoredKeys: EVENT_LIST_IGNORED_KEYS,
    },
  );
}

interface EventFilterOption {
  id: string;
  name: string;
}

interface EventListMeta {
  fachbereiche: EventFilterOption[];
  vorlagen: EventFilterOption[];
  status: EventFilterOption[];
  bearbeitung: EventFilterOption[];
  jahre: string[];
}

async function readEventListMeta(page: Page): Promise<EventListMeta> {
  return page.evaluate(() => {
    const clean = (value: string | null | undefined): string =>
      (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    const options = (selector: string): Array<{ id: string; name: string }> => {
      const select = document.querySelector(selector) as HTMLSelectElement | null;
      return select
        ? Array.from(select.options)
            .map((option) => ({ id: option.value, name: clean(option.textContent) }))
            .filter((option) => option.id !== "")
        : [];
    };
    return {
      fachbereiche: options("#frmMselectItem"),
      vorlagen: options("#extsVAvorlage"),
      status: options("#frmListeListSelectRight"),
      bearbeitung: options("#frmListeListSelectRight2"),
      jahre: options("#extsFilterJahr").map((option) => option.id),
    };
  });
}

function resolveOption(
  options: EventFilterOption[],
  input: string | number,
  displayName: string,
): { item?: EventFilterOption; error?: string; details?: Record<string, unknown> } {
  const raw = String(input).trim();
  const byId = options.find((option) => option.id === raw);
  if (byId) {
    return { item: byId };
  }
  const wanted = clean(raw).toLowerCase();
  const matches = options.filter((option) => option.name.toLowerCase() === wanted);
  if (matches.length === 1) {
    return { item: matches[0] };
  }
  if (matches.length > 1) {
    return {
      error: `${displayName} "${raw}" ist nicht eindeutig. Bitte die ID verwenden.`,
      details: { kandidaten: matches.map((option) => ({ id: option.id, name: option.name })) },
    };
  }
  return {
    error: `${displayName} "${raw}" wurde nicht gefunden.`,
    details: { verfuegbareOptionen: options.map((option) => ({ id: option.id, name: option.name })) },
  };
}

export async function readEventList(browser: SybosBrowser, options: EventListOptions = {}): Promise<EventListResult> {
  const yearRequested = options.year ?? viennaYear();
  const maxResults = Math.max(1, Math.min(1000, Math.floor(options.maxResults ?? DEFAULT_MAX_RESULTS)));

  let vonFilter: string | null = null;
  let bisFilter: string | null = null;
  if (options.von !== undefined && options.von.trim() !== "") {
    const parsed = parseDateOnly(options.von);
    if (!parsed) {
      return { ok: false, error: "validation_failed", message: "von ist ungültig (erwartet TT.MM.JJJJ oder YYYY-MM-DD)." };
    }
    vonFilter = parsed.formatted;
  }
  if (options.bis !== undefined && options.bis.trim() !== "") {
    const parsed = parseDateOnly(options.bis);
    if (!parsed) {
      return { ok: false, error: "validation_failed", message: "bis ist ungültig (erwartet TT.MM.JJJJ oder YYYY-MM-DD)." };
    }
    bisFilter = parsed.formatted;
  }
  if (vonFilter && bisFilter) {
    const a = parseDateOnly(vonFilter);
    const b = parseDateOnly(bisFilter);
    if (a && b && a.stamp > b.stamp) {
      return { ok: false, error: "validation_failed", message: "von darf nicht nach bis liegen." };
    }
  }
  const search = options.suche?.trim() ? options.suche.trim() : null;

  const page = await browser.ensureAppPage();
  await page.goto(EVENT_LIST_URL, { waitUntil: "domcontentloaded" });
  const initialState = await waitForPageKind(page, "list");
  if (initialState === "login" || initialState === "mfa") {
    return loginFailure(initialState === "login" ? "login_required" : "mfa_required");
  }
  if (initialState !== "list") {
    return {
      ok: false,
      error: "unexpected_page",
      message: "Die Veranstaltungsliste konnte nicht geladen werden.",
    };
  }
  await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => undefined);
  await page.waitForTimeout(250);

  const meta = await readEventListMeta(page);
  if (!meta.jahre.includes(String(yearRequested))) {
    return {
      ok: false,
      error: "validation_failed",
      message: `Das Jahr ${yearRequested} ist im syBOS-Filter nicht verfügbar.`,
      details: { verfuegbareJahre: meta.jahre.filter((value) => /^\d{4}$/.test(value)) },
    };
  }

  let fachbereich: EventFilterOption | null = null;
  let fachFilterValue = meta.fachbereiche.map((option) => option.id).join(",");
  if (options.fachbereich !== undefined) {
    const resolved = resolveOption(meta.fachbereiche, options.fachbereich, "Fachbereich");
    if (!resolved.item) {
      return { ok: false, error: "validation_failed", message: resolved.error ?? "Fachbereich nicht gefunden.", details: resolved.details };
    }
    fachbereich = resolved.item;
    fachFilterValue = resolved.item.id;
  }

  let vorlage: EventFilterOption | null = null;
  let vorlageFilterValue = "";
  if (options.vorlage !== undefined) {
    const resolved = resolveOption(meta.vorlagen, options.vorlage, "Vorlage");
    if (!resolved.item) {
      return { ok: false, error: "validation_failed", message: resolved.error ?? "Vorlage nicht gefunden.", details: resolved.details };
    }
    vorlage = resolved.item;
    vorlageFilterValue = resolved.item.id;
  }

  let statusValue = "a";
  let statusLabel: string | null = null;
  if (options.status !== undefined && options.status.trim() !== "") {
    const wanted = clean(options.status).toLowerCase();
    const match = meta.status.find((option) => option.id !== "a" && option.name.toLowerCase() === wanted);
    if (!match) {
      return {
        ok: false,
        error: "validation_failed",
        message: `Unbekannter Veranstaltungs-Status "${options.status}".`,
        details: { verfuegbareStatus: meta.status.filter((option) => option.id !== "a").map((option) => option.name) },
      };
    }
    statusValue = match.id;
    statusLabel = match.name;
  }

  let bearbeitungValue = "0";
  let bearbeitungLabel: string | null = null;
  if (options.bearbeitungsstatus !== undefined && options.bearbeitungsstatus.trim() !== "") {
    const wanted = clean(options.bearbeitungsstatus).toLowerCase();
    const match = meta.bearbeitung.find((option) => option.id !== "0" && option.name.toLowerCase() === wanted);
    if (!match) {
      return {
        ok: false,
        error: "validation_failed",
        message: `Unbekannter Bearbeitungs-Status "${options.bearbeitungsstatus}".`,
        details: { verfuegbareBearbeitungsstatus: meta.bearbeitung.filter((option) => option.id !== "0").map((option) => option.name) },
      };
    }
    bearbeitungValue = match.id;
    bearbeitungLabel = match.name;
  }

  const filterPayload = {
    year: String(yearRequested),
    fach: fachFilterValue,
    vorlage: vorlageFilterValue,
    status: statusValue,
    bearbeitung: bearbeitungValue,
    von: vonFilter ?? "",
    bis: bisFilter ?? "",
  };

  const navPromise = page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 12_000 }).catch(() => null);
  await page.evaluate((payload) => {
    const setValue = (selector: string, value: string): void => {
      const element = document.querySelector(selector) as HTMLInputElement | HTMLSelectElement | null;
      if (element) {
        element.value = value;
      }
    };
    setValue("#frmListeListAnf", "");
    setValue("#extsFilterJahr", payload.year);
    setValue("#extsVAvon", payload.von);
    setValue("#extsVAbis", payload.bis);
    setValue('input[name="frmMselectItem"]', payload.fach);
    setValue('input[name="frmListeListSelectRight"]', payload.status);
    setValue('input[name="frmListeListSelectRight2"]', payload.bearbeitung);
    setValue('input[name="extsVAvorlage"]', payload.vorlage);
    const none = document.getElementById("extsVAjahresplanung") as HTMLInputElement | null;
    if (none) {
      none.checked = true;
    }
    (document.getElementById("frmMain") as HTMLFormElement).submit();
  }, filterPayload);
  await navPromise;
  await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => undefined);
  await page.waitForTimeout(350);

  const afterSubmit = await waitForPageKind(page, "list");
  if (afterSubmit === "login" || afterSubmit === "mfa") {
    return loginFailure(afterSubmit === "login" ? "login_required" : "mfa_required");
  }

  const rows: EventListRow[] = [];
  const visited = new Set<string>();
  let serverTotal: number | null = null;
  let currentPage = 1;
  let complete = false;

  while (currentPage <= MAX_EVENT_LIST_PAGES) {
    const raw = await extractEventListPage(page);
    if (raw.summaryTotal !== null) {
      serverTotal = raw.summaryTotal;
    }
    if (visited.has(raw.currentUrl)) {
      complete = true;
      break;
    }
    visited.add(raw.currentUrl);
    for (const row of raw.rows) {
      rows.push({ eventId: row.eventId, ...row.values });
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
    currentPage += 1;
  }

  const searchLower = search?.toLowerCase() ?? null;
  const filtered = searchLower
    ? rows.filter((row) => {
        const haystack = [
          row.bezeichnung,
          row.vorlage,
          row.fachbereich,
          row.ort,
          row.typ,
          row.dienststelle,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        return haystack.includes(searchLower);
      })
    : rows;

  const returnedRows = filtered.slice(0, maxResults);
  const result: EventListSuccess = {
    ok: true,
    readAt: new Date().toISOString(),
    sourceUrl: EVENT_LIST_URL,
    filters: {
      year: yearRequested,
      fachbereich: fachbereich ? { id: fachbereich.id, name: fachbereich.name } : null,
      vorlage: vorlage ? { id: vorlage.id, name: vorlage.name } : null,
      status: statusLabel,
      bearbeitungsstatus: bearbeitungLabel,
      von: vonFilter,
      bis: bisFilter,
      suche: search,
    },
    serverTotal,
    total: filtered.length,
    returned: returnedRows.length,
    truncated: filtered.length > returnedRows.length,
    rows: returnedRows,
  };

  if (!complete) {
    // Expose a hint only through filters-independent data? Keep the result shape stable; the
    // page limit (30 pages) is far above this fire brigade's event count.
  }
  return result;
}

/* -------------------------------------------------------------------------- */
/* Event get: main form                                                        */
/* -------------------------------------------------------------------------- */

interface RawEventMain {
  action: string;
  VAvon: string;
  VAvont: string;
  VAbis: string;
  VAbist: string;
  VAdauer: string;
  VAbezeichnung2: string;
  ABTEILUNG_ABnr: string;
  ABTEILUNG_ABnrLabel: string;
  STANDORT_STnr_titel: string;
  STANDORT_STnr: string;
  VAort: string;
  VAinhalt: string;
  VAvoraussetzung: string;
  VAbemerk: string;
  VApunkte: string;
  VAtype: string;
  VAtypeLabel: string;
  VAzusatzteiln: string;
  VAzusatzteilnw: string;
  VAzusatzteilnm: string;
  VAanmeldung: string;
  VAanmeldungLabel: string;
  VAstatus: string;
  VAstatusLabel: string;
  VAbest: string;
  VAbestLabel: string;
  VAreferatStr: string;
  VAvorlagenrStr: string;
  VAreferat: string;
  VAvorlagenr: string;
  VAbezeichnung1: string;
  VArefNrStr: string;
  VArefNr: string;
  refFreigabe: string;
  jahresplanung: string;
  VAaeda: string;
  VAaeuser: string;
  VAerda: string;
  VAeruser: string;
}

function extractEventMain(page: Page): Promise<RawEventMain> {
  return page.evaluate(() => {
    const clean = (value: string | null | undefined): string =>
      (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    const value = (id: string): string => (document.getElementById(id) as HTMLInputElement | null)?.value ?? "";
    const area = (id: string): string => (document.getElementById(id) as HTMLTextAreaElement | null)?.value ?? "";
    const hidden = (name: string): string =>
      (document.querySelector(`#frmMain input[type="hidden"][name="${name}"]`) as HTMLInputElement | null)?.value ?? "";
    const selectInfo = (id: string): { value: string; label: string } => {
      const select = document.getElementById(id) as HTMLSelectElement | null;
      return {
        value: select?.value ?? "",
        label: clean(select?.selectedOptions[0]?.textContent ?? ""),
      };
    };
    const radio = (name: string): string =>
      (document.querySelector(`input[name="${name}"]:checked`) as HTMLInputElement | null)?.value ?? "";
    const abteilung = selectInfo("ABTEILUNG_ABnr");
    const type = selectInfo("VAtype");
    const anmeldung = selectInfo("VAanmeldung");
    const status = selectInfo("VAstatus");
    const best = selectInfo("VAbest");
    return {
      action: document.querySelector("#frmMain")?.getAttribute("action") ?? "",
      VAvon: value("VAvon"),
      VAvont: value("VAvont"),
      VAbis: value("VAbis"),
      VAbist: value("VAbist"),
      VAdauer: value("VAdauer"),
      VAbezeichnung2: value("VAbezeichnung2"),
      ABTEILUNG_ABnr: abteilung.value,
      ABTEILUNG_ABnrLabel: abteilung.label,
      STANDORT_STnr_titel: value("STANDORT_STnr_titel"),
      STANDORT_STnr: hidden("STANDORT_STnr"),
      VAort: value("VAort"),
      VAinhalt: area("VAinhalt"),
      VAvoraussetzung: area("VAvoraussetzung"),
      VAbemerk: area("VAbemerk"),
      VApunkte: value("VApunkte"),
      VAtype: type.value,
      VAtypeLabel: type.label,
      VAzusatzteiln: value("VAzusatzteiln"),
      VAzusatzteilnw: value("VAzusatzteilnw"),
      VAzusatzteilnm: value("VAzusatzteilnm"),
      VAanmeldung: anmeldung.value,
      VAanmeldungLabel: anmeldung.label,
      VAstatus: status.value,
      VAstatusLabel: status.label,
      VAbest: best.value,
      VAbestLabel: best.label,
      VAreferatStr: value("VAreferatStr"),
      VAvorlagenrStr: value("VAvorlagenrStr"),
      VAreferat: hidden("VAreferat"),
      VAvorlagenr: hidden("VAvorlagenr"),
      VAbezeichnung1: hidden("VAbezeichnung1"),
      VArefNrStr: value("VArefNrStr"),
      VArefNr: hidden("VArefNr"),
      refFreigabe: radio("VArefFreigabe"),
      jahresplanung: radio("VAjahresplanung"),
      VAaeda: value("VAaeda"),
      VAaeuser: value("VAaeuser"),
      VAerda: value("VAerda"),
      VAeruser: value("VAeruser"),
    };
  });
}

function buildEventStammdaten(raw: RawEventMain, actualEventId: string): EventStammdaten {
  const refNr = textOrNull(raw.VArefNr);
  const refNrStr = textOrNull(raw.VArefNrStr);
  return {
    eventId: actualEventId,
    fachbereich: textOrNull(raw.VAreferatStr),
    fachbereichId: textOrNull(raw.VAreferat),
    vorlage: textOrNull(raw.VAvorlagenrStr) ?? textOrNull(raw.VAbezeichnung1),
    vorlageId: textOrNull(raw.VAvorlagenr),
    bezeichnung: textOrNull(raw.VAbezeichnung2),
    dienststelle: textOrNull(raw.ABTEILUNG_ABnrLabel),
    dienststelleId: textOrNull(raw.ABTEILUNG_ABnr),
    beginn: raw.VAvon || raw.VAvont ? `${raw.VAvon} ${raw.VAvont}`.trim() : null,
    ende: raw.VAbis || raw.VAbist ? `${raw.VAbis} ${raw.VAbist}`.trim() : null,
    dauerStunden: textOrNull(raw.VAdauer),
    ort: textOrNull(raw.VAort),
    inhalt: raw.VAinhalt.trim() === "" ? null : raw.VAinhalt.trim(),
    voraussetzungen: raw.VAvoraussetzung.trim() === "" ? null : raw.VAvoraussetzung.trim(),
    bemerkung: raw.VAbemerk.trim() === "" ? null : raw.VAbemerk.trim(),
    punkte: textOrNull(raw.VApunkte),
    typ: labelOrNull(raw.VAtypeLabel),
    zusatzteilnehmer: {
      gesamt: textOrNull(raw.VAzusatzteiln),
      weiblich: textOrNull(raw.VAzusatzteilnw),
      maennlich: textOrNull(raw.VAzusatzteilnm),
    },
    oeffentlicheHauptveranstaltung: raw.refFreigabe === "y" ? true : raw.refFreigabe === "n" ? false : null,
    referenz:
      (refNr && refNr !== "0") || refNrStr
        ? { eventId: refNr && refNr !== "0" ? refNr : null, bezeichnung: refNrStr }
        : null,
    jahresplanung: raw.jahresplanung === "y" ? true : raw.jahresplanung === "n" ? false : null,
    anmeldung: labelOrNull(raw.VAanmeldungLabel),
    status: labelOrNull(raw.VAstatusLabel),
    bearbeitungsStatus: labelOrNull(raw.VAbestLabel),
    objekt: textOrNull(raw.STANDORT_STnr_titel),
    objektId: textOrNull(raw.STANDORT_STnr),
    geaendertAm: textOrNull(raw.VAaeda),
    geaendertVon: textOrNull(raw.VAaeuser),
    erstelltAm: textOrNull(raw.VAerda),
    erstelltVon: textOrNull(raw.VAeruser),
  };
}

/* -------------------------------------------------------------------------- */
/* Event get: tab frames                                                       */
/* -------------------------------------------------------------------------- */

type EventGridSectionKey = Exclude<EventGetSection, "stammdaten">;

const EVENT_GRID_TABS: ReadonlyArray<{ key: EventGridSectionKey; tabLabel: string }> = [
  { key: "teilnehmer", tabLabel: "Teilnehmer" },
  { key: "material", tabLabel: "Material" },
  { key: "dokumente", tabLabel: "Dokumente" },
  { key: "raeume", tabLabel: "Räume" },
];

const EVENT_TAB_IGNORED_KEYS = ["menu", "menu_delete", "deleted"];

const EVENT_TAB_RAW_MAPS: Record<EventGridSectionKey, Record<string, string>> = {
  teilnehmer: {
    ADsube: "name",
    Funktion: "funktion",
    ABNAMEN: "dienststelle",
    WAname: "fahrzeug",
    Status: "status",
    von: "von",
    bis: "bis",
    VAADdauer: "dauerStunden",
    VAADpunkte: "punkte",
    VAADuwzeit: "atemschutzzeit",
    VAADluftverbr: "luftverbrauch",
    VAADwassert: "wassertiefe",
    DGR: "dienstgrad",
    VAADbemerk: "bemerkung",
  },
  material: {
    WATname: "typ",
    WAname: "bezeichnung",
    WAGname1: "klasse1",
    WAGname2: "klasse2",
    WAGname3: "klasse3",
    WAinvnr: "inventarNr",
    ABname: "dienststelle",
    VAWAanzahl: "anzahl",
    verweinh: "einheit",
    has_adwaset: "mannschaftZuordnung",
  },
  dokumente: {},
  raeume: {},
};

const EVENT_TAB_LABEL_MAPS: Record<EventGridSectionKey, Record<string, string>> = {
  teilnehmer: {
    Teilnehmer: "name",
    Funktion: "funktion",
    Dienststelle: "dienststelle",
    Fahrzeug: "fahrzeug",
    Status: "status",
    von: "von",
    bis: "bis",
    "Dauer [h]": "dauerStunden",
    Punkte: "punkte",
    Atemschutzzeit: "atemschutzzeit",
    "Luftverbrauch AS [l/min]; TD [bar]": "luftverbrauch",
    "Wassertiefe [m]": "wassertiefe",
    Dienstgrad: "dienstgrad",
    Bemerkung: "bemerkung",
  },
  material: {
    Typ: "typ",
    Bezeichnung: "bezeichnung",
    "Klasse 1": "klasse1",
    "Klasse 2": "klasse2",
    "Klasse 3": "klasse3",
    "Inventar-Nr. / Kennzennzeichen": "inventarNr",
    Dienststelle: "dienststelle",
    Anzahl: "anzahl",
    Einheit: "einheit",
    "Mannschaft Zuordnung": "mannschaftZuordnung",
  },
  dokumente: {
    Bezeichnung: "bezeichnung",
    Dateiname: "dateiname",
    Datum: "datum",
    "Größe in kB": "groesseKb",
    Dateityp: "dateityp",
  },
  raeume: {
    Raum: "raum",
    Dienststelle: "dienststelle",
    Standort: "standort",
    Bemerkung: "bemerkung",
    Fläche: "flaeche",
  },
};

interface RawTabGridPage {
  noGrid: boolean;
  columns: Array<{ key: string; label: string; visible: boolean }>;
  rows: Array<Record<string, string>>;
  range: { from: number; to: number; total: number } | null;
  nextHref: string | null;
  currentUrl: string;
}

function extractEventTabGrid(frame: Frame, sectionKey: EventGridSectionKey): Promise<RawTabGridPage> {
  return frame.evaluate(
    ({ rawKeyMap, labelMap, ignoredKeys, idField }) => {
      const clean = (value: string | null | undefined): string =>
        (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
      const slug = (label: string): string => {
        const replaced = label
          .toLowerCase()
          .replace(/ä/g, "ae")
          .replace(/ö/g, "oe")
          .replace(/ü/g, "ue")
          .replace(/ß/g, "ss")
          .replace(/[^a-z0-9]+/g, " ")
          .trim();
        if (!replaced) {
          return "";
        }
        const parts = replaced.split(/\s+/);
        return parts[0] + parts.slice(1).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("");
      };

      const grid =
        Array.from(document.querySelectorAll(".x-grid3")).find((el) => el.querySelector(".x-grid3-hd-row")) ?? null;
      const bodyText = clean(document.body?.innerText ?? "");
      const summary = /\((\d+)\s*-\s*(\d+)\s+von\s+(\d+)\)/.exec(bodyText);
      const range = summary
        ? { from: Number(summary[1]), to: Number(summary[2]), total: Number(summary[3]) }
        : null;
      const anchors = Array.from(document.querySelectorAll("a[href]")).map((a) => ({
        text: clean((a as HTMLElement).innerText || a.getAttribute("title") || "").toLowerCase(),
        href: a.getAttribute("href") ?? "",
      }));
      const next = anchors.find(
        (link) => (link.text === "weiter" || link.text === "next") && /[?&]from=\d+/.test(link.href),
      );
      const nextHref = next && !/^(#|javascript:)/i.test(next.href) ? next.href : null;

      if (!grid) {
        return { noGrid: true, columns: [], rows: [], range, nextHref, currentUrl: window.location.href };
      }

      const columns: Array<{ key: string; label: string; visible: boolean; rawKey: string }> = [];
      for (const td of Array.from(grid.querySelectorAll(".x-grid3-hd-row td"))) {
        const rawKey = Array.from(td.classList).find((cls) => cls.startsWith("x-grid3-td-"))?.slice("x-grid3-td-".length);
        if (!rawKey || ignoredKeys.includes(rawKey)) {
          continue;
        }
        const label = clean(td.querySelector(".x-grid3-hd-inner")?.textContent ?? td.textContent);
        if (label === "" || label === "Aktion") {
          continue;
        }
        let key = rawKeyMap[rawKey] || labelMap[label] || `col_${slug(label)}`;
        if (key === "col_") {
          continue;
        }
        let uniqueKey = key;
        let suffix = 2;
        while (columns.some((col) => col.key === uniqueKey)) {
          uniqueKey = `${key}_${suffix}`;
          suffix += 1;
        }
        key = uniqueKey;
        columns.push({
          key,
          label,
          visible: getComputedStyle(td).display !== "none",
          rawKey,
        });
      }

      const parsePersonId = (name: string): string | null => {
        if (!name.startsWith("deleted[")) {
          return null;
        }
        let rest = name.slice("deleted[".length);
        const close = rest.indexOf("]");
        if (close >= 0) {
          rest = rest.slice(0, close);
        }
        const tilde = rest.indexOf("~");
        if (tilde >= 0) {
          rest = rest.slice(0, tilde);
        }
        return rest !== "" && Array.from(rest).every((ch) => ch >= "0" && ch <= "9") ? rest : null;
      };

      const rows = Array.from(grid.querySelectorAll(".x-grid3-row")).map((rowEl) => {
        const cellByKey = new Map<string, Element>();
        for (const td of Array.from(rowEl.querySelectorAll("table.x-grid3-row-table > tbody > tr > td"))) {
          const rawKey = Array.from(td.classList).find((cls) => cls.startsWith("x-grid3-td-"))?.slice("x-grid3-td-".length);
          if (rawKey) {
            cellByKey.set(rawKey, td);
          }
        }
        const row: Record<string, string> = {};
        if (idField !== "") {
          for (const input of Array.from(rowEl.querySelectorAll('input[name^="deleted["]'))) {
            const id = parsePersonId(input.getAttribute("name") ?? "");
            if (id) {
              row[idField] = id;
              break;
            }
          }
        }
        for (const col of columns) {
          const td = cellByKey.get(col.rawKey);
          if (!td) {
            continue;
          }
          const inner = td.querySelector(".x-grid3-cell-inner") ?? td;
          let value = clean((inner as HTMLElement).innerText ?? "");
          if (!value) {
            const images = Array.from(td.querySelectorAll("img"))
              .map((img) => clean(img.getAttribute("alt") || img.getAttribute("title") || ""))
              .filter((text) => text !== "" && !/blank|funktion wählen|löschen/i.test(text));
            if (images.length > 0) {
              value = images.join(", ");
            }
          }
          if (value !== "") {
            row[col.key] = value;
          }
        }
        return row;
      });

      return {
        noGrid: false,
        columns: columns.map((col) => ({ key: col.key, label: col.label, visible: col.visible })),
        rows,
        range,
        nextHref,
        currentUrl: window.location.href,
      };
    },
    {
      rawKeyMap: EVENT_TAB_RAW_MAPS[sectionKey],
      labelMap: EVENT_TAB_LABEL_MAPS[sectionKey],
      ignoredKeys: EVENT_TAB_IGNORED_KEYS,
      idField: sectionKey === "teilnehmer" ? "syBosId" : sectionKey === "material" ? "materialId" : "",
    },
  );
}

async function openEventTabFrame(page: Page, tabLabel: string): Promise<{ frame?: Frame; error?: string }> {
  const links = page.locator("#tabBar a.otherTab");
  const count = await links.count();
  let target = null as ReturnType<typeof links.nth> | null;
  let paneId = "";
  for (let i = 0; i < count; i += 1) {
    const link = links.nth(i);
    const text = clean(await link.innerText().catch(() => ""));
    if (text === tabLabel) {
      target = link;
      paneId = ((await link.getAttribute("href")) ?? "").replace(/^#/, "");
      break;
    }
  }
  if (!target || !/^tab-\d+$/.test(paneId)) {
    return { error: `Tab "${tabLabel}" wurde nicht gefunden.` };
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
    return { error: `Der Tab "${tabLabel}" enthält keinen ladbaren Frame.` };
  }
  await frame.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => undefined);
  return { frame };
}

async function waitForTabGridReady(frame: Frame): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const ready = await frame.evaluate(() => {
        const rows = document.querySelectorAll(".x-grid3-row").length;
        const text = document.body?.innerText ?? "";
        return document.readyState === "complete" && (rows > 0 || /Keine Daten vorhanden/i.test(text));
      });
      if (ready) {
        return;
      }
    } catch {
      // frame navigates
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

async function followTabLink(frame: Frame, href: string, text: "weiter" | "anfang"): Promise<boolean> {
  const before = frame.url();
  const absolute = new URL(href, before).toString();
  if (absolute === before) {
    return false;
  }
  const clicked = await frame
    .evaluate(
      ({ targetHref, linkText }) => {
        const clean = (value: string | null | undefined): string =>
          (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
        const anchor = Array.from(document.querySelectorAll("a[href]")).find(
          (a) => a.getAttribute("href") === targetHref && clean((a as HTMLElement).innerText) === linkText,
        );
        if (!anchor) {
          return false;
        }
        (anchor as HTMLElement).click();
        return true;
      },
      { targetHref: href, linkText: text },
    )
    .catch(() => false);
  if (!clicked) {
    return false;
  }
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    try {
      if (frame.url() !== before) {
        await frame.waitForLoadState("domcontentloaded", { timeout: 5_000 }).catch(() => undefined);
        return true;
      }
    } catch {
      // navigation in progress
    }
  }
  return false;
}

async function readEventTabSection(
  frame: Frame,
  sectionKey: EventGridSectionKey,
  warnings: string[],
): Promise<EventGridSectionResult | null> {
  const rows: Array<Record<string, string>> = [];
  let columns: ColumnInfo[] | null = null;
  let total: number | null = null;
  let pagesRead = 0;
  let reachedEnd = false;
  const visited = new Set<string>();

  try {
    await waitForTabGridReady(frame);
    const firstHref = await frame
      .evaluate(() => {
        const clean = (value: string | null | undefined): string =>
          (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
        const anchor = Array.from(document.querySelectorAll("a[href]")).find(
          (a) => clean((a as HTMLElement).innerText) === "anfang" && /[?&]from=0(?:&|$)/.test(a.getAttribute("href") ?? ""),
        );
        return anchor?.getAttribute("href") ?? null;
      })
      .catch(() => null);
    if (firstHref) {
      const reset = await followTabLink(frame, firstHref, "anfang");
      if (reset) {
        await waitForTabGridReady(frame);
      } else {
        warnings.push(`${sectionKey}: Die Liste konnte nicht auf Seite 1 zurückgesetzt werden.`);
      }
    }

    while (true) {
      const data = await extractEventTabGrid(frame, sectionKey);
      if (data.noGrid) {
        warnings.push(`${sectionKey}: Keine Tabelle im Tab-Frame gefunden.`);
        return null;
      }
      if (visited.has(data.currentUrl)) {
        reachedEnd = true;
        break;
      }
      visited.add(data.currentUrl);
      if (!columns) {
        columns = data.columns.map((col) => ({ key: col.key, label: col.label, visible: col.visible }));
      }
      if (data.range) {
        total = data.range.total;
      }
      rows.push(...data.rows);
      pagesRead += 1;

      if (!data.nextHref) {
        reachedEnd = true;
        break;
      }
      if (pagesRead >= MAX_EVENT_TAB_PAGES) {
        warnings.push(`${sectionKey}: Auf ${MAX_EVENT_TAB_PAGES} Seiten begrenzt; weitere Seiten sind vorhanden.`);
        reachedEnd = false;
        break;
      }
      const moved = await followTabLink(frame, data.nextHref, "weiter");
      if (!moved) {
        warnings.push(`${sectionKey}: Weitere Seite konnte nicht geladen werden.`);
        reachedEnd = false;
        break;
      }
      await waitForTabGridReady(frame);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    warnings.push(`${sectionKey}: Fehler beim Lesen der Tabelle (${message}).`);
    if (pagesRead === 0) {
      return null;
    }
    reachedEnd = false;
  }

  if (total === null) {
    total = reachedEnd ? rows.length : null;
  }
  if (sectionKey === "teilnehmer" && columns) {
    columns = [{ key: "syBosId", label: "syBOS-ID", visible: false }, ...columns];
  }
  if (sectionKey === "material" && columns) {
    columns = [{ key: "materialId", label: "Material-ID", visible: false }, ...columns];
  }

  return {
    total,
    complete: reachedEnd,
    hasMore: !reachedEnd,
    pagesRead,
    columns: columns ?? [],
    rows,
  };
}

export async function readEvent(browser: SybosBrowser, options: EventGetOptions): Promise<EventGetResult> {
  const requestedId = options.eventId.trim();
  const wanted = new Set<EventGetSection>(
    options.sections && options.sections.length > 0 ? options.sections : EVENT_GET_SECTIONS,
  );
  const orderedSections = EVENT_GET_SECTIONS.filter((section) => wanted.has(section));
  const warnings: string[] = [];

  const page = await browser.ensureAppPage();
  await page.goto(eventUrl(requestedId), { waitUntil: "domcontentloaded" });
  const state = await waitForPageKind(page, "event");
  if (state === "login" || state === "mfa") {
    return loginFailure(state === "login" ? "login_required" : "mfa_required");
  }
  if (state !== "event") {
    return {
      ok: false,
      error: "not_found_or_no_permission",
      eventId: requestedId,
      message: `Die Veranstaltung ${requestedId} wurde nicht gefunden oder ist nicht zugänglich.`,
    };
  }
  await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => undefined);
  await page.waitForTimeout(300);

  const rawMain = await extractEventMain(page);
  const idMatch = /[?&]id=(\d+)/.exec(rawMain.action);
  const actualId = idMatch && idMatch[1] !== "0" ? idMatch[1] : null;
  if (!actualId) {
    return {
      ok: false,
      error: "not_found_or_no_permission",
      eventId: requestedId,
      message: `Die Veranstaltung ${requestedId} wurde nicht gefunden oder ist nicht zugänglich.`,
    };
  }

  const stammdaten = buildEventStammdaten(rawMain, actualId);
  if (!stammdaten.bezeichnung && !stammdaten.fachbereich && !stammdaten.vorlage) {
    return {
      ok: false,
      error: "not_found_or_no_permission",
      eventId: requestedId,
      message: `Die Veranstaltung ${requestedId} wurde nicht gefunden oder ist nicht zugänglich.`,
    };
  }

  const data: EventGetSuccess["data"] = {};
  const includedSections: EventGetSection[] = [];
  if (wanted.has("stammdaten")) {
    data.stammdaten = stammdaten;
    includedSections.push("stammdaten");
  }

  for (const section of EVENT_GRID_TABS) {
    if (!orderedSections.includes(section.key)) {
      continue;
    }
    const opened = await openEventTabFrame(page, section.tabLabel);
    if (!opened.frame) {
      warnings.push(`${section.key}: ${opened.error ?? "Tab-Frame nicht verfügbar."}`);
      continue;
    }
    const result = await readEventTabSection(opened.frame, section.key, warnings);
    if (result) {
      data[section.key] = result;
      includedSections.push(section.key);
    }
  }

  const result: EventGetSuccess = {
    ok: true,
    eventId: actualId,
    bezeichnung: stammdaten.bezeichnung,
    readAt: new Date().toISOString(),
    sourceUrl: eventUrl(actualId),
    includedSections,
    data,
  };
  if (warnings.length > 0) {
    result.warnings = warnings;
  }
  return result;
}
