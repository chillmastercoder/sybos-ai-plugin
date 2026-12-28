import type { Page } from "playwright-core";
import type { SybosBrowser } from "../browser.js";
import { BASE_URL } from "../config.js";
import {
  parseDateTime,
  resolveParticipants,
  type ParsedDateTime,
  type ResolvedParticipant,
  type UnresolvedParticipant,
} from "./eventCreate.js";

export const ACTIVITY_LIST_URL = `${BASE_URL}index.php?comp=sybTaetigkeit&s=frmTaetigkeitList`;
export const ACTIVITY_FORM_URL = `${BASE_URL}indexFrm.php?comp=sybTaetigkeit&s=frmTaetigkeitAdd&id=0&idParent=&patJustContent=1`;

const MAX_ACTIVITY_LIST_PAGES = 60;
const MAX_ACTIVITY_POPUP_PAGES = 20;
const MAX_ACTIVITY_SCAN_PAGES = 20;
const DEFAULT_ACTIVITY_MAX_RESULTS = 100;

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

function viennaYear(): number {
  return Number(new Intl.DateTimeFormat("en", { timeZone: "Europe/Vienna", year: "numeric" }).format(new Date()));
}

export interface ActivityGroupOption {
  id: string;
  name: string;
}

export interface ActivityVehicleOption {
  id: string;
  label: string;
}

export interface ActivityOptionsSuccess {
  ok: true;
  taetigkeitsgruppen: ActivityGroupOption[];
  fahrzeuge: ActivityVehicleOption[];
}

export interface ActivityListRow {
  activityId: string | null;
  personId?: string;
  beginn?: string;
  dauerStunden?: string;
  taetigkeitsgruppe?: string;
  taetigkeitsgruppeId?: string;
  bemerkung?: string;
  name?: string;
  fahrzeug?: string;
  fahrzeugAnzahl?: string;
  fahrzeugEinheit?: string;
  dienststelle?: string;
}

export interface ActivityListOptions {
  year?: number | "alle";
  taetigkeitsgruppe?: string | number;
  person?: string | number;
  scope?: "alle" | "eigene";
  suche?: string;
  maxResults?: number;
}

export interface ActivityListSuccess {
  ok: true;
  readAt: string;
  sourceUrl: string;
  filters: {
    year: number | "alle";
    taetigkeitsgruppe: { id: string; name: string } | null;
    person: { syBosId: string; name: string } | null;
    scope: "alle" | "eigene";
    suche: string | null;
  };
  serverTotal: number | null;
  total: number | null;
  returned: number;
  truncated: boolean;
  rows: ActivityListRow[];
}

export interface ActivityCreateInput {
  personen?: Array<string | number>;
  taetigkeitsgruppe: string | number;
  beginn: string;
  ende: string;
  fahrzeug?: string | number;
  fahrzeugAnzahl?: string | number;
  bemerkung?: string;
}

export interface CreatedActivity {
  personId: string;
  personName: string;
  activityId: string | null;
  beginn: string;
  ende: string;
  dauerStunden: string;
  taetigkeitsgruppe: { id: string; name: string };
  fahrzeug: ActivityVehicleOption | null;
  fahrzeugAnzahl: string | null;
  bemerkung: string | null;
}

export interface ActivityCreateSuccess {
  ok: true;
  allCreated: boolean;
  requestedCount: number;
  created: CreatedActivity[];
  failed: Array<{ personId: string; personName: string; reason: string }>;
  warnings?: string[];
}

export interface ActivityFailure {
  ok: false;
  error:
    | "login_required"
    | "validation_failed"
    | "unexpected_page"
    | "persons_need_clarification"
    | "activity_group_not_found"
    | "activity_create_failed";
  state?: "login_required" | "mfa_required";
  message: string;
  unresolved?: UnresolvedParticipant[];
  details?: Record<string, unknown>;
  created?: CreatedActivity[];
  failed?: Array<{ personId: string; personName: string; reason: string }>;
  warnings?: string[];
}

export interface ActivityDetailSuccess {
  ok: true;
  activityId: string;
  personId: string | null;
  name: string;
  dienststelleId: string | null;
  dienststelle: string | null;
  beginn: string;
  ende: string;
  dauerStunden: string;
  taetigkeitsgruppeId: string | null;
  taetigkeitsgruppe: string | null;
  fahrzeugId: string | null;
  fahrzeug: string | null;
  fahrzeugAnzahl: string | null;
  bemerkung: string;
  erstelltAm: string | null;
  erstelltVon: string | null;
  geaendertAm: string | null;
  geaendertVon: string | null;
}

export type ActivityOptionsResult = ActivityOptionsSuccess | ActivityFailure;
export type ActivityListResult = ActivityListSuccess | ActivityFailure;
export type ActivityDetailResult = ActivityDetailSuccess | ActivityFailure;
export type ActivityCreateResult = ActivityCreateSuccess | ActivityFailure;

/* -------------------------------------------------------------------------- */
/* Page helpers                                                                */
/* -------------------------------------------------------------------------- */

type PageState = "form" | "login" | "mfa" | "denied" | "unknown";

async function waitForFormOrAuth(page: Page, kind: "list" | "activity"): Promise<PageState> {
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
        if (
          wanted === "list" &&
          document.querySelector("#frmMain") &&
          document.querySelector("#frmListeListSelectRight") &&
          document.querySelector("#frmListeListSelectRight2")
        ) {
          return "form";
        }
        if (
          wanted === "activity" &&
          document.querySelector("#frmMain") &&
          document.querySelector("#TAGRUPPE_TAGnr") &&
          document.querySelector("#TAGAvon") &&
          document.querySelector("#TAGAbis")
        ) {
          return "form";
        }
        if (/Keine Berechtigung|nicht berechtigt|nicht gefunden/i.test(text)) {
          return "denied";
        }
        return "unknown";
      }, kind);
      if (state !== "unknown") {
        return state as PageState;
      }
    } catch {
      // navigation in progress
    }
    await page.waitForTimeout(200);
  }
  return "unknown";
}

function loginFailure(state: "login_required" | "mfa_required"): ActivityFailure {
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

function stateToFailure(state: PageState, context: string): ActivityFailure {
  if (state === "login") {
    return loginFailure("login_required");
  }
  if (state === "mfa") {
    return loginFailure("mfa_required");
  }
  return {
    ok: false,
    error: state === "denied" ? "unexpected_page" : "unexpected_page",
    message: `${context} konnte nicht geladen werden.`,
  };
}

async function gotoActivityForm(page: Page): Promise<PageState> {
  await page.goto(ACTIVITY_FORM_URL, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => undefined);
  await page.waitForTimeout(300);
  const state = await waitForFormOrAuth(page, "activity");
  if (state === "form") {
    await page.waitForTimeout(250);
  }
  return state;
}

/* -------------------------------------------------------------------------- */
/* Options: Tätigkeitsgruppen und Fahrzeuge                                    */
/* -------------------------------------------------------------------------- */

async function readOptionsFromForm(page: Page): Promise<{
  taetigkeitsgruppen: ActivityGroupOption[];
  fahrzeuge: ActivityVehicleOption[];
}> {
  return page.evaluate(() => {
    const clean = (value: string | null | undefined): string =>
      (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    const options = (selector: string): Array<{ id: string; name: string }> => {
      const select = document.querySelector(selector) as HTMLSelectElement | null;
      return select
        ? Array.from(select.options)
            .map((option) => ({ id: option.value, name: clean(option.textContent) }))
            .filter((option) => option.id !== "" && option.name !== "" && option.name !== "-")
        : [];
    };
    return {
      taetigkeitsgruppen: options("#TAGRUPPE_TAGnr"),
      fahrzeuge: options("#WARTIKEL_WAnr")
        .filter((option) => option.id !== "0")
        .map((option) => ({ id: option.id, label: option.name })),
    };
  });
}

export async function readActivityOptions(browser: SybosBrowser): Promise<ActivityOptionsResult> {
  const page = await browser.ensureAppPage();
  const state = await gotoActivityForm(page);
  if (state !== "form") {
    return stateToFailure(state, "Das Tätigkeitsformular");
  }
  const options = await readOptionsFromForm(page);
  return { ok: true, ...options };
}

/* -------------------------------------------------------------------------- */
/* Activity list                                                               */
/* -------------------------------------------------------------------------- */

const LIST_RAW_MAP: Record<string, string> = {
  TAGAvon: "beginn",
  TAGAdauer: "dauerStunden",
  TAGname: "taetigkeitsgruppe",
  TAGAbemerkung: "bemerkung",
  ADsube: "name",
  Fahrzeug: "fahrzeug",
  TAGAanzahl: "fahrzeugAnzahl",
  Einheit: "fahrzeugEinheit",
  ABname: "dienststelle",
};

const LIST_LABEL_MAP: Record<string, string> = {
  Datum: "beginn",
  Dauer: "dauerStunden",
  Tätigkeit: "taetigkeitsgruppe",
  Bemerkung: "bemerkung",
  Name: "name",
  Fahrzeug: "fahrzeug",
  "Fahrzeug-Anzahl": "fahrzeugAnzahl",
  "Fahrzeug-Einheit": "fahrzeugEinheit",
  Dienststelle: "dienststelle",
};

const LIST_IGNORED_KEYS = ["deleted", "menu", "status"];

interface ActivityListMeta {
  groups: ActivityGroupOption[];
  groupAllValue: string;
  years: Array<{ value: string; label: string }>;
  yearAllValue: string;
  scopes: Array<{ value: string; label: string }>;
}

async function readActivityListMeta(page: Page): Promise<ActivityListMeta> {
  return page.evaluate(() => {
    const clean = (value: string | null | undefined): string =>
      (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    const selectOptions = (selector: string): Array<{ value: string; label: string }> => {
      const select = document.querySelector(selector) as HTMLSelectElement | null;
      return select
        ? Array.from(select.options).map((option) => ({
            value: option.value,
            label: clean(option.textContent),
          }))
        : [];
    };
    const groupOptions = selectOptions("#frmListeListSelect");
    const allGroup = groupOptions.find((option) => option.label === "-" || option.value === "a");
    const yearOptions = selectOptions("#frmListeListSelectRight");
    const allYear = yearOptions.find((option) => option.label === "-" || option.value === "n");
    const scopeOptions = selectOptions("#frmListeListSelectRight2");
    return {
      groups: groupOptions
        .filter((option) => option.value !== (allGroup?.value ?? "a") && option.label !== "-" && option.label !== "")
        .map((option) => ({ id: option.value, name: option.label })),
      groupAllValue: allGroup?.value ?? "a",
      years: yearOptions,
      yearAllValue: allYear?.value ?? "n",
      scopes: scopeOptions,
    };
  });
}

interface RawActivityListPage {
  summaryTotal: number | null;
  nextHref: string | null;
  currentUrl: string;
  rows: Array<{ activityId: string | null; personId: string | null; values: Record<string, string> }>;
}

function extractActivityListPage(page: Page): Promise<RawActivityListPage> {
  return page.evaluate(
    ({ rawMap, labelMap, ignoredKeys }) => {
      const clean = (value: string | null | undefined): string =>
        (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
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
      const grid =
        document.querySelector("#grid") ??
        Array.from(document.querySelectorAll(".x-grid3")).find((el) => el.querySelector(".x-grid3-hd-row"));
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

      const rows: Array<{ activityId: string | null; personId: string | null; values: Record<string, string> }> = [];
      for (const rowEl of Array.from(grid.querySelectorAll(".x-grid3-row"))) {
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

        let activityId: string | null = null;
        for (const input of Array.from(rowEl.querySelectorAll('input[name^="deleted["]'))) {
          activityId = parseBracketId(input.getAttribute("name") ?? "", "deleted[");
          if (activityId) {
            break;
          }
        }
        if (!activityId) {
          for (const anchor of Array.from(rowEl.querySelectorAll("a[onclick], a[href]"))) {
            const text = `${anchor.getAttribute("onclick") ?? ""} ${anchor.getAttribute("href") ?? ""}`;
            activityId = digitsAfter(text, "delete=") ?? digitsAfter(text, "copy=");
            if (activityId) {
              break;
            }
          }
        }

        let personId: string | null = null;
        for (const anchor of Array.from(rowEl.querySelectorAll("a[onclick], a[href]"))) {
          const text = `${anchor.getAttribute("onclick") ?? ""} ${anchor.getAttribute("href") ?? ""}`;
          const marker = text.indexOf("comp=sybPersonal");
          if (marker < 0) {
            continue;
          }
          const rest = text.slice(marker);
          personId = digitsAfter(rest, "&id=") ?? digitsAfter(rest, "?id=");
          if (personId) {
            break;
          }
        }

        rows.push({ activityId, personId, values });
      }

      return { summaryTotal, nextHref, currentUrl: window.location.href, rows };
    },
    { rawMap: LIST_RAW_MAP, labelMap: LIST_LABEL_MAP, ignoredKeys: LIST_IGNORED_KEYS },
  );
}

function resolveGroupOption(
  options: ActivityGroupOption[],
  input: string | number,
): { item?: ActivityGroupOption; candidates?: ActivityGroupOption[] } {
  const raw = String(input).trim();
  const byId = options.find((option) => option.id === raw);
  if (byId) {
    return { item: byId };
  }
  const wanted = normalize(raw);
  const matches = options.filter((option) => normalize(option.name) === wanted);
  if (matches.length === 1) {
    return { item: matches[0] };
  }
  if (matches.length > 1) {
    return { candidates: matches };
  }
  return {};
}

export async function readActivityList(
  browser: SybosBrowser,
  options: ActivityListOptions = {},
): Promise<ActivityListResult> {
  const maxResults = Math.max(1, Math.min(1000, Math.floor(options.maxResults ?? DEFAULT_ACTIVITY_MAX_RESULTS)));
  const scope: "alle" | "eigene" = options.scope === "eigene" ? "eigene" : "alle";
  const search = options.suche?.trim() ? options.suche.trim() : null;

  // Resolve a person filter against the PersonalList before touching the list page.
  let person: ResolvedParticipant | null = null;
  if (options.person !== undefined && String(options.person).trim() !== "") {
    let resolution: Awaited<ReturnType<typeof resolveParticipants>>;
    try {
      resolution = await resolveParticipants(browser, [options.person]);
    } catch (error) {
      return loginFailure("login_required");
    }
    if (resolution.unresolved.length > 0) {
      const unresolved = resolution.unresolved[0];
      return {
        ok: false,
        error: "persons_need_clarification",
        message: `Die Person "${unresolved.eingabe}" konnte nicht eindeutig zugeordnet werden. Bitte beim Benutzer nachfragen.`,
        unresolved: resolution.unresolved,
      };
    }
    person = resolution.resolved[0] ?? null;
  }

  const page = await browser.ensureAppPage();
  await page.goto(ACTIVITY_LIST_URL, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => undefined);
  await page.waitForTimeout(300);
  let state = await waitForFormOrAuth(page, "list");
  if (state !== "form") {
    return stateToFailure(state, "Die Tätigkeitsliste");
  }

  const meta = await readActivityListMeta(page);
  if (meta.groups.length === 0 && meta.years.length === 0) {
    return { ok: false, error: "unexpected_page", message: "Die Filter der Tätigkeitsliste konnten nicht gelesen werden." };
  }

  let group: ActivityGroupOption | null = null;
  let groupValue = meta.groupAllValue;
  if (options.taetigkeitsgruppe !== undefined) {
    const resolved = resolveGroupOption(meta.groups, options.taetigkeitsgruppe);
    if (!resolved.item) {
      return {
        ok: false,
        error: "validation_failed",
        message: resolved.candidates
          ? `Die Tätigkeitsgruppe "${options.taetigkeitsgruppe}" ist nicht eindeutig. Bitte die ID verwenden.`
          : `Die Tätigkeitsgruppe "${options.taetigkeitsgruppe}" wurde nicht gefunden.`,
        details: {
          ...(resolved.candidates
            ? { kandidaten: resolved.candidates }
            : { verfuegbareTaetigkeitsgruppen: meta.groups.map((entry) => ({ id: entry.id, name: entry.name })) }),
        },
      };
    }
    group = resolved.item;
    groupValue = resolved.item.id;
  }

  const numericYears = meta.years.filter((entry) => /^\d{4}$/.test(entry.value));
  const requestedYear = options.year === undefined ? viennaYear() : options.year;
  let yearValue: string;
  let yearLabel: number | "alle";
  if (requestedYear === "alle") {
    yearValue = meta.yearAllValue;
    yearLabel = "alle";
  } else {
    const yearString = String(requestedYear);
    if (!numericYears.some((entry) => entry.value === yearString)) {
      return {
        ok: false,
        error: "validation_failed",
        message: `Das Jahr ${requestedYear} ist im Filter der Tätigkeitsliste nicht verfügbar.`,
        details: { verfuegbareJahre: numericYears.map((entry) => Number(entry.value)) },
      };
    }
    yearValue = yearString;
    yearLabel = Math.floor(requestedYear);
  }

  const scopeOption = meta.scopes.find((entry) => entry.value === scope);
  if (!scopeOption) {
    return { ok: false, error: "validation_failed", message: `Der Umfang "${scope}" ist im Filter nicht verfügbar.` };
  }

  // Apply server-side filters explicitly (syBOS remembers list filters in the PHP session).
  const navPromise = page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 12_000 }).catch(() => null);
  await page
    .evaluate(
      ({ groupValue, yearValue, scopeValue }) => {
        const form = document.querySelector("#frmMain") as HTMLFormElement | null;
        if (!form) {
          return;
        }
        const setValue = (selector: string, value: string): void => {
          const element = document.querySelector(selector) as HTMLInputElement | HTMLSelectElement | null;
          if (element) {
            element.value = value;
          }
        };
        setValue('input[name="frmListeListSelect"]', groupValue);
        setValue('input[name="frmListeListSelectRight"]', yearValue);
        setValue('input[name="frmListeListSelectRight2"]', scopeValue);
        setValue("#frmListeListAnf", "");
        form.submit();
      },
      { groupValue, yearValue, scopeValue: scope },
    )
    .catch(() => undefined);
  await navPromise;
  await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => undefined);
  await page.waitForTimeout(300);
  state = await waitForFormOrAuth(page, "list");
  if (state !== "form") {
    return stateToFailure(state, "Die Tätigkeitsliste");
  }

  const groupIdByName = new Map(meta.groups.map((entry) => [entry.name, entry.id]));
  const searchLower = search?.toLowerCase() ?? null;
  const personNameLower = person ? normalize(person.name) : null;

  const matches = (row: ActivityListRow): boolean => {
    if (person) {
      const sameId = row.personId === person.syBosId;
      const sameName = !row.personId && row.name ? normalize(row.name) === personNameLower : false;
      if (!sameId && !sameName) {
        return false;
      }
    }
    if (searchLower) {
      const haystack = [
        row.beginn,
        row.dauerStunden,
        row.taetigkeitsgruppe,
        row.bemerkung,
        row.name,
        row.fahrzeug,
        row.dienststelle,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(searchLower)) {
        return false;
      }
    }
    return true;
  };

  const matched: ActivityListRow[] = [];
  let serverTotal: number | null = null;
  let pagesRead = 0;
  let reachedEnd = false;
  let stopped = false;
  const visited = new Set<string>();

  while (pagesRead < MAX_ACTIVITY_LIST_PAGES) {
    const raw = await extractActivityListPage(page);
    if (raw.summaryTotal !== null) {
      serverTotal = raw.summaryTotal;
    }
    if (visited.has(raw.currentUrl)) {
      reachedEnd = true;
      break;
    }
    visited.add(raw.currentUrl);
    pagesRead += 1;

    let hitLimitInPage = false;
    for (let index = 0; index < raw.rows.length; index += 1) {
      const rawRow = raw.rows[index];
      const taetigkeitsgruppe = rawRow.values.taetigkeitsgruppe;
      const row: ActivityListRow = {
        activityId: rawRow.activityId,
        ...(rawRow.personId ? { personId: rawRow.personId } : {}),
        ...rawRow.values,
        ...(taetigkeitsgruppe && groupIdByName.has(taetigkeitsgruppe)
          ? { taetigkeitsgruppeId: groupIdByName.get(taetigkeitsgruppe) }
          : {}),
      };
      if (!matches(row)) {
        continue;
      }
      matched.push(row);
      if (matched.length >= maxResults) {
        stopped = true;
        hitLimitInPage = true;
        const lastRowOfList = index === raw.rows.length - 1 && !raw.nextHref;
        if (lastRowOfList) {
          reachedEnd = true;
        }
        break;
      }
    }

    if (hitLimitInPage) {
      break;
    }
    if (!raw.nextHref) {
      reachedEnd = true;
      break;
    }
    const nextUrl = new URL(raw.nextHref, page.url()).toString();
    if (visited.has(nextUrl)) {
      reachedEnd = true;
      break;
    }
    await page.goto(nextUrl, { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => undefined);
    await page.waitForTimeout(250);
    state = await waitForFormOrAuth(page, "list");
    if (state !== "form") {
      return stateToFailure(state, "Die Tätigkeitsliste");
    }
  }

  const returnedRows = matched.slice(0, maxResults);
  const clientFilter = Boolean(person || searchLower);
  let total: number | null;
  let truncated: boolean;
  if (!clientFilter) {
    total = serverTotal ?? (reachedEnd ? matched.length : null);
    truncated = total !== null ? total > returnedRows.length : !reachedEnd;
  } else {
    total = reachedEnd ? matched.length : null;
    truncated = !reachedEnd;
  }

  return {
    ok: true,
    readAt: new Date().toISOString(),
    sourceUrl: ACTIVITY_LIST_URL,
    filters: {
      year: yearLabel,
      taetigkeitsgruppe: group ? { id: group.id, name: group.name } : null,
      person: person ? { syBosId: person.syBosId, name: person.name } : null,
      scope,
      suche: search,
    },
    serverTotal,
    total,
    returned: returnedRows.length,
    truncated,
    rows: returnedRows,
  };
}

/* -------------------------------------------------------------------------- */
/* Activity detail                                                             */
/* -------------------------------------------------------------------------- */

export async function readActivity(browser: SybosBrowser, activityId: string): Promise<ActivityDetailResult> {
  const id = String(activityId).trim();
  if (!/^\d{1,12}$/.test(id)) {
    return { ok: false, error: "validation_failed", message: "activityId muss eine numerische syBOS-ID sein." };
  }
  const page = await browser.ensureAppPage();
  const url = `${BASE_URL}indexFrm.php?comp=sybTaetigkeit&s=frmTaetigkeitAdd&idParent=&patJustContent=1&id=${id}`;
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => undefined);
  await page.waitForTimeout(300);
  const state = await waitForFormOrAuth(page, "activity");
  if (state !== "form") {
    return stateToFailure(state, "Die Tätigkeit");
  }
  const detail = await page.evaluate(() => {
    const clean = (value: string | null | undefined): string =>
      (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    const value = (id: string): string =>
      (document.querySelector(`#${CSS.escape(id)}`) as HTMLInputElement | HTMLTextAreaElement | null)?.value ?? "";
    const selectInfo = (id: string): { id: string; label: string } => {
      const select = document.querySelector(`#${CSS.escape(id)}`) as HTMLSelectElement | null;
      return { id: select?.value ?? "", label: clean(select?.selectedOptions[0]?.textContent ?? "") };
    };
    const group = selectInfo("TAGRUPPE_TAGnr");
    const vehicle = selectInfo("WARTIKEL_WAnr");
    const department = selectInfo("ABTEILUNG_ABnr");
    return {
      personId: value("ADRESSE_ADadrnr").trim(),
      name: clean(value("freund")),
      dienststelleId: department.id,
      dienststelle: department.label,
      von: value("TAGAvon").trim(),
      vont: value("TAGAvont").trim(),
      bis: value("TAGAbis").trim(),
      bist: value("TAGAbist").trim(),
      dauer: value("TAGAdauer").trim(),
      groupId: group.id,
      groupLabel: group.label,
      vehicleId: vehicle.id,
      vehicleLabel: vehicle.label,
      vehicleCount: value("TAGAanzahl").trim(),
      bemerkung: value("TAGAbemerkung").trim(),
      createdAt: value("TAGAerda").trim(),
      createdBy: value("TAGAeruser").trim(),
      changedAt: value("TAGAaeda").trim(),
      changedBy: value("TAGAaeuser").trim(),
    };
  });
  return {
    ok: true,
    activityId: id,
    personId: detail.personId || null,
    name: detail.name,
    dienststelleId: detail.dienststelleId || null,
    dienststelle: detail.dienststelle || null,
    beginn: `${detail.von} ${detail.vont}`.trim(),
    ende: `${detail.bis} ${detail.bist}`.trim(),
    dauerStunden: detail.dauer,
    taetigkeitsgruppeId: detail.groupId || null,
    taetigkeitsgruppe: detail.groupLabel && detail.groupId !== "" ? detail.groupLabel : null,
    fahrzeugId: detail.vehicleId && detail.vehicleId !== "0" ? detail.vehicleId : null,
    fahrzeug: detail.vehicleId && detail.vehicleId !== "0" ? detail.vehicleLabel : null,
    fahrzeugAnzahl: detail.vehicleCount || null,
    bemerkung: detail.bemerkung,
    erstelltAm: detail.createdAt || null,
    erstelltVon: detail.createdBy || null,
    geaendertAm: detail.changedAt || null,
    geaendertVon: detail.changedBy || null,
  };
}

/* -------------------------------------------------------------------------- */
/* Activity create                                                             */
/* -------------------------------------------------------------------------- */

function vehicleAliases(label: string): string[] {
  const full = normalize(label);
  const beforeComma = clean(label.split(",")[0] ?? "");
  const withoutParens = clean(beforeComma.replace(/\([^)]*\)/g, ""));
  const aliases = new Set<string>([full, normalize(beforeComma), normalize(withoutParens)]);
  for (const match of beforeComma.matchAll(/\(([^)]*)\)/g)) {
    if (match[1]) {
      aliases.add(normalize(match[1]));
    }
  }
  return Array.from(aliases).filter(Boolean);
}

function resolveVehicleOption(
  vehicles: ActivityVehicleOption[],
  input: string | number,
): { item?: ActivityVehicleOption; candidates?: ActivityVehicleOption[] } {
  const raw = String(input).trim();
  const byId = vehicles.find((vehicle) => vehicle.id === raw);
  if (byId) {
    return { item: byId };
  }
  const wanted = normalize(raw);
  const matches = vehicles.filter((vehicle) => vehicleAliases(vehicle.label).includes(wanted));
  if (matches.length === 1) {
    return { item: matches[0] };
  }
  if (matches.length > 1) {
    return { candidates: matches };
  }
  return {};
}

async function waitForPersonPopupReady(popup: Page): Promise<boolean> {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    try {
      const ready = await popup.evaluate(() => {
        if (document.querySelector('input[type="password"]')) {
          return "login";
        }
        const form = document.querySelector("#frmMain") as HTMLFormElement | null;
        const submit = document.querySelector("#action_next");
        const checkboxes = document.querySelectorAll('input[name^="selected["]').length;
        const text = document.body?.innerText ?? "";
        if (document.readyState === "complete" && form && submit && (checkboxes > 0 || /Keine Daten vorhanden/i.test(text))) {
          return "ready";
        }
        return "loading";
      });
      if (ready === "login") {
        return false;
      }
      if (ready === "ready") {
        return true;
      }
    } catch {
      // popup is being filled via AJAX
    }
    await popup.waitForTimeout(150);
  }
  return false;
}

async function personPopupCheckboxIds(popup: Page): Promise<string[]> {
  return popup.evaluate(() => {
    const ids: string[] = [];
    for (const input of Array.from(document.querySelectorAll('input[name^="selected["]'))) {
      const name = input.getAttribute("name") ?? "";
      if (!name.startsWith("selected[") || !name.endsWith("]")) {
        continue;
      }
      const id = name.slice("selected[".length, -1);
      if (id !== "" && Array.from(id).every((ch) => ch >= "0" && ch <= "9")) {
        ids.push(id);
      }
    }
    return ids;
  });
}

async function openActivityPersonPopup(page: Page): Promise<Page | null> {
  const context = page.context();
  const popupPromise = context.waitForEvent("page", { timeout: 12_000 }).catch(() => null);
  try {
    await page.locator('a[title="neu"]').first().click({ timeout: 5_000 });
  } catch {
    return null;
  }
  const popup = await popupPromise;
  if (!popup) {
    return null;
  }
  await popup.waitForLoadState("domcontentloaded", { timeout: 12_000 }).catch(() => undefined);
  const ready = await waitForPersonPopupReady(popup);
  if (!ready) {
    await popup.close().catch(() => undefined);
    return null;
  }
  return popup;
}

async function clickPopupWeiter(popup: Page): Promise<boolean> {
  const more = popup.locator("a[href]").filter({ hasText: /^\s*weiter\s*$/i }).first();
  if ((await more.count()) === 0) {
    return false;
  }
  const before = await personPopupCheckboxIds(popup).catch(() => []);
  const nav = popup.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 8_000 }).catch(() => null);
  await more.click({ timeout: 4_000 }).catch(() => undefined);
  await nav;
  await popup.waitForTimeout(300);
  const ready = await waitForPersonPopupReady(popup);
  if (!ready) {
    return false;
  }
  const after = await personPopupCheckboxIds(popup).catch(() => []);
  return after.join(",") !== before.join(",");
}

async function selectPersonInPopup(popup: Page, personId: string): Promise<boolean> {
  for (let pageIndex = 0; pageIndex < MAX_ACTIVITY_POPUP_PAGES; pageIndex += 1) {
    const ids = await personPopupCheckboxIds(popup);
    if (ids.includes(personId)) {
      await popup.locator(`input[name="selected[${personId}]"]`).check({ timeout: 5_000 });
      return true;
    }
    const moved = await clickPopupWeiter(popup);
    if (!moved) {
      return false;
    }
  }
  return false;
}

async function openOwnActivityPopup(page: Page): Promise<Page | null> {
  const context = page.context();
  const popupPromise = context.waitForEvent("page", { timeout: 12_000 }).catch(() => null);
  try {
    await page.locator('a[title="eigene Tätigkeit erfassen"]').first().click({ timeout: 5_000 });
  } catch {
    return null;
  }
  const popup = await popupPromise;
  if (!popup) {
    return null;
  }
  await popup.waitForLoadState("domcontentloaded", { timeout: 12_000 }).catch(() => undefined);
  const ready = await waitForActivityFormInPopup(popup);
  if (!ready) {
    await popup.close().catch(() => undefined);
    return null;
  }
  return popup;
}

async function waitForActivityFormInPopup(popup: Page): Promise<boolean> {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    try {
      const ready = await popup.evaluate(() => {
        const action = document.querySelector("#frmMain")?.getAttribute("action") ?? "";
        return (
          action.includes("frmTaetigkeitAdd") &&
          Boolean(document.querySelector("#TAGRUPPE_TAGnr")) &&
          Boolean(document.querySelector("#TAGAvon")) &&
          Boolean(document.querySelector("#action_next"))
        );
      });
      if (ready) {
        return true;
      }
    } catch {
      // navigation in progress
    }
    await popup.waitForTimeout(200);
  }
  return false;
}

interface ActivityFormState {
  action: string;
  groupId: string;
  groupLabel: string;
  von: string;
  vont: string;
  bis: string;
  bist: string;
  dauer: string;
  fahrzeugId: string;
  fahrzeugLabel: string;
  fahrzeugAnzahl: string;
  bemerkung: string;
  freund: string;
  personIds: string[];
}

function readActivityFormState(page: Page): Promise<ActivityFormState> {
  return page.evaluate(() => {
    const clean = (value: string | null | undefined): string =>
      (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    const value = (id: string): string => (document.querySelector(`#${CSS.escape(id)}`) as HTMLInputElement | null)?.value ?? "";
    const selectInfo = (id: string): { value: string; label: string } => {
      const select = document.querySelector(`#${CSS.escape(id)}`) as HTMLSelectElement | null;
      return { value: select?.value ?? "", label: clean(select?.selectedOptions[0]?.textContent ?? "") };
    };
    const group = selectInfo("TAGRUPPE_TAGnr");
    const vehicle = selectInfo("WARTIKEL_WAnr");
    const personIds: string[] = [];
    for (const input of Array.from(document.querySelectorAll('#frmMain input[name^="ADRESSE_ADadrnr"]'))) {
      const val = clean((input as HTMLInputElement).value);
      if (val !== "") {
        personIds.push(val);
      }
    }
    return {
      action: document.querySelector("#frmMain")?.getAttribute("action") ?? "",
      groupId: group.value,
      groupLabel: group.label,
      von: value("TAGAvon"),
      vont: value("TAGAvont"),
      bis: value("TAGAbis"),
      bist: value("TAGAbist"),
      dauer: value("TAGAdauer"),
      fahrzeugId: vehicle.value,
      fahrzeugLabel: vehicle.label,
      fahrzeugAnzahl: value("TAGAanzahl"),
      bemerkung: (document.querySelector("#TAGAbemerkung") as HTMLTextAreaElement | null)?.value ?? "",
      freund: value("freund"),
      personIds,
    };
  });
}

function normalizeDecimal(value: string): string {
  return value.trim().replace(",", ".");
}

async function verifyCreatedActivity(
  browser: SybosBrowser,
  person: ResolvedParticipant,
  group: ActivityGroupOption,
  vehicle: ActivityVehicleOption | null,
  vehicleKm: string | null,
  start: ParsedDateTime,
  end: ParsedDateTime,
  dauer: string,
  remark: string,
): Promise<{ activityId: string | null; warning?: string }> {
  const startYear = Number(start.date.slice(-4));
  let list: ActivityListResult | null = null;
  try {
    list = await readActivityList(browser, {
      year: startYear,
      taetigkeitsgruppe: group.id,
      person: person.syBosId,
      scope: "alle",
      maxResults: 500,
    });
    if (!list.ok && list.error === "validation_failed") {
      list = await readActivityList(browser, {
        year: "alle",
        taetigkeitsgruppe: group.id,
        person: person.syBosId,
        scope: "alle",
        maxResults: 500,
      });
    }
  } catch {
    list = null;
  }
  if (!list || !list.ok) {
    return {
      activityId: null,
      warning: "Tätigkeit wurde gespeichert, konnte zur ID-Ermittlung aber nicht in der Liste gelesen werden.",
    };
  }

  const wantedBeginn = `${start.date} ${start.time}`;
  const matches = list.rows.filter((row) => {
    if (row.beginn !== wantedBeginn) {
      return false;
    }
    if (row.personId && row.personId !== person.syBosId) {
      return false;
    }
    if ((row.taetigkeitsgruppe ?? "") !== group.name) {
      return false;
    }
    const rowRemark = row.bemerkung ?? "";
    if (rowRemark !== remark) {
      return false;
    }
    if (vehicle) {
      const rowVehicle = row.fahrzeug ?? "";
      const vehicleMatches =
        rowVehicle !== "" &&
        (vehicleAliases(vehicle.label).includes(normalize(rowVehicle)) ||
          normalize(vehicle.label).includes(normalize(rowVehicle)));
      if (!vehicleMatches) {
        return false;
      }
      if (vehicleKm !== null && row.fahrzeugAnzahl) {
        const rowKm = Number(normalizeDecimal(row.fahrzeugAnzahl));
        const wantedKm = Number(normalizeDecimal(vehicleKm));
        if (Number.isFinite(rowKm) && Number.isFinite(wantedKm) && rowKm !== wantedKm) {
          return false;
        }
      }
    }
    return true;
  });

  if (matches.length === 0) {
    return {
      activityId: null,
      warning: `Tätigkeit wurde gespeichert, aber nicht in der Liste gefunden (${wantedBeginn}, Dauer ${dauer}).`,
    };
  }
  // Prefer the newest/highest ID when identical activities already existed.
  const sorted = [...matches].sort((a, b) => Number(b.activityId ?? 0) - Number(a.activityId ?? 0));
  return { activityId: sorted[0].activityId };
}

async function createActivityForPerson(
  browser: SybosBrowser,
  targetPerson: ResolvedParticipant | null,
  group: ActivityGroupOption,
  vehicle: ActivityVehicleOption | null,
  vehicleKm: string | null,
  start: ParsedDateTime,
  end: ParsedDateTime,
  remark: string,
  warnings: string[],
): Promise<{ created?: CreatedActivity; failure?: { personId: string; personName: string; reason: string } }> {
  let activePerson = targetPerson;
  const fail = (reason: string): { failure: { personId: string; personName: string; reason: string } } => ({
    failure: {
      personId: activePerson?.syBosId ?? "",
      personName: activePerson?.name ?? "Eigene Tätigkeit",
      reason,
    },
  });

  const page = await browser.ensureAppPage();
  await page.goto(ACTIVITY_LIST_URL, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => undefined);
  await page.waitForTimeout(300);
  const listState = await waitForFormOrAuth(page, "list");
  if (listState !== "form") {
    return fail("Die Tätigkeitsliste konnte nicht geöffnet werden.");
  }

  const popup = targetPerson ? await openActivityPersonPopup(page) : await openOwnActivityPopup(page);
  if (!popup) {
    return fail(
      targetPerson
        ? "Das Auswahlfenster für Personen konnte nicht geöffnet werden."
        : "Das Formular für eine eigene Tätigkeit konnte nicht geöffnet werden.",
    );
  }

  const popupDialogs: string[] = [];
  const onPopupDialog = async (dialog: import("playwright-core").Dialog): Promise<void> => {
    popupDialogs.push(dialog.message());
    await dialog.accept().catch(() => undefined);
  };
  popup.on("dialog", onPopupDialog);

  try {
    if (targetPerson) {
      const selected = await selectPersonInPopup(popup, targetPerson.syBosId);
      if (!selected) {
        return fail(`Person ${targetPerson.name} (ID ${targetPerson.syBosId}) wurde im Auswahlfenster nicht gefunden.`);
      }

      await popup.locator("#action_next").click();
      const formReady = await waitForActivityFormInPopup(popup);
      if (!formReady) {
        return fail(
          `Das Tätigkeitsformular konnte nicht geöffnet werden${popupDialogs.length > 0 ? `: ${popupDialogs.join(" | ")}` : "."}`,
        );
      }
      await popup.waitForTimeout(500);
    } else {
      // "eigene Tätigkeit erfassen" öffnet das Formular mit dem angemeldeten Benutzer.
      await popup.waitForTimeout(350);
      const initial = await readActivityFormState(popup);
      const ownId = initial.personIds[0] ?? "";
      if (ownId === "") {
        return fail("Die vorausgefüllte Person der eigenen Tätigkeit konnte nicht gelesen werden.");
      }
      activePerson = { syBosId: ownId, name: initial.freund.trim() || "Eigene Tätigkeit" };
    }

    const person = activePerson;
    if (!person) {
      return fail("Die Person der Tätigkeit konnte nicht ermittelt werden.");
    }

    // Selecting a vehicle reloads the form (syfPageSubmitReload); do it before filling the rest.
    if (vehicle) {
      const navPromise = popup.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 8_000 }).catch(() => null);
      await popup.selectOption("#WARTIKEL_WAnr", vehicle.id);
      await navPromise;
      await popup.waitForTimeout(350);
      const readyAfterVehicle = await waitForActivityFormInPopup(popup);
      if (!readyAfterVehicle) {
        return fail("Das Tätigkeitsformular konnte nach der Fahrzeugauswahl nicht geladen werden.");
      }
    }

    if (vehicle && vehicleKm !== null) {
      const kmField = popup.locator("#TAGAanzahl");
      await kmField.click();
      await kmField.fill(vehicleKm);
      await kmField.blur();
      await popup.waitForTimeout(180);
    }

    await popup.selectOption("#TAGRUPPE_TAGnr", group.id);

    const setDateTimeField = async (selector: string, value: string): Promise<void> => {
      const locator = popup.locator(selector);
      await locator.click();
      await locator.fill(value);
      await locator.blur();
      await popup.waitForTimeout(220);
    };
    // TAGAvon onchange copies its date into TAGAbis, so set the end date afterwards explicitly.
    await setDateTimeField("#TAGAvon", start.date);
    await setDateTimeField("#TAGAvont", start.time);
    await setDateTimeField("#TAGAbis", end.date);
    await setDateTimeField("#TAGAbist", end.time);

    await popup.locator("#ajx_gettimediff").click();
    await popup
      .waitForFunction(
        () => ((document.querySelector("#TAGAdauer") as HTMLInputElement | null)?.value ?? "").trim() !== "",
        { timeout: 6_000 },
      )
      .catch(() => undefined);
    await popup.waitForTimeout(250);
    const calculated = clean(await popup.locator("#TAGAdauer").inputValue().catch(() => ""));
    if (calculated === "") {
      return fail("Die Dauer konnte nicht automatisch berechnet werden.");
    }

    await popup.locator("#TAGAbemerkung").fill(remark);
    await popup.waitForTimeout(120);

    const state = await readActivityFormState(popup);
    const vehicleExpected = vehicle?.id ?? "0";
    if (
      state.groupId !== group.id ||
      state.von !== start.date ||
      state.vont !== start.time ||
      state.bis !== end.date ||
      state.bist !== end.time ||
      state.dauer.trim() === "" ||
      state.fahrzeugId !== vehicleExpected ||
      state.fahrzeugAnzahl.trim() !== (vehicleKm ?? "") ||
      state.bemerkung.trim() !== remark ||
      !state.personIds.includes(person.syBosId)
    ) {
      return fail(
        "Die Formularwerte konnten nicht wie vorgesehen gesetzt werden (Fahrzeug, Anzahl [km], Person, Gruppe oder Zeiten).",
      );
    }

    // Save. Validation errors keep the popup open; a successful save closes it.
    const closedPromise = popup.waitForEvent("close", { timeout: 15_000 }).then(() => true).catch(() => false);
    await popup.locator("#action_next").click();
    const closed = await Promise.race([
      closedPromise,
      popup.waitForTimeout(15_000).then(() => false).catch(() => false),
    ]);
    if (!closed && !popup.isClosed()) {
      const stillOpenText = await popup.locator("body").innerText().catch(() => "");
      return fail(
        `Speichern wurde nicht abgeschlossen${popupDialogs.length > 0 ? `: ${popupDialogs.join(" | ")}` : `. Status: ${clean(stillOpenText).slice(0, 180)}`}`,
      );
    }

    const verification = await verifyCreatedActivity(
      browser,
      person,
      group,
      vehicle,
      vehicleKm,
      start,
      end,
      calculated,
      remark,
    );
    if (verification.warning) {
      warnings.push(verification.warning);
    }

    return {
      created: {
        personId: person.syBosId,
        personName: person.name,
        activityId: verification.activityId,
        beginn: `${start.date} ${start.time}`,
        ende: `${end.date} ${end.time}`,
        dauerStunden: calculated,
        taetigkeitsgruppe: { id: group.id, name: group.name },
        fahrzeug: vehicle,
        fahrzeugAnzahl: vehicleKm,
        bemerkung: remark === "" ? null : remark,
      },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return fail(`Fehler beim Anlegen: ${message}`);
  } finally {
    popup.off("dialog", onPopupDialog);
    if (!popup.isClosed()) {
      await popup.close().catch(() => undefined);
    }
  }
}

export async function createActivity(
  browser: SybosBrowser,
  input: ActivityCreateInput,
): Promise<ActivityCreateResult> {
  const personInputs = (input.personen ?? []).filter((entry) => String(entry).trim() !== "");
  const ownActivity = personInputs.length === 0;
  if (String(input.taetigkeitsgruppe).trim() === "") {
    return { ok: false, error: "validation_failed", message: "taetigkeitsgruppe darf nicht leer sein." };
  }

  const start = parseDateTime(input.beginn);
  if (!start) {
    return {
      ok: false,
      error: "validation_failed",
      message: "beginn ist ungültig. Erwartet wird z. B. 2026-12-29T19:00 oder 29.12.2026 19:00.",
    };
  }
  const end = parseDateTime(input.ende);
  if (!end) {
    return {
      ok: false,
      error: "validation_failed",
      message: "ende ist ungültig. Erwartet wird z. B. 2026-12-29T21:00 oder 29.12.2026 21:00.",
    };
  }
  if (end.stamp <= start.stamp) {
    return { ok: false, error: "validation_failed", message: "ende muss nach beginn liegen." };
  }

  const remark = (input.bemerkung ?? "").trim();

  // Resolve all persons before any write. Without persons, create an own activity.
  let persons: ResolvedParticipant[] = [];
  if (!ownActivity) {
    let resolution: Awaited<ReturnType<typeof resolveParticipants>>;
    try {
      resolution = await resolveParticipants(browser, personInputs);
    } catch (error) {
      return loginFailure("login_required");
    }
    if (resolution.unresolved.length > 0) {
      return {
        ok: false,
        error: "persons_need_clarification",
        message:
          "Einige Personen konnten nicht eindeutig zugeordnet werden. Bitte beim Benutzer nachfragen und die Personen mit syBOS-IDs oder eindeutigen Namen erneut angeben. Es wurde noch keine Tätigkeit angelegt.",
        unresolved: resolution.unresolved,
      };
    }
    persons = resolution.resolved;
  }

  // Resolve Tätigkeitsgruppe (and optional vehicle) before the first write.
  const page = await browser.ensureAppPage();
  const optionsState = await gotoActivityForm(page);
  if (optionsState !== "form") {
    return stateToFailure(optionsState, "Das Tätigkeitsformular");
  }
  const formOptions = await readOptionsFromForm(page);

  const groupResolution = resolveGroupOption(formOptions.taetigkeitsgruppen, input.taetigkeitsgruppe);
  if (!groupResolution.item) {
    return {
      ok: false,
      error: "activity_group_not_found",
      message: groupResolution.candidates
        ? `Die Tätigkeitsgruppe "${input.taetigkeitsgruppe}" ist nicht eindeutig. Bitte die ID verwenden.`
        : `Die Tätigkeitsgruppe "${input.taetigkeitsgruppe}" wurde nicht gefunden. Bitte beim Benutzer nachfragen.`,
      details: groupResolution.candidates
        ? { kandidaten: groupResolution.candidates }
        : { verfuegbareTaetigkeitsgruppen: formOptions.taetigkeitsgruppen },
    };
  }
  const group = groupResolution.item;

  let vehicle: ActivityVehicleOption | null = null;
  if (input.fahrzeug !== undefined) {
    const rawVehicle = String(input.fahrzeug).trim();
    if (rawVehicle !== "" && rawVehicle !== "-" && rawVehicle !== "0") {
      const vehicleResolution = resolveVehicleOption(formOptions.fahrzeuge, input.fahrzeug);
      if (!vehicleResolution.item) {
        return {
          ok: false,
          error: "validation_failed",
          message: vehicleResolution.candidates
            ? `Das Fahrzeug "${rawVehicle}" ist nicht eindeutig. Bitte die ID verwenden.`
            : `Das Fahrzeug "${rawVehicle}" wurde nicht gefunden.`,
          details: vehicleResolution.candidates
            ? { kandidaten: vehicleResolution.candidates }
            : { verfuegbareFahrzeuge: formOptions.fahrzeuge },
        };
      }
      vehicle = vehicleResolution.item;
    }
  }

  let vehicleKm: string | null = null;
  const rawVehicleKm = input.fahrzeugAnzahl === undefined ? "" : String(input.fahrzeugAnzahl).trim();
  if (vehicle) {
    if (rawVehicleKm === "") {
      return {
        ok: false,
        error: "validation_failed",
        message:
          "Bei Angabe eines Fahrzeugs ist fahrzeug_anzahl (Anzahl [km]) erforderlich. Bitte beim Benutzer die Anzahl [km] erfragen; es wurde nichts gespeichert.",
        details: { fahrzeug: vehicle },
      };
    }
    if (!/^\d+(?:[.,]\d+)?$/.test(rawVehicleKm) || rawVehicleKm.length > 13) {
      return {
        ok: false,
        error: "validation_failed",
        message: `fahrzeug_anzahl "${rawVehicleKm}" ist ungültig. Erwartet wird eine nicht-negative Zahl in km (z. B. 25 oder 25,5).`,
      };
    }
    vehicleKm = rawVehicleKm;
  } else if (rawVehicleKm !== "") {
    return {
      ok: false,
      error: "validation_failed",
      message: "fahrzeug_anzahl kann nur zusammen mit fahrzeug angegeben werden.",
    };
  }

  const created: CreatedActivity[] = [];
  const failed: Array<{ personId: string; personName: string; reason: string }> = [];
  const warnings: string[] = [];

  const targets: Array<ResolvedParticipant | null> = ownActivity ? [null] : persons;
  for (const person of targets) {
    try {
      const result = await createActivityForPerson(
        browser,
        person,
        group,
        vehicle,
        vehicleKm,
        start,
        end,
        remark,
        warnings,
      );
      if (result.created) {
        created.push(result.created);
      }
      if (result.failure) {
        failed.push(result.failure);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failed.push({
        personId: person?.syBosId ?? "",
        personName: person?.name ?? "Eigene Tätigkeit",
        reason: message,
      });
    }
  }

  if (created.length === 0 && failed.length > 0) {
    return {
      ok: false,
      error: "activity_create_failed",
      message: "Es konnte keine Tätigkeit angelegt werden. Hinweise prüfen.",
      created,
      failed,
      warnings: warnings.length > 0 ? warnings : undefined,
    };
  }

  return {
    ok: true,
    allCreated: failed.length === 0,
    requestedCount: targets.length,
    created,
    failed,
    warnings: warnings.length > 0 ? warnings : undefined,
  };
}
