import type { Frame, Page } from "playwright-core";
import type { SybosBrowser } from "../browser.js";
import { BASE_URL } from "../config.js";
import { readPersonalList } from "./personList.js";
import {
  addMaterialToEvent,
  type MaterialInput,
  type MaterialSummary,
  type UnresolvedMaterial,
} from "./eventMaterial.js";

export const EVENT_TEMPLATE_URL = new URL(
  "index.php?comp=sybVeranstaltung&s=VorlageSelect&id=0&edit=1",
  BASE_URL,
).toString();

export function eventUrl(eventId: string): string {
  return new URL(
    `index.php?comp=sybVeranstaltung&s=VeranstaltungAdd&id=${encodeURIComponent(eventId)}&edit=1&idParent=0`,
    BASE_URL,
  ).toString();
}

export interface EventVorlage {
  id: string;
  name: string;
}

export interface EventFachbereich {
  id: string;
  name: string;
  vorlagen: EventVorlage[];
}

export interface EventOptionsSuccess {
  ok: true;
  fachbereiche: EventFachbereich[];
}

export interface ResolvedParticipant {
  syBosId: string;
  name: string;
}

export interface UnresolvedParticipant {
  eingabe: string;
  grund: "not_found" | "ambiguous";
  kandidaten?: ResolvedParticipant[];
}

export interface ParticipantSummary {
  requested: ResolvedParticipant[];
  added: ResolvedParticipant[];
  alreadyPresent: ResolvedParticipant[];
  failed: Array<ResolvedParticipant & { reason: string }>;
  totalParticipants: number | null;
}

export interface EventFailure {
  ok: false;
  error:
    | "login_required"
    | "not_found_or_no_permission"
    | "participants_need_clarification"
    | "validation_failed"
    | "template_not_found"
    | "event_create_failed"
    | "participant_add_failed";
  message: string;
  eventCreated: boolean;
  eventId?: string;
  eventUrl?: string;
  unresolved?: UnresolvedParticipant[];
  details?: Record<string, unknown>;
  warnings?: string[];
}

export const SYBOS_AI_MARKER = "sybos-ai-plugin";

export interface EventCreateSuccess {
  ok: true;
  eventCreated: true;
  eventId: string;
  eventUrl: string;
  participantsComplete: boolean;
  materialComplete: boolean;
  event: {
    fachbereich: string;
    vorlage: string;
    beginn: string;
    ende: string;
    dauerStunden: string;
    bezeichnung: string;
    ort: string;
    inhalt: string;
    bemerkung: string;
    status: string;
  };
  participants: ParticipantSummary;
  material: MaterialSummary;
  unresolvedMaterial?: UnresolvedMaterial[];
  warnings?: string[];
}

export interface AddParticipantsSuccess {
  ok: true;
  eventId: string;
  eventUrl: string;
  participantsComplete: boolean;
  participants: ParticipantSummary;
  warnings?: string[];
}

export type EventOptionsResult =
  | EventOptionsSuccess
  | { ok: false; error: "login_required" | "unexpected_page"; message: string; state?: string };

export interface EventCreateInput {
  fachbereich: string | number;
  vorlage: string | number;
  beginn: string;
  ende: string;
  bezeichnung: string;
  ort: string;
  inhalt: string;
  bemerkung?: string;
  teilnehmer: Array<string | number>;
  material?: MaterialInput[];
}

export interface EventAddParticipantsInput {
  eventId: string;
  teilnehmer: Array<string | number>;
}

/* -------------------------------------------------------------------------- */
/* Generic helpers                                                             */
/* -------------------------------------------------------------------------- */

function clean(value: string | null | undefined): string {
  return (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function maskId(value: string | number): string {
  return String(value).trim();
}

function optionList(page: Page, selector: string): Promise<Array<{ value: string; text: string }>> {
  return page.evaluate((sel) => {
    const select = document.querySelector(sel) as HTMLSelectElement | null;
    return select
      ? Array.from(select.options).map((option) => ({
          value: option.value,
          text: (option.textContent ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim(),
        }))
      : [];
  }, selector);
}

function authFailure(state: "login" | "mfa" | "login_required" | "mfa_required" | "unknown"): EventFailure {
  const mfa = state === "mfa" || state === "mfa_required";
  return {
    ok: false,
    error: "login_required",
    eventCreated: false,
    message: mfa
      ? "MFA-Code erforderlich. Bitte sybos_login aufrufen und den Code im Browser eingeben."
      : "Anmeldung erforderlich oder abgelaufen. Bitte sybos_login aufrufen und im Browser anmelden.",
  };
}

/* -------------------------------------------------------------------------- */
/* Date/time parsing                                                           */
/* -------------------------------------------------------------------------- */

export interface ParsedDateTime {
  date: string;
  time: string;
  stamp: number;
}

export function parseDateTime(value: string): ParsedDateTime | null {
  const input = value.trim();
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})[T ](\d{1,2}):(\d{2})(?::\d{2})?$/.exec(input);
  if (match) {
    year = Number(match[1]);
    month = Number(match[2]);
    day = Number(match[3]);
    hour = Number(match[4]);
    minute = Number(match[5]);
  } else {
    match = /^(\d{1,2})\.(\d{1,2})\.(\d{4})[ T](\d{1,2}):(\d{2})(?::\d{2})?$/.exec(input);
    if (!match) {
      return null;
    }
    day = Number(match[1]);
    month = Number(match[2]);
    year = Number(match[3]);
    hour = Number(match[4]);
    minute = Number(match[5]);
  }

  if (year < 1900 || year > 2200 || month < 1 || month > 12 || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return null;
  }

  const pad = (n: number): string => String(n).padStart(2, "0");
  return {
    date: `${pad(day)}.${pad(month)}.${year}`,
    time: `${pad(hour)}:${pad(minute)}`,
    stamp: Date.UTC(year, month - 1, day, hour, minute),
  };
}

/* -------------------------------------------------------------------------- */
/* Page state helpers                                                          */
/* -------------------------------------------------------------------------- */

type LoginState = "login" | "mfa" | "form" | "denied" | "unknown";

async function waitForTemplateForm(page: Page, timeoutMs = 15_000): Promise<"login" | "mfa" | "form"> {
  const deadline = Date.now() + timeoutMs;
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
        if (document.querySelector("#VAreferat") && document.querySelector("#VAvorlagenr")) {
          return "form";
        }
        return "unknown";
      });
      if (state !== "unknown") {
        return state as "login" | "mfa" | "form";
      }
    } catch {
      // Navigation in progress.
    }
    await page.waitForTimeout(200);
  }
  return "form";
}

async function waitForEventForm(page: Page, timeoutMs = 15_000): Promise<LoginState> {
  const deadline = Date.now() + timeoutMs;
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
        if (/Keine Berechtigung|nicht berechtigt|nicht gefunden/i.test(text) && !document.querySelector("#VAvon")) {
          return "denied";
        }
        return "unknown";
      });
      if (state !== "unknown") {
        return state as LoginState;
      }
    } catch {
      // Navigation in progress.
    }
    await page.waitForTimeout(200);
  }
  return "unknown";
}

/* -------------------------------------------------------------------------- */
/* Template options                                                            */
/* -------------------------------------------------------------------------- */

async function loadTemplatePage(browser: SybosBrowser): Promise<{ page: Page; state: "form" | "login" | "mfa" } | null> {
  const page = await browser.ensureAppPage();
  await page.goto(EVENT_TEMPLATE_URL, { waitUntil: "domcontentloaded" });
  const state = await waitForTemplateForm(page);
  if (state !== "form") {
    return { page, state };
  }
  await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => undefined);
  await page.waitForTimeout(250);
  return { page, state };
}

async function selectFachbereich(page: Page, fachbereichId: string): Promise<void> {
  const current = await page.locator("#VAreferat").inputValue();
  if (current === fachbereichId) {
    return;
  }
  const responsePromise = page
    .waitForResponse((response) => response.url().includes("axVAvorlage.php") && response.request().method() === "POST", {
      timeout: 8_000,
    })
    .catch(() => null);
  await page.selectOption("#VAreferat", fachbereichId);
  await responsePromise;
  await page.waitForTimeout(300);
}

async function selectVorlage(page: Page, vorlageId: string): Promise<void> {
  const current = await page.locator("#VAvorlagenr").inputValue().catch(() => "");
  if (current === vorlageId) {
    return;
  }
  const responsePromise = page
    .waitForResponse((response) => response.url().includes("axVAvorlage.php") && response.request().method() === "POST", {
      timeout: 8_000,
    })
    .catch(() => null);
  await page.selectOption("#VAvorlagenr", vorlageId);
  await responsePromise;
  await page.waitForTimeout(200);
}

/** Reads all Fachbereiche and their Vorlagen. Read-only; only changes the select client-side. */
export async function readEventOptions(browser: SybosBrowser): Promise<EventOptionsResult> {
  const loaded = await loadTemplatePage(browser);
  if (!loaded) {
    return { ok: false, error: "unexpected_page", message: "Vorlagen-Seite konnte nicht geöffnet werden." };
  }
  if (loaded.state !== "form") {
    return { ok: false, error: "login_required", state: loaded.state, message: "Anmeldung erforderlich." };
  }
  const page = loaded.page;
  const fachOptions = (await optionList(page, "#VAreferat")).filter((option) => option.value !== "");
  const fachbereiche: EventFachbereich[] = [];

  for (const [index, fach] of fachOptions.entries()) {
    if (index > 0) {
      await selectFachbereich(page, fach.value);
    }
    const vorlagen = (await optionList(page, "#VAvorlagenr"))
      .filter((option) => option.value !== "" && option.text !== "-")
      .map((option) => ({ id: option.value, name: option.text }));
    fachbereiche.push({ id: fach.value, name: fach.text, vorlagen });
  }

  return { ok: true, fachbereiche };
}

function findByNameOrId<T extends { id: string; name: string }>(items: T[], input: string | number): { item?: T; ambiguous?: T[] } {
  const raw = String(input).trim();
  const byId = items.find((item) => item.id === raw);
  if (byId) {
    return { item: byId };
  }
  const normalized = clean(raw).toLowerCase();
  const byName = items.filter((item) => item.name.toLowerCase() === normalized);
  if (byName.length === 1) {
    return { item: byName[0] };
  }
  if (byName.length > 1) {
    return { ambiguous: byName };
  }
  return {};
}

/* -------------------------------------------------------------------------- */
/* Participant resolution                                                      */
/* -------------------------------------------------------------------------- */

function normalizeName(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function sameTokenSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  const left = [...a].sort().join(" ");
  const right = [...b].sort().join(" ");
  return left === right;
}

function containsAllTokens(haystack: string[], needle: string[]): boolean {
  const set = new Set(haystack);
  return needle.every((token) => set.has(token));
}

interface PersonLookupEntry extends ResolvedParticipant {
  tokens: string[];
}

/**
 * Resolves participant entries (syBOS-ID or name) against the PersonalList. Names are matched
 * order-insensitively ("Vorname Nachname" or "Nachname Vorname"). Ambiguous or unknown entries
 * are returned for the caller to ask the user; nothing is guessed.
 */
export async function resolveParticipants(
  browser: SybosBrowser,
  entries: Array<string | number>,
): Promise<{ resolved: ResolvedParticipant[]; unresolved: UnresolvedParticipant[] }> {
  if (entries.length === 0) {
    return { resolved: [], unresolved: [] };
  }

  const list = await readPersonalList(browser, {});
  if (!list.ok) {
    throw new Error(
      list.state === "mfa_required"
        ? "MFA-Code erforderlich. Bitte sybos_login aufrufen."
        : "Anmeldung erforderlich oder abgelaufen. Bitte sybos_login aufrufen.",
    );
  }

  const people: PersonLookupEntry[] = list.rows
    .filter((row) => row.syBosId && row.name)
    .map((row) => ({ syBosId: row.syBosId, name: row.name, tokens: normalizeName(row.name) }));

  const resolved: ResolvedParticipant[] = [];
  const unresolved: UnresolvedParticipant[] = [];
  const seen = new Set<string>();

  for (const entry of entries) {
    const raw = String(entry).trim();
    if (raw === "") {
      unresolved.push({ eingabe: String(entry), grund: "not_found" });
      continue;
    }

    let match: PersonLookupEntry | undefined;
    let candidates: PersonLookupEntry[] = [];

    if (/^\d+$/.test(raw)) {
      match = people.find((person) => person.syBosId === raw);
    } else {
      const query = normalizeName(raw);
      if (query.length > 0) {
        candidates = people.filter((person) => sameTokenSet(person.tokens, query));
        if (candidates.length === 0) {
          candidates = people.filter((person) => containsAllTokens(person.tokens, query));
        }
        if (candidates.length === 1) {
          match = candidates[0];
        }
      }
    }

    if (match) {
      if (!seen.has(match.syBosId)) {
        seen.add(match.syBosId);
        resolved.push({ syBosId: match.syBosId, name: match.name });
      }
      continue;
    }

    if (candidates.length > 1) {
      unresolved.push({
        eingabe: raw,
        grund: "ambiguous",
        kandidaten: candidates.slice(0, 20).map((candidate) => ({ syBosId: candidate.syBosId, name: candidate.name })),
      });
    } else {
      unresolved.push({ eingabe: raw, grund: "not_found" });
    }
  }

  return { resolved, unresolved };
}

/* -------------------------------------------------------------------------- */
/* Event form                                                                  */
/* -------------------------------------------------------------------------- */

interface EventFormState {
  action: string;
  VAvon: string;
  VAvont: string;
  VAbis: string;
  VAbist: string;
  VAdauer: string;
  VAbezeichnung2: string;
  VAort: string;
  VAinhalt: string;
  VAbemerk: string;
  VAstatus: string | null;
  statusLabel: string | null;
  VAbest: string | null;
  bestLabel: string | null;
  fachbereich: string;
  vorlage: string;
  dienststelle: string;
}

function readEventFormState(page: Page): Promise<EventFormState> {
  return page.evaluate(() => {
    const clean = (value: string | null | undefined): string =>
      (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    const value = (id: string): string => (document.querySelector(`#${CSS.escape(id)}`) as HTMLInputElement | null)?.value ?? "";
    const area = (id: string): string => (document.querySelector(`#${CSS.escape(id)}`) as HTMLTextAreaElement | null)?.value ?? "";
    const selectInfo = (id: string): { value: string | null; label: string | null } => {
      const select = document.querySelector(`#${CSS.escape(id)}`) as HTMLSelectElement | null;
      if (!select) {
        return { value: null, label: null };
      }
      return {
        value: select.value,
        label: select.selectedOptions[0] ? clean(select.selectedOptions[0].textContent) : null,
      };
    };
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
      VAort: value("VAort"),
      VAinhalt: area("VAinhalt"),
      VAbemerk: area("VAbemerk"),
      VAstatus: status.value ?? null,
      statusLabel: status.label ?? null,
      VAbest: best.value ?? null,
      bestLabel: best.label ?? null,
      fachbereich: value("VAreferatStr"),
      vorlage: value("VAvorlagenrStr"),
      dienststelle: value("ABTEILUNG_ABnr"),
    };
  });
}

async function fillEventForm(
  page: Page,
  values: {
    start: ParsedDateTime;
    end: ParsedDateTime;
    bezeichnung: string;
    ort: string;
    inhalt: string;
    bemerkung: string;
  },
): Promise<{ state?: EventFormState; dauer?: string; error?: string }> {
  const setInput = async (selector: string, value: string): Promise<void> => {
    const locator = page.locator(selector);
    await locator.click();
    await locator.fill(value);
    await locator.blur();
    await page.waitForTimeout(250);
  };

  // VAvon's onchange copies its date into VAbis, so set the end date afterwards explicitly.
  await setInput("#VAvon", values.start.date);
  await setInput("#VAvont", values.start.time);
  await setInput("#VAbis", values.end.date);
  await setInput("#VAbist", values.end.time);

  await page.locator("#ajx_gettimediff").click();
  await page
    .waitForFunction(
      () => ((document.querySelector("#VAdauer") as HTMLInputElement | null)?.value ?? "").trim() !== "",
      { timeout: 6_000 },
    )
    .catch(() => undefined);
  await page.waitForTimeout(250);
  const dauer = (await page.locator("#VAdauer").inputValue().catch(() => "")).trim();
  if (!dauer) {
    return { error: "Die Dauer konnte nicht automatisch berechnet werden. Bitte Beginn und Ende prüfen." };
  }

  await page.locator("#VAbezeichnung2").fill(values.bezeichnung);
  await page.locator("#VAort").fill(values.ort);
  await page.locator("#VAinhalt").fill(values.inhalt);
  // Bemerkung: the AI marker is ALWAYS part of an event created through this MCP server.
  await page.locator("#VAbemerk").fill(values.bemerkung);

  const statusValue = await page.evaluate(() => {
    const select = document.querySelector("#VAstatus") as HTMLSelectElement | null;
    if (!select) {
      return null;
    }
    const target = Array.from(select.options).find(
      (option) => (option.textContent ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim().toLowerCase() === "durchgeführt",
    );
    return target?.value ?? null;
  });
  if (!statusValue) {
    return { error: 'Der Veranstaltungs-Status "durchgeführt" wurde im Formular nicht gefunden.' };
  }
  await page.selectOption("#VAstatus", statusValue);
  await page.waitForTimeout(150);

  const state = await readEventFormState(page);
  if (
    state.VAvon !== values.start.date ||
    state.VAvont !== values.start.time ||
    state.VAbis !== values.end.date ||
    state.VAbist !== values.end.time ||
    state.VAbezeichnung2.trim() !== values.bezeichnung ||
    state.VAort.trim() !== values.ort ||
    state.VAinhalt.trim() !== values.inhalt ||
    state.VAbemerk.trim() !== values.bemerkung ||
    state.statusLabel !== "durchgeführt"
  ) {
    return {
      error: "Die Formularwerte konnten nicht wie vorgesehen gesetzt werden (möglicherweise Feldlängenlimit).",
      state,
    };
  }

  return { state, dauer };
}

async function extractCreatedEventId(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const action = document.querySelector("#frmMain")?.getAttribute("action") ?? "";
    const fromAction = /[?&]id=(\d+)/.exec(action);
    if (fromAction && fromAction[1] !== "0") {
      return fromAction[1];
    }
    const iframe = document.querySelector("iframe#iframeVeranstaltungTeilnehmerListe");
    const src = iframe?.getAttribute("data-src") ?? "";
    const fromFrame = /[?&]idParent=(\d+)/.exec(src);
    return fromFrame && fromFrame[1] !== "0" ? fromFrame[1] : null;
  });
}

/* -------------------------------------------------------------------------- */
/* Participant list inside the event page                                      */
/* -------------------------------------------------------------------------- */

interface ParticipantsFrameState {
  ids: string[];
  total: number | null;
  noData: boolean;
  nextHref: string | null;
  currentUrl: string;
}

function readParticipantsFrame(frame: Frame): Promise<ParticipantsFrameState> {
  return frame.evaluate(() => {
    const clean = (value: string | null | undefined): string =>
      (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    const ids: string[] = [];
    const inputs = Array.from(document.querySelectorAll('input[name^="deleted["]'));
    for (const input of inputs) {
      const name = input.getAttribute("name") ?? "";
      if (!name.startsWith("deleted[")) {
        continue;
      }
      let rest = name.slice("deleted[".length);
      const closing = rest.indexOf("]");
      if (closing >= 0) {
        rest = rest.slice(0, closing);
      }
      const tilde = rest.indexOf("~");
      if (tilde >= 0) {
        rest = rest.slice(0, tilde);
      }
      if (rest !== "" && Array.from(rest).every((ch) => ch >= "0" && ch <= "9")) {
        ids.push(rest);
      }
    }
    const bodyText = clean(document.body?.innerText ?? "");
    const summary = /\((\d+)\s*-\s*(\d+)\s+von\s+(\d+)\)/.exec(bodyText);
    const anchors = Array.from(document.querySelectorAll("a[href]")).map((a) => ({
      text: clean((a as HTMLElement).innerText || a.getAttribute("title") || "").toLowerCase(),
      href: a.getAttribute("href") ?? "",
    }));
    const next = anchors.find(
      (link) => (link.text === "weiter" || link.text === "next") && /[?&]from=\d+/.test(link.href),
    );
    return {
      // Do not deduplicate with Set inside the page: this legacy page environment shadows/breaks
      // the built-in Set in some frames. Deduplication happens in Node in readAllParticipants().
      ids,
      total: summary ? Number(summary[3]) : null,
      noData: /Keine Daten vorhanden/i.test(bodyText),
      nextHref: next && !/^(#|javascript:)/i.test(next.href) ? next.href : null,
      currentUrl: window.location.href,
    };
  });
}

async function waitForParticipantsReady(frame: Frame): Promise<void> {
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
      // Frame reloading.
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

async function followParticipantsLink(frame: Frame, href: string, text: "weiter" | "anfang"): Promise<boolean> {
  const before = frame.url();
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
      // Navigation in progress.
    }
  }
  return false;
}

async function readAllParticipants(frame: Frame): Promise<{ ids: Set<string>; total: number | null; complete: boolean }> {
  const ids = new Set<string>();
  let total: number | null = null;
  let complete = false;
  const visited = new Set<string>();

  await waitForParticipantsReady(frame);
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
  if (firstHref && (await followParticipantsLink(frame, firstHref, "anfang"))) {
    await waitForParticipantsReady(frame);
  }

  for (let page = 0; page < 20; page += 1) {
    await waitForParticipantsReady(frame);
    const state = await readParticipantsFrame(frame).catch(() => null);
    if (!state || visited.has(state.currentUrl)) {
      break;
    }
    visited.add(state.currentUrl);
    if (state.total !== null) {
      total = state.total;
    }
    for (const id of state.ids) {
      ids.add(id);
    }
    if (!state.nextHref) {
      complete = true;
      break;
    }
    const moved = await followParticipantsLink(frame, state.nextHref, "weiter");
    if (!moved) {
      break;
    }
  }

  if (total === null && complete) {
    total = ids.size;
  }
  return { ids, total, complete };
}

async function getParticipantsFrame(page: Page): Promise<Frame | null> {
  const iframe = page.locator("#tab-2 iframe").first();
  const count = await iframe.count().catch(() => 0);
  if (count === 0) {
    return null;
  }
  const handle = await iframe.elementHandle({ timeout: 2000 }).catch(() => null);
  return handle ? handle.contentFrame() : null;
}

async function openParticipantsTab(page: Page): Promise<Frame | null> {
  const links = page.locator("#tabBar a.otherTab");
  const count = await links.count();
  let target = null as ReturnType<typeof links.nth> | null;
  let paneId = "";
  for (let i = 0; i < count; i += 1) {
    const link = links.nth(i);
    const text = clean(await link.innerText().catch(() => ""));
    if (text === "Teilnehmer") {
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
  await waitForParticipantsReady(frame);
  return frame;
}

/* -------------------------------------------------------------------------- */
/* Adding participants through the popup                                       */
/* -------------------------------------------------------------------------- */

async function waitForPopupSelection(popup: Page): Promise<boolean> {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    try {
      const state = await popup.evaluate(() => {
        const checkboxes = document.querySelectorAll('input[name^="selected["]').length;
        const text = document.body?.innerText ?? "";
        if (checkboxes > 0) {
          return "ready";
        }
        if (/Keine Daten vorhanden|keine Daten vorhanden/i.test(text) && document.querySelector("#action_next")) {
          return "empty";
        }
        return "loading";
      });
      if (state !== "loading") {
        return state === "ready";
      }
    } catch {
      // still loading
    }
    await popup.waitForTimeout(200);
  }
  return false;
}

async function popupCheckboxIds(popup: Page): Promise<string[]> {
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

async function waitForParticipantEditForm(popup: Page): Promise<boolean> {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    try {
      const state = await popup.evaluate(() => {
        const action = document.querySelector("#frmMain")?.getAttribute("action") ?? "";
        if (action.includes("TeilnehmerAdd") && document.querySelector("#VAADvon") && document.querySelector("#action_next")) {
          return "edit";
        }
        const alertText = document.querySelector(".alert")?.textContent ?? "";
        if (/fehler|Bitte|nicht/i.test(alertText) && action.includes("PersonalAuswahl")) {
          return "error";
        }
        return "loading";
      });
      if (state === "edit") {
        return true;
      }
      if (state === "error") {
        return false;
      }
    } catch {
      // navigation
    }
    await popup.waitForTimeout(200);
  }
  return false;
}

/**
 * Adds missing participants to an existing event (or to a just-created one). Must be called
 * inside browser.runExclusive(). The users are selected via "Teilnehmer" -> "Personal hinzufügen"
 * and saved with the popup's own "fortfahren" and "speichern & schließen" buttons.
 */
async function addParticipantsToEvent(
  browser: SybosBrowser,
  eventId: string,
  requested: ResolvedParticipant[],
  warnings: string[],
): Promise<ParticipantSummary> {
  const added: ResolvedParticipant[] = [];
  const alreadyPresent: ResolvedParticipant[] = [];
  const failed: Array<ResolvedParticipant & { reason: string }> = [];

  if (requested.length === 0) {
    return { requested, added, alreadyPresent, failed, totalParticipants: null };
  }

  const page = await browser.ensureAppPage();
  await page.goto(eventUrl(eventId), { waitUntil: "domcontentloaded" });
  const state = await waitForEventForm(page);
  if (state !== "form") {
    throw new Error(
      state === "denied"
        ? `Die Veranstaltung ${eventId} wurde nicht gefunden oder ist nicht zugänglich.`
        : "Anmeldung erforderlich oder abgelaufen.",
    );
  }
  await page.waitForTimeout(600);

  let frame = await openParticipantsTab(page);
  if (!frame) {
    for (const person of requested) {
      failed.push({ ...person, reason: "Teilnehmer-Tab konnte nicht geöffnet werden." });
    }
    return { requested, added, alreadyPresent, failed, totalParticipants: null };
  }

  let current = await readAllParticipants(frame);
  let totalParticipants: number | null = current.total;
  const remaining: ResolvedParticipant[] = [];
  for (const person of requested) {
    if (current.ids.has(person.syBosId)) {
      alreadyPresent.push(person);
    } else {
      remaining.push(person);
    }
  }

  const context = page.context();
  let batchGuard = 0;

  while (remaining.length > 0 && batchGuard < 12) {
    batchGuard += 1;
    const pane = page.locator("#tab-2");
    if ((await pane.count()) === 0) {
      break;
    }
    // The tab may have been collapsed by a reload; ensure the participant frame is loaded.
    frame = (await getParticipantsFrame(page)) ?? (await openParticipantsTab(page));
    if (!frame) {
      break;
    }

    const popupPromise = context.waitForEvent("page", { timeout: 12_000 }).catch(() => null);
    await pane.locator("#addMannschaft").click();
    const popup = await popupPromise;
    if (!popup) {
      warnings.push("Das Auswahlfenster für Teilnehmer wurde nicht geöffnet.");
      break;
    }

    const popupDialogs: string[] = [];
    const onPopupDialog = async (dialog: import("playwright-core").Dialog): Promise<void> => {
      popupDialogs.push(dialog.message());
      await dialog.accept().catch(() => undefined);
    };
    popup.on("dialog", onPopupDialog);

    try {
      await popup.waitForLoadState("domcontentloaded", { timeout: 12_000 }).catch(() => undefined);
      const selectionReady = await waitForPopupSelection(popup);
      if (!selectionReady) {
        warnings.push("Das Auswahlfenster enthält keine auswählbaren Personen.");
        await popup.close().catch(() => undefined);
        break;
      }

      // Find all still-missing desired persons on the current popup page. If none are on this
      // page, move through the popup's own pagination before selecting anything.
      let batch: ResolvedParticipant[] = [];
      const seenPages = new Set<string>();
      for (let pageIndex = 0; pageIndex < 20; pageIndex += 1) {
        const available = new Set(await popupCheckboxIds(popup));
        batch = remaining.filter((person) => available.has(person.syBosId));
        if (batch.length > 0) {
          break;
        }
        const signature = await popup.evaluate(() => {
          const first = document.querySelector('input[name^="selected["]')?.getAttribute("name") ?? "";
          const last = Array.from(document.querySelectorAll('input[name^="selected["]')).at(-1)?.getAttribute("name") ?? "";
          return `${document.querySelector('input[name="BListFrom"]')?.getAttribute("value") ?? ""}|${first}|${last}`;
        });
        if (seenPages.has(signature)) {
          break;
        }
        seenPages.add(signature);

        const weiter = popup.locator('a[href]').filter({ hasText: /^\s*weiter\s*$/i }).first();
        if ((await weiter.count()) === 0) {
          break;
        }
        const nav = popup.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 10_000 }).catch(() => null);
        await weiter.click({ timeout: 5_000 }).catch(() => undefined);
        await nav;
        await popup.waitForTimeout(500);
        await waitForPopupSelection(popup);
      }

      if (batch.length === 0) {
        for (const person of remaining) {
          failed.push({ ...person, reason: "Person ist im Auswahlfenster nicht auffindbar (evtl. nicht verfügbar oder bereits eingetragen)." });
        }
        await popup.close().catch(() => undefined);
        break;
      }

      for (const person of batch) {
        await popup.locator(`input[name="selected[${person.syBosId}]"]`).check({ timeout: 5_000 });
      }

      await popup.locator("#action_next").click();
      const editReady = await waitForParticipantEditForm(popup);
      if (!editReady) {
        warnings.push(
          `Das Teilnehmer-Formular konnte nicht geöffnet werden${popupDialogs.length ? `: ${popupDialogs.join(" | ")}` : "."}`,
        );
        await popup.close().catch(() => undefined);
        for (const person of batch) {
          failed.push({ ...person, reason: "Teilnehmer-Formular konnte nicht geöffnet werden." });
        }
        break;
      }

      // Step 2 keeps the prefilled defaults from the event (status "teilgenommen", event times).
      const step2 = await popup.evaluate(() => {
        const value = (id: string): string => (document.querySelector(`#${CSS.escape(id)}`) as HTMLInputElement | null)?.value ?? "";
        const status = (document.querySelector("#VAADstatus") as HTMLSelectElement | null)?.selectedOptions[0]?.textContent?.trim() ?? "";
        return {
          von: value("VAADvon"),
          bis: value("VAADbis"),
          dauer: value("VAADdauer"),
          status,
        };
      });
      if (!step2.von || !step2.bis || !step2.status) {
        warnings.push("Die vorbelegten Teilnahmezeiten/der Status waren leer; die Teilnehmer wurden nicht gespeichert.");
        await popup.close().catch(() => undefined);
        for (const person of batch) {
          failed.push({ ...person, reason: "Vorbelegung im Teilnehmer-Formular fehlt." });
        }
        break;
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
          `Das Speichern der Teilnehmer wurde nicht abgeschlossen${popupDialogs.length ? `: ${popupDialogs.join(" | ")}` : `. Status: ${clean(stillOpenText).slice(0, 160)}`}`,
        );
        await popup.close().catch(() => undefined);
        for (const person of batch) {
          failed.push({ ...person, reason: "Speichern der Teilnehmer nicht bestätigt." });
        }
        break;
      }

      // The parent frame reloads automatically after the popup saves. Verify by re-reading it.
      const batchIds = new Set(batch.map((person) => person.syBosId));
      let verifiedIds: Set<string> | null = null;
      const verifyDeadline = Date.now() + 8_000;
      while (Date.now() < verifyDeadline) {
        await page.waitForTimeout(300);
        const currentFrame = (await getParticipantsFrame(page)) ?? frame;
        if (!currentFrame) {
          continue;
        }
        try {
          const check = await readAllParticipants(currentFrame);
          if ([...batchIds].every((id) => check.ids.has(id))) {
            verifiedIds = check.ids;
            totalParticipants = check.total;
            break;
          }
        } catch {
          // Frame still reloading.
        }
      }

      if (!verifiedIds) {
        warnings.push(
          `Die Teilnehmer ${batch.map((person) => person.name).join(", ")} konnten nach dem Speichern nicht in der Teilnehmerliste bestätigt werden.`,
        );
        for (const person of batch) {
          failed.push({ ...person, reason: "Nach dem Speichern nicht in der Teilnehmerliste gefunden." });
        }
        break;
      }

      for (const person of batch) {
        added.push(person);
        const index = remaining.findIndex((item) => item.syBosId === person.syBosId);
        if (index >= 0) {
          remaining.splice(index, 1);
        }
      }
    } finally {
      popup.off("dialog", onPopupDialog);
      if (!popup.isClosed()) {
        await popup.close().catch(() => undefined);
      }
    }
  }

  for (const person of remaining) {
    if (!failed.some((item) => item.syBosId === person.syBosId)) {
      failed.push({ ...person, reason: "Nicht hinzugefügt." });
    }
  }

  // Final read for the total participant count (also if everything was already present).
  const finalFrame = (await getParticipantsFrame(page)) ?? frame;
  if (finalFrame) {
    try {
      const finalState = await readAllParticipants(finalFrame);
      totalParticipants = finalState.total ?? totalParticipants;
    } catch {
      // keep last known total
    }
  }

  return { requested, added, alreadyPresent, failed, totalParticipants };
}

/* -------------------------------------------------------------------------- */
/* Public operations                                                           */
/* -------------------------------------------------------------------------- */

function validateAndParseInput(input: EventCreateInput):
  | { ok: true; start: ParsedDateTime; end: ParsedDateTime; bezeichnung: string; ort: string; inhalt: string; bemerkung: string }
  | { ok: false; message: string } {
  const start = parseDateTime(input.beginn);
  if (!start) {
    return { ok: false, message: "beginn ist ungültig. Erwartet wird z. B. 2026-12-29T19:00 oder 29.12.2026 19:00." };
  }
  const end = parseDateTime(input.ende);
  if (!end) {
    return { ok: false, message: "ende ist ungültig. Erwartet wird z. B. 2026-12-29T21:00 oder 29.12.2026 21:00." };
  }
  if (end.stamp <= start.stamp) {
    return { ok: false, message: "ende muss nach beginn liegen." };
  }
  const bezeichnung = input.bezeichnung.trim();
  if (bezeichnung === "") {
    return { ok: false, message: "bezeichnung darf nicht leer sein." };
  }
  if (bezeichnung.length > 60) {
    return { ok: false, message: "bezeichnung ist zu lang (maximal 60 Zeichen)." };
  }
  const ort = input.ort.trim();
  if (ort.length > 128) {
    return { ok: false, message: "ort ist zu lang (maximal 128 Zeichen)." };
  }
  const inhalt = input.inhalt.trim();
  const userBemerkung = (input.bemerkung ?? "").trim();
  const bemerkung =
    userBemerkung === ""
      ? SYBOS_AI_MARKER
      : userBemerkung.includes(SYBOS_AI_MARKER)
        ? userBemerkung
        : `${userBemerkung}\n${SYBOS_AI_MARKER}`;
  return { ok: true, start, end, bezeichnung, ort, inhalt, bemerkung };
}

export async function createEvent(browser: SybosBrowser, input: EventCreateInput): Promise<EventCreateSuccess | EventFailure> {
  const parsed = validateAndParseInput(input);
  if (!parsed.ok) {
    return { ok: false, error: "validation_failed", eventCreated: false, message: parsed.message };
  }

  // Resolve participants before any write. Unknown/ambiguous names abort the whole operation.
  let resolved: ResolvedParticipant[] = [];
  if (input.teilnehmer.length > 0) {
    let resolution: Awaited<ReturnType<typeof resolveParticipants>>;
    try {
      resolution = await resolveParticipants(browser, input.teilnehmer);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, error: "login_required", eventCreated: false, message };
    }
    if (resolution.unresolved.length > 0) {
      return {
        ok: false,
        error: "participants_need_clarification",
        eventCreated: false,
        message:
          "Einige Teilnehmer konnten nicht eindeutig zugeordnet werden. Bitte beim Benutzer nachfragen und die Teilnehmerliste mit syBOS-IDs oder eindeutigen Namen erneut angeben. Es wurde noch keine Veranstaltung angelegt.",
        unresolved: resolution.unresolved,
      };
    }
    resolved = resolution.resolved;
  }

  const loaded = await loadTemplatePage(browser);
  if (!loaded) {
    return { ok: false, error: "event_create_failed", eventCreated: false, message: "Vorlagen-Seite konnte nicht geöffnet werden." };
  }
  if (loaded.state !== "form") {
    return authFailure(loaded.state);
  }
  const page = loaded.page;

  const fachOptions = (await optionList(page, "#VAreferat")).filter((option) => option.value !== "");
  const fachMatch = findByNameOrId(
    fachOptions.map((option) => ({ id: option.value, name: option.text })),
    input.fachbereich,
  );
  if (!fachMatch.item) {
    return {
      ok: false,
      error: "template_not_found",
      eventCreated: false,
      message: fachMatch.ambiguous
        ? "Der Fachbereich ist nicht eindeutig. Bitte die ID aus sybos_event_options verwenden."
        : `Der Fachbereich "${input.fachbereich}" wurde nicht gefunden.`,
      details: { verfuegbareFachbereiche: fachOptions.map((option) => ({ id: option.value, name: option.text })) },
    };
  }
  const fachbereich = fachMatch.item;

  await selectFachbereich(page, fachbereich.id);
  const vorlageOptions = (await optionList(page, "#VAvorlagenr"))
    .filter((option) => option.value !== "" && option.text !== "-")
    .map((option) => ({ id: option.value, name: option.text }));
  const vorlageMatch = findByNameOrId(vorlageOptions, input.vorlage);
  if (!vorlageMatch.item) {
    return {
      ok: false,
      error: "template_not_found",
      eventCreated: false,
      message: vorlageMatch.ambiguous
        ? "Die Vorlage ist nicht eindeutig. Bitte die ID aus sybos_event_options verwenden."
        : `Die Vorlage "${input.vorlage}" wurde im Fachbereich "${fachbereich.name}" nicht gefunden.`,
      details: { fachbereich: fachbereich.name, verfuegbareVorlagen: vorlageOptions },
    };
  }
  const vorlage = vorlageMatch.item;

  await selectVorlage(page, vorlage.id);

  const dialogs: string[] = [];
  const onDialog = async (dialog: import("playwright-core").Dialog): Promise<void> => {
    dialogs.push(dialog.message());
    await dialog.accept().catch(() => undefined);
  };
  page.on("dialog", onDialog);

  try {
    // Continue from template selection to the event form (no event is created yet).
    await page.locator("#action_save").click();
    const formState = await waitForEventForm(page);
    if (formState === "login" || formState === "mfa") {
      return authFailure(formState);
    }
    if (formState !== "form") {
      return {
        ok: false,
        error: "event_create_failed",
        eventCreated: false,
        message: `Das Veranstaltungsformular konnte nicht geöffnet werden${dialogs.length ? `: ${dialogs.join(" | ")}` : "."}`,
        warnings: dialogs.length ? dialogs : undefined,
      };
    }
    await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => undefined);
    await page.waitForTimeout(400);

    const filled = await fillEventForm(page, {
      start: parsed.start,
      end: parsed.end,
      bezeichnung: parsed.bezeichnung,
      ort: parsed.ort,
      inhalt: parsed.inhalt,
      bemerkung: parsed.bemerkung,
    });
    if (filled.error || !filled.state || !filled.dauer) {
      return {
        ok: false,
        error: "validation_failed",
        eventCreated: false,
        message: filled.error ?? "Das Formular konnte nicht ausgefüllt werden.",
        details: filled.state ? { formular: filled.state } : undefined,
      };
    }

    if (filled.state.fachbereich !== fachbereich.name || filled.state.vorlage !== vorlage.name) {
      return {
        ok: false,
        error: "validation_failed",
        eventCreated: false,
        message: "Fachbereich/Vorlage im Formular stimmen nicht mit der Auswahl überein. Es wurde nichts gespeichert.",
      };
    }

    // Save ("speichern", not "speichern & schließen"). After the first save syBOS creates the
    // event, assigns its ID in the form action, and shows the participant tab.
    const postPromise = page
      .waitForResponse(
        (response) => response.request().method() === "POST" && response.url().includes("VeranstaltungAdd"),
        { timeout: 12_000 },
      )
      .catch(() => null);
    const navPromise = page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 12_000 }).catch(() => null);
    await page.locator("#action_save").click();
    await postPromise;
    await navPromise;
    await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => undefined);
    await page.waitForTimeout(800);

    let eventId = await extractCreatedEventId(page);
    if (!eventId) {
      // The save may still be finishing; wait briefly for the new form action.
      const deadline = Date.now() + 5_000;
      while (!eventId && Date.now() < deadline) {
        await page.waitForTimeout(300);
        eventId = await extractCreatedEventId(page).catch(() => null);
      }
    }

    if (!eventId) {
      return {
        ok: false,
        error: "event_create_failed",
        eventCreated: false,
        message: `Die Veranstaltung wurde nicht gespeichert${dialogs.length ? `: ${dialogs.join(" | ")}` : ". Bitte Veranstaltungsliste prüfen."}`,
        warnings: dialogs.length ? dialogs : undefined,
      };
    }

    const saved = await readEventFormState(page).catch(() => null);
    const eventWarning = dialogs.length > 0 ? [...dialogs] : [];
    const canonicalUrl = eventUrl(eventId);

    let participants: ParticipantSummary = {
      requested: resolved,
      added: [],
      alreadyPresent: [],
      failed: [],
      totalParticipants: 0,
    };
    const participantWarnings: string[] = [...eventWarning];

    if (resolved.length > 0) {
      try {
        participants = await addParticipantsToEvent(browser, eventId, resolved, participantWarnings);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        participantWarnings.push(`Teilnehmer konnten nicht hinzugefügt werden: ${message}`);
        participants.failed = resolved.map((person) => ({ ...person, reason: message }));
      }
    } else {
      participants.totalParticipants = 0;
    }

    const participantsComplete = participants.failed.length === 0;

    let material: MaterialSummary = {
      requested: [],
      added: [],
      alreadyPresent: [],
      failed: [],
      totalMaterials: null,
    };
    let materialComplete = true;
    let unresolvedMaterial: UnresolvedMaterial[] | undefined;

    if (input.material && input.material.length > 0) {
      try {
        const materialOutcome = await addMaterialToEvent(browser, eventId, input.material);
        material = materialOutcome.summary;
        if (materialOutcome.warnings.length > 0) {
          participantWarnings.push(...materialOutcome.warnings);
        }
        if (!materialOutcome.ok) {
          materialComplete = false;
          if (materialOutcome.unresolved.length > 0) {
            unresolvedMaterial = materialOutcome.unresolved;
          }
          if (materialOutcome.message) {
            participantWarnings.push(materialOutcome.message);
          }
        } else {
          materialComplete = material.failed.length === 0;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        materialComplete = false;
        participantWarnings.push(`Materialien konnten nicht hinzugefügt werden: ${message}`);
      }
    }

    return {
      ok: true,
      eventCreated: true,
      eventId,
      eventUrl: canonicalUrl,
      participantsComplete,
      materialComplete,
      event: {
        fachbereich: saved?.fachbereich || fachbereich.name,
        vorlage: saved?.vorlage || vorlage.name,
        beginn: `${parsed.start.date} ${parsed.start.time}`,
        ende: `${parsed.end.date} ${parsed.end.time}`,
        dauerStunden: saved?.VAdauer || filled.dauer,
        bezeichnung: saved?.VAbezeichnung2 ?? parsed.bezeichnung,
        ort: saved?.VAort ?? parsed.ort,
        inhalt: saved?.VAinhalt ?? parsed.inhalt,
        bemerkung: saved?.VAbemerk ?? parsed.bemerkung,
        status: saved?.statusLabel ?? "durchgeführt",
      },
      participants,
      material,
      ...(unresolvedMaterial ? { unresolvedMaterial } : {}),
      warnings: participantWarnings.length > 0 ? participantWarnings : undefined,
    };
  } finally {
    page.off("dialog", onDialog);
  }
}

export async function addParticipants(
  browser: SybosBrowser,
  input: EventAddParticipantsInput,
): Promise<AddParticipantsSuccess | EventFailure> {
  const eventId = maskId(input.eventId);
  if (!/^\d+$/.test(eventId)) {
    return { ok: false, error: "validation_failed", eventCreated: false, eventId, message: "event_id muss numerisch sein." };
  }

  let resolution: Awaited<ReturnType<typeof resolveParticipants>>;
  try {
    resolution = await resolveParticipants(browser, input.teilnehmer);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: "login_required", eventCreated: false, eventId, message };
  }
  if (resolution.unresolved.length > 0) {
    return {
      ok: false,
      error: "participants_need_clarification",
      eventCreated: false,
      eventId,
      eventUrl: eventUrl(eventId),
      message:
        "Einige Teilnehmer konnten nicht eindeutig zugeordnet werden. Bitte beim Benutzer nachfragen. Es wurden keine Teilnehmer hinzugefügt.",
      unresolved: resolution.unresolved,
    };
  }

  const warnings: string[] = [];
  try {
    const summary = await addParticipantsToEvent(browser, eventId, resolution.resolved, warnings);
    return {
      ok: true,
      eventId,
      eventUrl: eventUrl(eventId),
      participantsComplete: summary.failed.length === 0,
      participants: summary,
      warnings: warnings.length > 0 ? warnings : undefined,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      error: "participant_add_failed",
      eventCreated: false,
      eventId,
      eventUrl: eventUrl(eventId),
      message,
      warnings: warnings.length > 0 ? warnings : undefined,
    };
  }
}
