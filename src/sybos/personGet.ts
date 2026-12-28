import type { Frame, Page } from "playwright-core";
import type { SybosBrowser } from "../browser.js";
import { BASE_URL } from "../config.js";
import type { ColumnInfo } from "./personList.js";

export const PERSON_SECTIONS = [
  "stammdaten",
  "persoenlicheDaten",
  "weitereDaten",
  "allgemeineGruppen",
  "eigeneGruppen",
  "personalstand",
  "beziehungenFirmen",
  "dokumente",
  "zugriff",
  "leistungen",
  "ausstattung",
  "laufzettel",
  "angehoerige",
  "alarmierungsziele",
] as const;

export type PersonSection = (typeof PERSON_SECTIONS)[number];

type GridSectionKey =
  | "weitereDaten"
  | "allgemeineGruppen"
  | "eigeneGruppen"
  | "personalstand"
  | "beziehungenFirmen"
  | "dokumente"
  | "zugriff"
  | "leistungen"
  | "ausstattung"
  | "laufzettel"
  | "angehoerige"
  | "alarmierungsziele";

export const GRID_SECTIONS: ReadonlyArray<{ key: GridSectionKey; tabLabel: string }> = [
  { key: "weitereDaten", tabLabel: "Weitere Daten" },
  { key: "allgemeineGruppen", tabLabel: "Allgemeine Gruppen" },
  { key: "eigeneGruppen", tabLabel: "Eigene Gruppen" },
  { key: "personalstand", tabLabel: "Personalstand" },
  { key: "beziehungenFirmen", tabLabel: "Beziehung/Firma" },
  { key: "dokumente", tabLabel: "Dokumente" },
  { key: "zugriff", tabLabel: "Zugriff" },
  { key: "leistungen", tabLabel: "Leistungen" },
  { key: "ausstattung", tabLabel: "Ausstattung" },
  { key: "laufzettel", tabLabel: "Laufzettel" },
  { key: "angehoerige", tabLabel: "Angehörige" },
  { key: "alarmierungsziele", tabLabel: "Alarmierungsziele" },
];

export const MAX_SUBGRID_PAGES = 20;

export interface PersonGetOptions {
  syBosId: string;
  sections?: PersonSection[];
}

export interface GridSectionResult {
  total: number | null;
  complete: boolean;
  hasMore: boolean;
  pagesRead: number;
  columns: ColumnInfo[];
  rows: Array<Record<string, string>>;
}

export interface PersonGetSuccess {
  ok: true;
  syBosId: string;
  name: string | null;
  readAt: string;
  sourceUrl: string;
  includedSections: PersonSection[];
  data: Partial<Record<PersonSection, Record<string, unknown> | GridSectionResult>>;
  warnings?: string[];
}

export interface PersonGetFailure {
  ok: false;
  error: "login_required" | "not_found_or_no_permission" | "unexpected_page";
  state?: "login_required" | "mfa_required" | "unknown";
  message: string;
  syBosId: string;
}

export type PersonGetResult = PersonGetSuccess | PersonGetFailure;

/* -------------------------------------------------------------------------- */
/* Main form fields (tabs "Stammdaten" and "Persönliche Daten")                */
/* -------------------------------------------------------------------------- */

const MAIN_CONTROL_IDS = [
  "ADanrede",
  "ADtitelv",
  "ADtitel1",
  "ADtitel2",
  "ADznf1",
  "ADvnf2",
  "ADsube",
  "ADstrasse",
  "ADhausnr",
  "ADtuernr",
  "ADstrobjekt",
  "ADlkz",
  "ADplz",
  "ADort",
  "ADzukz",
  "ADemail1",
  "ADemail1Art",
  "ADemail2",
  "ADemail2Art",
  "ADtelp",
  "ADfaxp",
  "ADtelf",
  "ADfaxf",
  "ADsipnr",
  "ADmobil1",
  "ADmobil1Art",
  "ADmobil2",
  "ADmobil2Art",
  "ADpagernr",
  "ADowrfunk",
  "ADerwerbsstand",
  "ADberuf",
  "ADsteuernr",
  "ADsvnr",
  "ADversicherung",
  "ADmitversichertbei",
  "syBOS_ID",
  "ADmgnr",
  "AUuid",
  "ADgeburtsname",
  "ADgebdatum",
  "ADsterbedatum",
  "ADgebort",
  "ADgebland",
  "ADstaatsb",
  "ADbank",
  "ADkontoinhaber",
  "ADbankiban",
  "ADbankbic",
  "ADfuehrerschein",
  "ADsprache",
  "ADfamstand",
  "ADanzkind",
  "ADqualifikation",
  "ADbemerkung",
  "ADaeda",
  "ADaeuser",
  "ADerda",
  "ADeruser",
] as const;

type RawValue = string | string[] | null;

function txt(raw: Record<string, RawValue>, id: string): string | null {
  const value = raw[id];
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/** Single-select values use "-" for "not set". */
function sel(raw: Record<string, RawValue>, id: string): string | null {
  const value = txt(raw, id);
  return value === "-" ? null : value;
}

function list(raw: Record<string, RawValue>, id: string): string[] {
  const value = raw[id];
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((item) => item.trim()).filter((item) => item !== "" && item !== "-");
}

function buildStammdaten(raw: Record<string, RawValue>): Record<string, unknown> {
  const titel = [txt(raw, "ADtitel1"), txt(raw, "ADtitel2")].filter(Boolean).join(" / ");
  return {
    anrede: sel(raw, "ADanrede"),
    titelVerliehen: sel(raw, "ADtitelv"),
    titel: titel || null,
    zuname: txt(raw, "ADznf1"),
    vorname: txt(raw, "ADvnf2"),
    suchbegriff: txt(raw, "ADsube"),
    strasse: txt(raw, "ADstrasse"),
    hausnummer: txt(raw, "ADhausnr"),
    tuernummer: txt(raw, "ADtuernr"),
    objektbezeichnung: txt(raw, "ADstrobjekt"),
    landeskennzeichen: txt(raw, "ADlkz"),
    plz: txt(raw, "ADplz"),
    ort: txt(raw, "ADort"),
    zusendeKennzeichen: sel(raw, "ADzukz"),
    email1: txt(raw, "ADemail1"),
    email1Art: sel(raw, "ADemail1Art"),
    email2: txt(raw, "ADemail2"),
    email2Art: sel(raw, "ADemail2Art"),
    telefonPrivat: txt(raw, "ADtelp"),
    faxPrivat: txt(raw, "ADfaxp"),
    telefonFirma: txt(raw, "ADtelf"),
    faxFirma: txt(raw, "ADfaxf"),
    voipNummer: txt(raw, "ADsipnr"),
    mobil1: txt(raw, "ADmobil1"),
    mobil1Art: sel(raw, "ADmobil1Art"),
    mobil2: txt(raw, "ADmobil2"),
    mobil2Art: sel(raw, "ADmobil2Art"),
    pager: txt(raw, "ADpagernr"),
    funk: txt(raw, "ADowrfunk"),
    erwerbsstand: sel(raw, "ADerwerbsstand"),
    beruf: txt(raw, "ADberuf"),
  };
}

function buildPersoenlicheDaten(raw: Record<string, RawValue>): Record<string, unknown> {
  return {
    steuernummer: txt(raw, "ADsteuernr"),
    sozialversicherungsnummer: txt(raw, "ADsvnr"),
    versicherung: txt(raw, "ADversicherung"),
    mitversichertBei: txt(raw, "ADmitversichertbei"),
    syBosId: txt(raw, "syBOS_ID"),
    mitgliedsnummer: txt(raw, "ADmgnr"),
    ausweisUid: txt(raw, "AUuid"),
    geburtsname: txt(raw, "ADgeburtsname"),
    geburtsdatum: txt(raw, "ADgebdatum"),
    sterbedatum: txt(raw, "ADsterbedatum"),
    geburtsort: txt(raw, "ADgebort"),
    geburtsland: txt(raw, "ADgebland"),
    staatsbuergerschaft: sel(raw, "ADstaatsb"),
    bankinstitut: txt(raw, "ADbank"),
    kontoinhaber: txt(raw, "ADkontoinhaber"),
    iban: txt(raw, "ADbankiban"),
    bic: txt(raw, "ADbankbic"),
    fuehrerscheine: list(raw, "ADfuehrerschein"),
    fremdsprachen: list(raw, "ADsprache"),
    familienstand: sel(raw, "ADfamstand"),
    kinder: txt(raw, "ADanzkind"),
    qualifikationen: list(raw, "ADqualifikation"),
    bemerkung: txt(raw, "ADbemerkung"),
    geaendertAm: txt(raw, "ADaeda"),
    geaendertVon: txt(raw, "ADaeuser"),
    erstelltAm: txt(raw, "ADerda"),
    erstelltVon: txt(raw, "ADeruser"),
  };
}

function clean(value: string): string {
  return value.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function personUrl(syBosId: string): string {
  return `${BASE_URL}index.php?comp=sybPersonal&s=PersonalAdd&id=${encodeURIComponent(syBosId)}&edit=1&idParent=0`;
}

function loginFailure(state: "login_required" | "mfa_required" | "unknown", syBosId: string): PersonGetFailure {
  return {
    ok: false,
    error: "login_required",
    state,
    syBosId,
    message:
      state === "mfa_required"
        ? "MFA-Code erforderlich. Bitte sybos_login aufrufen und den Code im Browser eingeben."
        : "Anmeldung erforderlich oder abgelaufen. Bitte sybos_login aufrufen und im Browser anmelden.",
  };
}

/* -------------------------------------------------------------------------- */
/* Subgrids (lazy-loaded tab iframes, ExtJS 3 grids)                           */
/* -------------------------------------------------------------------------- */

const SUBGRID_RAW_KEY_MAP: Record<string, string> = {
  status: "status",
  GTname: "typ",
  GRbezeichnung: "bezeichnung",
  GRbezkurz: "kurzbezeichnung",
  ABname: "dienststelle",
  von: "von",
  bis: "bis",
  dauerj: "dauer",
  GRADbemerk: "bemerkung",
  GRADaustrittsgrund: "beendigungsgrund",
  Punkte: "punkte",
  ATbezeichnung: "bezeichnung",
  inhalt: "inhalt",
  VE_READ: "vergabeEbeneLesend",
  VE_WRITE: "vergabeEbeneSchreibend",
  CAPTION: "bezeichnung",
  TYP: "bereich",
  STfilename: "dateiname",
  STdatum: "datum",
  STfilesize: "groesseKb",
  STfiletype: "dateityp",
  SEbezeichnung: "vergabeEbene",
  vonStr: "von",
  bisStr: "bis",
  LSADdauer: "dauerStunden",
  LSADtyp: "typ",
  LSADbezeichnung: "bezeichnung",
  LSADart: "artFunktion",
  LSADkm: "km",
  LSADort: "ort",
  LSADpunkte: "punkte",
  LSASuwzeit: "atemschutzzeit",
  LSASluftverbr: "luftverbrauch",
  AZbezeichnung: "bezeichnung",
  AZtyp: "typ",
  ADfeld: "feld",
  LZbezeichnung: "laufzettel",
  LZADabschluss: "abschluss",
  LZADstatusStart: "statusaenderungBeginn",
  LZADstatusAbschluss: "statusaenderungAbschluss",
  LZADstatus: "status",
};

const SUBGRID_LABEL_MAP: Record<string, string> = {
  Status: "status",
  Typ: "typ",
  Bezeichnung: "bezeichnung",
  Kurzbezeichnung: "kurzbezeichnung",
  Dienststelle: "dienststelle",
  von: "von",
  bis: "bis",
  Von: "von",
  Dauer: "dauer",
  "Dauer [h]": "dauerStunden",
  Bemerkung: "bemerkung",
  Beendigungsgrund: "beendigungsgrund",
  Punkte: "punkte",
  "Beziehung / Firma": "beziehungFirma",
  Funktion: "funktion",
  Angehörige: "angehoerige",
  Beziehung: "beziehung",
  Bereich: "bereich",
  Dateiname: "dateiname",
  Datum: "datum",
  "Größe in kB": "groesseKb",
  Dateityp: "dateityp",
  "Vergabe-Ebene": "vergabeEbene",
  "Vergabe-Ebene lesend": "vergabeEbeneLesend",
  "Vergabe-Ebene schreibend": "vergabeEbeneSchreibend",
  Inhalt: "inhalt",
  Laderaum: "laderaum",
  Größe: "groesse",
  "Zusatz / Bemerkung": "zusatzBemerkung",
  Anzahl: "anzahl",
  Inventarnummer: "inventarnummer",
  "Zusatz-Inventarnummer": "zusatzInventarnummer",
  Seriennummer: "seriennummer",
  "Art / Funktion": "artFunktion",
  km: "km",
  Ort: "ort",
  Atemschutzzeit: "atemschutzzeit",
  Luftverbrauch: "luftverbrauch",
  Laufzettel: "laufzettel",
  Abschluss: "abschluss",
  "Statusänderung: Beginn": "statusaenderungBeginn",
  "Statusänderung: Abschluss": "statusaenderungAbschluss",
  Feld: "feld",
};

const IGNORED_SUBGRID_KEYS = ["menu", "menu1", "menu2", "deleted", "PRUEFUNG"];

interface RawSubgridColumn {
  rawKey: string;
  label: string;
  visible: boolean;
  key: string;
}

interface RawSubgridData {
  noGrid: boolean;
  columns: RawSubgridColumn[];
  rows: Array<Record<string, string>>;
  range: { from: number; to: number; total: number } | null;
  noData: boolean;
  nextHref: string | null;
  currentUrl: string;
}

async function openTabFrame(page: Page, tabLabel: string): Promise<{ frame?: Frame; error?: string }> {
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

  // The page sets the iframe src only after its "shown" handler runs.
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

async function waitForSubgridReady(frame: Frame): Promise<void> {
  const deadline = Date.now() + 9_000;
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
      // The iframe may still be navigating.
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

async function extractSubgridFrame(frame: Frame): Promise<RawSubgridData> {
  return frame.evaluate(
    ({ rawKeyMap, labelMap, ignoredKeys }) => {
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

      const keyOf = (el: Element, prefix: string): string | null => {
        for (const cls of Array.from(el.classList)) {
          if (cls.startsWith(prefix)) {
            return cls.slice(prefix.length);
          }
        }
        return null;
      };

      const grid =
        Array.from(document.querySelectorAll(".x-grid3")).find((el) => el.querySelector(".x-grid3-hd-row")) ?? null;

      const bodyText = clean(document.body?.innerText ?? "");
      const summaryMatch = /\((\d+)\s*-\s*(\d+)\s+von\s+(\d+)\)/.exec(bodyText);
      const range = summaryMatch
        ? { from: Number(summaryMatch[1]), to: Number(summaryMatch[2]), total: Number(summaryMatch[3]) }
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
        return {
          noGrid: true,
          columns: [],
          rows: [],
          range,
          noData: /Keine Daten vorhanden/i.test(bodyText) || range?.total === 0,
          nextHref,
          currentUrl: window.location.href,
        };
      }

      const columns: RawSubgridColumn[] = [];
      const headerCells = Array.from(grid.querySelectorAll(".x-grid3-hd-row td"));
      for (const td of headerCells) {
        const rawKey = keyOf(td, "x-grid3-td-");
        if (!rawKey || ignoredKeys.includes(rawKey)) {
          continue;
        }
        const label = clean(td.querySelector(".x-grid3-hd-inner")?.textContent ?? td.textContent);
        if (label === "Aktion") {
          continue;
        }
        let key = rawKeyMap[rawKey] || (label ? labelMap[label] : "") || "";
        if (!key) {
          const fromLabel = slug(label);
          if (!fromLabel) {
            continue;
          }
          key = `col_${fromLabel}`;
        }
        // Duplicate semantic keys should not overwrite each other silently.
        let uniqueKey = key;
        let suffix = 2;
        while (columns.some((col) => col.key === uniqueKey)) {
          uniqueKey = `${key}_${suffix}`;
          suffix += 1;
        }
        columns.push({
          rawKey,
          label,
          visible: getComputedStyle(td).display !== "none",
          key: uniqueKey,
        });
      }

      const rows: Array<Record<string, string>> = [];
      for (const rowEl of Array.from(grid.querySelectorAll(".x-grid3-row"))) {
        const cellByKey = new Map<string, Element>();
        for (const td of Array.from(rowEl.querySelectorAll("table.x-grid3-row-table > tbody > tr > td"))) {
          const rawKey = keyOf(td, "x-grid3-td-");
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
          let value = clean((inner as HTMLElement).innerText ?? "");
          if (!value) {
            const imageTexts = Array.from(td.querySelectorAll("img"))
              .map((img) => clean(img.getAttribute("alt") || img.getAttribute("title") || ""))
              .filter((text) => text !== "" && !/^blank$/i.test(text));
            if (imageTexts.length > 0) {
              value = imageTexts.join(", ");
            }
          }
          // Sparse rows keep the JSON compact; columns still document all fields.
          if (value !== "") {
            row[col.key] = value;
          }
        }
        rows.push(row);
      }

      return {
        noGrid: false,
        columns,
        rows,
        range,
        noData: /Keine Daten vorhanden/i.test(bodyText) || range?.total === 0,
        nextHref,
        currentUrl: window.location.href,
      };
    },
    {
      rawKeyMap: SUBGRID_RAW_KEY_MAP,
      labelMap: SUBGRID_LABEL_MAP,
      ignoredKeys: IGNORED_SUBGRID_KEYS,
    },
  );
}

/**
 * Follows one of the iframe's own pagination links ("weiter" or "anfang"). Returns false if the
 * link could not be found/clicked or the frame did not navigate within the timeout.
 */
async function followSubgridLink(
  frame: Frame,
  href: string,
  linkText: "weiter" | "anfang",
): Promise<boolean> {
  const previousUrl = frame.url();
  const absoluteNext = new URL(href, previousUrl).toString();
  if (absoluteNext === previousUrl) {
    return false;
  }

  const clicked = await frame
    .evaluate(
      ({ targetHref, expectedText }) => {
        const clean = (value: string | null | undefined): string =>
          (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
        const anchor = Array.from(document.querySelectorAll("a[href]")).find(
          (a) => a.getAttribute("href") === targetHref && clean((a as HTMLElement).innerText) === expectedText,
        );
        if (!anchor) {
          return false;
        }
        (anchor as HTMLElement).click();
        return true;
      },
      { targetHref: href, expectedText: linkText },
    )
    .catch(() => false);

  if (!clicked) {
    // The links are plain GET URLs; navigating the frame directly is equivalent.
    await frame
      .evaluate((url) => {
        window.location.href = url;
      }, absoluteNext)
      .catch(() => undefined);
  }

  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    try {
      if (frame.isDetached()) {
        return false;
      }
      if (frame.url() !== previousUrl) {
        await frame.waitForLoadState("domcontentloaded", { timeout: 5_000 }).catch(() => undefined);
        return true;
      }
    } catch {
      // Navigation in progress.
    }
  }
  return false;
}

/**
 * syBOS remembers the last "from" offset in the PHP session. A freshly opened tab can therefore
 * show page 2 of a list (e.g. "101 - 121 von 121") even though it was never paged in this call.
 * If an "Anfang" link is present, navigate to page 1 before reading.
 */
async function resetSubgridToFirstPage(frame: Frame): Promise<boolean> {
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

  if (!firstHref) {
    return true;
  }
  return followSubgridLink(frame, firstHref, "anfang");
}

async function readGridSection(
  firstFrame: Frame,
  warnings: string[],
  sectionKey: GridSectionKey,
): Promise<GridSectionResult | null> {
  const frame = firstFrame;
  const rows: Array<Record<string, string>> = [];
  let columns: ColumnInfo[] | null = null;
  let total: number | null = null;
  let pagesRead = 0;
  let reachedEnd = false;
  const visited = new Set<string>();

  try {
    await waitForSubgridReady(frame);
    const resetOk = await resetSubgridToFirstPage(frame);
    if (!resetOk) {
      warnings.push(
        `${sectionKey}: Die Liste konnte nicht auf Seite 1 zurückgesetzt werden; das Ergebnis beginnt möglicherweise später.`,
      );
    }
    if (resetOk) {
      await waitForSubgridReady(frame);
    }

    while (true) {
      const data = await extractSubgridFrame(frame);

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
      if (pagesRead >= MAX_SUBGRID_PAGES) {
        warnings.push(`${sectionKey}: Auf ${MAX_SUBGRID_PAGES} Seiten begrenzt; weitere Seiten sind vorhanden.`);
        reachedEnd = false;
        break;
      }
      const loadedNext = await followSubgridLink(frame, data.nextHref, "weiter");
      if (!loadedNext) {
        warnings.push(
          `${sectionKey}: Weitere Seite konnte nicht geladen werden; es wurden ${pagesRead} Seite(n) gelesen.`,
        );
        reachedEnd = false;
        break;
      }
      await waitForSubgridReady(frame);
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

  return {
    total,
    complete: reachedEnd,
    hasMore: !reachedEnd,
    pagesRead,
    columns: columns ?? [],
    rows,
  };
}

/* -------------------------------------------------------------------------- */
/* Public reader                                                               */
/* -------------------------------------------------------------------------- */

type FormOutcome = "form" | "login" | "mfa" | "denied";

async function waitForPersonForm(page: Page): Promise<FormOutcome> {
  try {
    const handle = await page.waitForFunction(
      () => {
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
        if (/Keine Berechtigung|nicht berechtigt|nicht gefunden/i.test(text) && !document.querySelector("#ADznf1")) {
          return "denied";
        }
        if (document.querySelector("#ADznf1") && document.querySelector("#tabBar")) {
          return "form";
        }
        return false;
      },
      undefined,
      { timeout: 15_000, polling: 200 },
    );
    return (await handle.jsonValue()) as FormOutcome;
  } catch {
    if (await page.locator('input[type="password"]').count()) {
      return "login";
    }
    const bodyText = (await page.locator("body").innerText().catch(() => "")) || "";
    if (/Einmal-?Passwort|Einmalpasswort|Einmal-Code|Authentifizierungscode/i.test(bodyText)) {
      return "mfa";
    }
    if (!(await page.locator("#ADznf1").count())) {
      return "denied";
    }
    return "form";
  }
}

/**
 * Reads one person from the "Adresse (Personal) bearbeiten" page and its lazy-loaded tabs.
 * Must be called inside browser.runExclusive(). Only GET navigation and read-only tab/next clicks
 * are performed; no save, delete or add buttons are touched.
 */
export async function readPerson(browser: SybosBrowser, options: PersonGetOptions): Promise<PersonGetResult> {
  const requestedId = options.syBosId.trim();
  const wanted = new Set<PersonSection>(options.sections && options.sections.length > 0 ? options.sections : PERSON_SECTIONS);
  const orderedSections = PERSON_SECTIONS.filter((section) => wanted.has(section));
  const warnings: string[] = [];

  const page = await browser.ensureAppPage();
  const url = personUrl(requestedId);
  await page.goto(url, { waitUntil: "domcontentloaded" });

  const outcome = await waitForPersonForm(page);
  if (outcome === "login") {
    return loginFailure("login_required", requestedId);
  }
  if (outcome === "mfa") {
    return loginFailure("mfa_required", requestedId);
  }
  if (outcome === "denied") {
    return {
      ok: false,
      error: "not_found_or_no_permission",
      syBosId: requestedId,
      message: `Zur Person mit syBOS-ID ${requestedId} wurde keine Berechtigung gefunden oder sie existiert nicht.`,
    };
  }

  await page.waitForTimeout(250);

  const raw = (await page.evaluate((ids) => {
    const clean = (value: string | null | undefined): string => (value ?? "").trim();
    const result: Record<string, string | string[] | null> = {};
    for (const id of ids) {
      const element = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null;
      if (!element) {
        result[id] = null;
        continue;
      }
      if (element.tagName === "SELECT") {
        const select = element as HTMLSelectElement;
        const selected = Array.from(select.options)
          .filter((option) => option.selected)
          .map((option) => clean(option.textContent));
        result[id] = select.multiple ? selected : (selected[0] ?? null);
      } else {
        result[id] = clean(element.value);
      }
    }
    return result;
  }, [...MAIN_CONTROL_IDS])) as Record<string, RawValue>;

  const stammdaten = buildStammdaten(raw);
  const persoenlicheDaten = buildPersoenlicheDaten(raw);
  const fallbackName = [stammdaten.vorname, stammdaten.zuname].filter(Boolean).join(" ") || null;
  const name = (stammdaten.suchbegriff as string | null) ?? (fallbackName as string | null);
  const parsedSyBosId = persoenlicheDaten.syBosId as string | null;

  if (!name && !parsedSyBosId) {
    return {
      ok: false,
      error: "not_found_or_no_permission",
      syBosId: requestedId,
      message: `Zur Person mit syBOS-ID ${requestedId} wurden keine Stammdaten gefunden.`,
    };
  }

  const data: PersonGetSuccess["data"] = {};
  const includedSections: PersonSection[] = [];

  if (wanted.has("stammdaten")) {
    data.stammdaten = stammdaten;
    includedSections.push("stammdaten");
  }
  if (wanted.has("persoenlicheDaten")) {
    data.persoenlicheDaten = persoenlicheDaten;
    includedSections.push("persoenlicheDaten");
  }

  for (const section of GRID_SECTIONS) {
    if (!wanted.has(section.key)) {
      continue;
    }
    const opened = await openTabFrame(page, section.tabLabel);
    if (!opened.frame) {
      warnings.push(`${section.key}: ${opened.error ?? "Tab-Frame nicht verfügbar."}`);
      continue;
    }
    const sectionResult = await readGridSection(opened.frame, warnings, section.key);
    if (sectionResult) {
      data[section.key] = sectionResult;
      includedSections.push(section.key);
    }
  }

  const result: PersonGetSuccess = {
    ok: true,
    syBosId: parsedSyBosId ?? requestedId,
    name,
    readAt: new Date().toISOString(),
    sourceUrl: url,
    includedSections,
    data,
  };
  if (warnings.length > 0) {
    result.warnings = warnings;
  }
  return result;
}
