import type { Page } from "playwright-core";
import type { SybosBrowser } from "../browser.js";
import { MAX_TABLE_PAGES, PERSONAL_LIST_URL } from "../config.js";

export interface PersonalListOptions {
  page?: number;
  maxPages?: number;
  includeHidden?: boolean;
}

export interface ColumnInfo {
  key: string;
  label: string;
  visible: boolean;
}

export interface GridPage {
  range: { from: number; to: number; total: number } | null;
  columns: ColumnInfo[];
  rows: Array<Record<string, string>>;
  nextUrl: string | null;
  currentUrl: string;
}

export interface PersonalListSuccess {
  ok: true;
  readAt: string;
  sourceUrl: string;
  complete: boolean;
  total: number | null;
  fromPage: number;
  toPage: number;
  pagesRead: number;
  hasMore: boolean;
  columns: ColumnInfo[];
  rows: Array<Record<string, string>>;
  note?: string;
}

export interface LoginRequiredResult {
  ok: false;
  state: "login_required" | "mfa_required" | "unknown";
  message: string;
  pagesRead: number;
  rowsRead: number;
}

export type PersonalListResult = PersonalListSuccess | LoginRequiredResult;

const COLUMN_MAP: Record<string, { field: string; label: string; icon?: boolean }> = {
  status: { field: "status", label: "Status", icon: true },
  ADsube: { field: "name", label: "Name" },
  ADgebdatum: { field: "geburtsdatum", label: "Geburtsdatum" },
  ABname: { field: "dienststelle", label: "Dienststelle" },
  GRbezeichnung: { field: "bezeichnung", label: "Bezeichnung" },
  GRbezkurz: { field: "kurzbezeichnung", label: "Kurzbezeichnung" },
  GRADvon: { field: "von", label: "von" },
  GRADbis: { field: "bis", label: "bis" },
  id: { field: "syBosId", label: "syBOS-ID" },
  ADmgnr: { field: "mitgliedsnummer", label: "Mitgliedsnummer" },
  ADZUGRIFF: { field: "zugriff", label: "Zugriff" },
  ADgeburtsname: { field: "geburtsname", label: "Geburtsname" },
  ADstrasse: { field: "strasse", label: "Straße" },
  DGR: { field: "dienstgrad", label: "Dienstgrad" },
};

const IGNORED_GRID_COLUMNS = new Set(["deleted", "menu", "checker", "actions"]);

function fieldFor(rawKey: string): string {
  return COLUMN_MAP[rawKey]?.field ?? `col_${rawKey}`;
}

/**
 * Reads the visible ExtJS grid on the current PersonalList page. The grid renders column keys as
 * CSS classes (x-grid3-td-<key>); hidden columns are still present in the DOM and are returned
 * only when includeHidden is true.
 */
async function extractGridPage(page: Page, includeHidden: boolean): Promise<GridPage> {
  const data = await page.evaluate(
    ({ columnMap, ignoredColumns, includeHidden }) => {
      const clean = (value: string | null | undefined): string =>
        (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();

      const keyOf = (el: Element, prefix: string): string | null => {
        for (const cls of Array.from(el.classList)) {
          if (cls.startsWith(prefix)) {
            return cls.slice(prefix.length);
          }
        }
        return null;
      };

      const findField = (rawKey: string): string =>
        columnMap[rawKey]?.field ?? `col_${rawKey}`;

      const headerCells = Array.from(document.querySelectorAll("#grid .x-grid3-hd-row td"));
      const rawColumns = headerCells
        .map((td) => {
          const rawKey = keyOf(td, "x-grid3-td-");
          const label = clean(td.querySelector(".x-grid3-hd-inner")?.textContent ?? td.textContent);
          return {
            rawKey,
            label,
            visible: getComputedStyle(td).display !== "none",
          };
        })
        .filter((col): col is { rawKey: string; label: string; visible: boolean } =>
          Boolean(col.rawKey && !ignoredColumns.includes(col.rawKey)),
        );

      const selected = rawColumns.filter((col) => includeHidden || col.visible);

      const rows: Array<Record<string, string>> = [];
      for (const rowEl of Array.from(document.querySelectorAll("#grid .x-grid3-row"))) {
        const row: Record<string, string> = {};
        const cellByKey = new Map<string, Element>();
        for (const td of Array.from(rowEl.querySelectorAll("table.x-grid3-row-table > tbody > tr > td"))) {
          const rawKey = keyOf(td, "x-grid3-td-");
          if (rawKey) {
            cellByKey.set(rawKey, td);
          }
        }

        for (const col of selected) {
          const td = cellByKey.get(col.rawKey);
          if (!td) {
            continue;
          }
          const inner = td.querySelector(".x-grid3-cell-inner") ?? td;
          let value = clean((inner as HTMLElement).innerText ?? "");
          if (!value) {
            const config = columnMap[col.rawKey] as { icon?: boolean } | undefined;
            // Status and other icon columns carry their meaning in alt/title attributes.
            const imgAlts = Array.from(td.querySelectorAll("img"))
              .map((img) => clean(img.getAttribute("alt") || img.getAttribute("title") || ""))
              .filter((alt) => alt && !/^blank$/i.test(alt));
            if (config?.icon || imgAlts.length > 0) {
              value = imgAlts.join(", ");
            }
          }
          row[findField(col.rawKey)] = value;
        }
        rows.push(row);
      }

      const bodyText = clean(document.body?.innerText ?? "");
      const summaryMatch = /Personal-Liste\s*\(\s*(\d+)\s*-\s*(\d+)\s+von\s+(\d+)\s*\)/i.exec(bodyText);
      const range = summaryMatch
        ? { from: Number(summaryMatch[1]), to: Number(summaryMatch[2]), total: Number(summaryMatch[3]) }
        : null;

      const pagination = Array.from(document.querySelectorAll("a[href]"))
        .map((a) => ({
          text: clean((a as HTMLElement).innerText || a.getAttribute("title") || "").toLowerCase(),
          href: a.getAttribute("href") ?? "",
        }))
        .filter((link) => /[?&]from=\d+/.test(link.href));
      const next = pagination.find((link) => link.text === "weiter" || link.text === "next");
      const nextHref = next && !/^(#|javascript:)/i.test(next.href) ? next.href : null;

      return {
        range,
        rawColumns: selected.map((col) => ({
          rawKey: col.rawKey,
          label: col.label,
          visible: col.visible,
        })),
        rows,
        nextHref,
        currentUrl: window.location.href,
      };
    },
    { columnMap: COLUMN_MAP, ignoredColumns: Array.from(IGNORED_GRID_COLUMNS), includeHidden },
  );

  const columns: ColumnInfo[] = data.rawColumns.map((col) => ({
    key: fieldFor(col.rawKey),
    label: col.label,
    visible: col.visible,
  }));

  let nextUrl: string | null = null;
  if (data.nextHref) {
    try {
      nextUrl = new URL(data.nextHref, data.currentUrl).toString();
    } catch {
      nextUrl = null;
    }
  }

  return {
    range: data.range,
    columns,
    rows: data.rows,
    nextUrl,
    currentUrl: data.currentUrl,
  };
}

type WaitOutcome = "rows" | "login" | "mfa";

async function waitForGrid(page: Page): Promise<WaitOutcome> {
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
        if (hasTextInput && /Einmal-?Passwort|Einmalpasswort|Einmal-Code|Authentifizierungscode|Bestätigungscode/i.test(text)) {
          return "mfa";
        }
        if (document.querySelectorAll("#grid .x-grid3-row").length > 0) {
          return "rows";
        }
        return false;
      },
      undefined,
      { timeout: 15_000, polling: 200 },
    );
    return (await handle.jsonValue()) as WaitOutcome;
  } catch {
    if (await page.locator('input[type="password"]').count()) {
      return "login";
    }
    const bodyText = (await page.locator("body").innerText().catch(() => "")) || "";
    if (/Einmal-?Passwort|Einmalpasswort|Einmal-Code|Authentifizierungscode/i.test(bodyText)) {
      return "mfa";
    }
    throw new Error("Die PersonalList wurde geladen, aber es wurden keine Tabellenzeilen gefunden.");
  }
}

function loginRequired(
  state: "login_required" | "mfa_required" | "unknown",
  pagesRead: number,
  rowsRead: number,
): LoginRequiredResult {
  return {
    ok: false,
    state,
    message:
      state === "mfa_required"
        ? "MFA-Code erforderlich. Bitte sybos_login aufrufen und den Code im Browser eingeben."
        : "Anmeldung erforderlich oder abgelaufen. Bitte sybos_login aufrufen und im Browser anmelden.",
    pagesRead,
    rowsRead,
  };
}

/**
 * Reads the PersonalList page by page. Must be called inside browser.runExclusive().
 * Only navigates by GET requests (the list itself and its "weiter" pagination links).
 */
export async function readPersonalList(
  browser: SybosBrowser,
  options: PersonalListOptions = {},
): Promise<PersonalListResult> {
  const wantedPage = Math.max(1, Math.floor(options.page ?? 1));
  const maxPages = Math.max(1, Math.min(MAX_TABLE_PAGES, Math.floor(options.maxPages ?? MAX_TABLE_PAGES)));
  const includeHidden = options.includeHidden === true;

  const page = await browser.ensureOnPersonalList();

  // syBOS remembers the list offset in the PHP session. Opening PersonalList without "from" can
  // therefore show page 3 even on a fresh browser process, so always request "from=0" explicitly
  // and then follow the page's own pagination links.
  const firstPageUrl = `${PERSONAL_LIST_URL}&from=0`;
  await page.goto(firstPageUrl, { waitUntil: "domcontentloaded" });

  let outcome = await waitForGrid(page);
  if (outcome === "login" || outcome === "mfa") {
    return loginRequired(outcome === "login" ? "login_required" : "mfa_required", 0, 0);
  }

  const collectedRows: Array<Record<string, string>> = [];
  let firstColumns: ColumnInfo[] | null = null;
  let pagesRead = 0;
  let listPage = 1;
  let total: number | null = null;
  let hasMore = false;
  const visited = new Set<string>();
  let lastUrl = page.url();
  let firstCollectedPage: number | null = null;

  while (true) {
    if (visited.has(page.url())) {
      break;
    }
    visited.add(page.url());

    const grid = await extractGridPage(page, includeHidden);
    if (grid.range) {
      total = grid.range.total;
    }
    lastUrl = grid.currentUrl;

    if (listPage >= wantedPage) {
      if (!firstColumns) {
        firstColumns = grid.columns;
        firstCollectedPage = listPage;
      }
      collectedRows.push(...grid.rows);
      pagesRead += 1;
    }

    if (!grid.nextUrl || pagesRead >= maxPages) {
      hasMore = Boolean(grid.nextUrl);
      break;
    }

    await page.goto(grid.nextUrl, { waitUntil: "domcontentloaded" });
    outcome = await waitForGrid(page);
    if (outcome === "login" || outcome === "mfa") {
      return loginRequired(
        outcome === "login" ? "login_required" : "mfa_required",
        pagesRead,
        collectedRows.length,
      );
    }
    listPage += 1;
  }

  const columns = firstColumns ?? [];
  const fromPage = firstCollectedPage ?? wantedPage;
  const toPage = pagesRead > 0 ? fromPage + pagesRead - 1 : fromPage;
  const reachedEnd = !hasMore;
  const complete = reachedEnd && fromPage === 1;

  const result: PersonalListSuccess = {
    ok: true,
    readAt: new Date().toISOString(),
    sourceUrl: lastUrl,
    complete,
    total,
    fromPage,
    toPage,
    pagesRead,
    hasMore,
    columns,
    rows: collectedRows,
  };

  if (complete) {
    delete result.note;
  } else if (pagesRead === 0) {
    result.note = "Die angeforderte Seite existiert nicht in der PersonalList.";
  } else if (fromPage > 1) {
    result.note = `Es wurde nur Seite ${fromPage} gelesen; das Ergebnis ist daher nicht die vollständige Liste.`;
  } else if (hasMore) {
    result.note = `Durch max_pages auf ${pagesRead} Seite(n) begrenzt; es gibt weitere Seiten.`;
  }

  return result;
}
