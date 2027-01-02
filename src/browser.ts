import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import {
  BASE_URL,
  CHROME_PATH,
  DEFAULT_LOGIN_WAIT_SECONDS,
  MAX_LOGIN_WAIT_SECONDS,
  PERSONAL_LIST_URL,
  PROFILE_DIR,
} from "./config.js";

export type AuthState = "authenticated" | "login_required" | "mfa_required" | "unknown";
export type ViewerMode = "headless" | "login-window" | "inactive";

export interface AuthStatus {
  authenticated: boolean;
  state: AuthState;
  checkedAt: string;
  message: string;
}

/** Input for the terminal-driven (headless) login. Secrets are only kept in memory for this call. */
export interface TerminalLoginInput {
  username?: string;
  password?: string;
  totp?: string;
}

export type TerminalLoginState = "authenticated" | "mfa_required" | "login_failed" | "unknown";

export interface TerminalLoginResult {
  authenticated: boolean;
  state: TerminalLoginState;
  checkedAt: string;
  message: string;
}

const LOGIN_TARGET_ATTR = "data-sybos-login-target";
const LOGIN_SUBMIT_ATTR = "data-sybos-login-submit";
const OTP_ATTRIBUTE_RE = /otp|totp|mfa|2fa|einmal|code|token|bestaetigung|bestätigung|confirm/i;

async function markLoginInput(page: Page, kind: "username" | "password"): Promise<boolean> {
  return page.evaluate(
    ({ kind, attr }) => {
      const visible = (el: Element): boolean => {
        const htmlEl = el as HTMLElement;
        const style = window.getComputedStyle(htmlEl);
        const rect = htmlEl.getBoundingClientRect();
        return (
          !(htmlEl as HTMLInputElement).disabled &&
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          Number(style.opacity) !== 0 &&
          rect.width > 0 &&
          rect.height > 0
        );
      };
      document.querySelectorAll(`[${attr}]`).forEach((el) => el.removeAttribute(attr));
      const inputs = Array.from(document.querySelectorAll("input")).filter(visible) as HTMLInputElement[];
      let target: HTMLInputElement | undefined;
      if (kind === "password") {
        target = inputs.find((input) => input.type === "password");
      } else {
        const candidates = inputs.filter(
          (input) =>
            ["text", "email", "tel", "number", ""].includes(input.type) &&
            !/otp|totp|mfa|2fa|einmal|code|token/i.test(
              `${input.name} ${input.id} ${input.getAttribute("autocomplete") ?? ""} ${input.placeholder}`,
            ),
        );
        const score = (input: HTMLInputElement): number => {
          const meta = `${input.name} ${input.id} ${input.placeholder} ${input.getAttribute("aria-label") ?? ""}`;
          let value = 0;
          if ((input.getAttribute("autocomplete") ?? "").toLowerCase() === "username") value += 10;
          if (/user|login|benutzer|email|mail|kennung|account/i.test(meta)) value += 5;
          if (input.type === "email") value += 3;
          return value;
        };
        target = [...candidates].sort((a, b) => score(b) - score(a))[0];
      }
      if (!target) {
        return false;
      }
      target.setAttribute(attr, kind);
      return true;
    },
    { kind, attr: LOGIN_TARGET_ATTR },
  );
}

/**
 * Marks the OTP input on an MFA page or on a combined login form. On the login form only a field
 * with a clear OTP marker is accepted; on an MFA page the best visible empty text field is used.
 */
async function markOtpInput(page: Page, allowFallback: boolean): Promise<boolean> {
  return page.evaluate(
    ({ attr, otpSource, allowFallback: fallback }) => {
      const visible = (el: Element): boolean => {
        const htmlEl = el as HTMLElement;
        const style = window.getComputedStyle(htmlEl);
        const rect = htmlEl.getBoundingClientRect();
        return (
          !(htmlEl as HTMLInputElement).disabled &&
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          Number(style.opacity) !== 0 &&
          rect.width > 0 &&
          rect.height > 0
        );
      };
      document.querySelectorAll(`[${attr}="otp"]`).forEach((el) => el.removeAttribute(attr));
      const otpRe = new RegExp(otpSource, "i");
      const inputs = Array.from(document.querySelectorAll("input")).filter(
        (input) => visible(input) && ["text", "tel", "number", ""].includes((input as HTMLInputElement).type),
      ) as HTMLInputElement[];
      const scored = inputs.map((input) => {
        const meta = `${input.name} ${input.id} ${input.placeholder} ${input.getAttribute("aria-label") ?? ""} ${input.getAttribute("autocomplete") ?? ""}`;
        let score = 0;
        if (otpRe.test(meta)) score += 10;
        const maxLength = input.getAttribute("maxlength");
        if (maxLength === "6" || maxLength === "8") score += 4;
        if ((input.getAttribute("autocomplete") ?? "").toLowerCase() === "one-time-code") score += 8;
        if (input.value.trim() === "") score += 2;
        else score -= 4;
        return { input, score };
      });
      scored.sort((a, b) => b.score - a.score);
      const best = scored[0];
      if (best && (best.score >= 6 || (fallback && inputs.length > 0))) {
        best.input.setAttribute(attr, "otp");
        return true;
      }
      return false;
    },
    { attr: LOGIN_TARGET_ATTR, otpSource: OTP_ATTRIBUTE_RE.source, allowFallback },
  );
}

async function submitLoginForm(page: Page): Promise<void> {
  const marked = await page.evaluate((attr) => {
    const visible = (el: Element): boolean => {
      const htmlEl = el as HTMLElement;
      const style = window.getComputedStyle(htmlEl);
      const rect = htmlEl.getBoundingClientRect();
      return (
        !(htmlEl as HTMLButtonElement).disabled &&
        style.display !== "none" &&
        style.visibility !== "hidden" &&
        Number(style.opacity) !== 0 &&
        rect.width > 0 &&
        rect.height > 0
      );
    };
    document.querySelectorAll(`[${attr}]`).forEach((el) => el.removeAttribute(attr));
    const candidates = Array.from(
      document.querySelectorAll('button, input[type="submit"], input[type="button"], a[role="button"]'),
    ).filter(visible) as HTMLElement[];
    const label = (el: HTMLElement): string =>
      `${(el as HTMLInputElement).value ?? ""} ${el.innerText ?? ""} ${el.getAttribute("aria-label") ?? ""}`.trim();
    const preferred = candidates.find((el) =>
      /anmelden|einloggen|login|weiter|next|bestätigen|bestaetigen|absenden|continue|einloggen/i.test(label(el)),
    );
    const submit = preferred ?? candidates.find((el) => (el as HTMLButtonElement).type === "submit") ?? candidates[0];
    if (!submit) {
      return false;
    }
    submit.setAttribute(attr, "1");
    return true;
  }, LOGIN_SUBMIT_ATTR);

  if (marked) {
    const button = page.locator(`[${LOGIN_SUBMIT_ATTR}="1"]`).first();
    try {
      await button.click({ timeout: 5_000 });
    } catch {
      await button.evaluate((el) => (el as HTMLElement).click()).catch(() => undefined);
    }
  } else {
    await page.keyboard.press("Enter").catch(() => undefined);
  }
}

/** Reads short visible error messages from the login/MFA page without exposing the whole page. */
async function extractLoginError(page: Page): Promise<string | null> {
  try {
    return await page.evaluate(() => {
      const visible = (el: Element): boolean => {
        const htmlEl = el as HTMLElement;
        const style = window.getComputedStyle(htmlEl);
        const rect = htmlEl.getBoundingClientRect();
        return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
      };
      const clean = (value: string | null | undefined): string =>
        (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
      const selectors = [
        '[role="alert"]',
        ".alert",
        ".error",
        ".fehler",
        ".validation-advice",
        '[class*="error" i]',
        '[class*="fehler" i]',
        '[id*="error" i]',
        '[id*="fehler" i]',
      ];
      for (const selector of selectors) {
        for (const el of Array.from(document.querySelectorAll(selector))) {
          if (!visible(el)) {
            continue;
          }
          const text = clean((el as HTMLElement).innerText).slice(0, 240);
          if (text && !/^(fehler|error)$/i.test(text)) {
            return text;
          }
        }
      }
      return null;
    });
  } catch {
    return null;
  }
}

interface PageSignals {
  url: string;
  title: string;
  hasVisiblePasswordInput: boolean;
  hasVisibleTextInput: boolean;
  loginText: boolean;
  mfaText: boolean;
  appMarker: boolean;
}

/**
 * Background mode (default): all automated work runs in headless Chrome, so no window steals
 * focus or moves the cursor. Only sybos_login opens a visible Chrome window, because the user
 * has to enter password + TOTP there. Once the login is complete the window is closed and work
 * continues headless.
 *
 * Set SYBOS_BROWSER_MODE=visible to restore the old behavior (one visible window for everything).
 */
const BACKGROUND_MODE = process.env.SYBOS_BROWSER_MODE !== "visible";

const HEADLESS_VIEWPORT = { width: 1600, height: 1000 };

/**
 * MCP clients often start local servers with a reduced environment. Under WSLg the display
 * variables are not always inherited, so restore the well-known WSLg defaults when the sockets
 * exist. Explicitly configured values always win. Only needed for the visible login window.
 */
function ensureGuiEnvironment(): void {
  if (!process.env.DISPLAY && fs.existsSync("/tmp/.X11-unix/X0")) {
    process.env.DISPLAY = ":0";
  }

  if (!process.env.XDG_RUNTIME_DIR && typeof process.getuid === "function") {
    const runtimeDir = `/run/user/${process.getuid()}`;
    if (fs.existsSync(runtimeDir)) {
      process.env.XDG_RUNTIME_DIR = runtimeDir;
    }
  }

  if (!process.env.WAYLAND_DISPLAY && process.env.XDG_RUNTIME_DIR) {
    if (fs.existsSync(`${process.env.XDG_RUNTIME_DIR}/wayland-0`)) {
      process.env.WAYLAND_DISPLAY = "wayland-0";
    }
  }
}

/**
 * Chromium leaves SingletonLock/Socket/Cookie symlinks in the profile when the container is
 * stopped or recreated. Docker changes the hostname on every recreate, so the lock points to a
 * host/pid that no longer exists and the next launch would wrongly report "profile already in
 * use". Remove those symlinks only if the owning Chromium process is verifiably gone; an active
 * Chromium on the same host is never disturbed.
 */
function cleanupStaleProfileLocks(profileDir: string): void {
  const lockPath = path.join(profileDir, "SingletonLock");
  let target: string;
  try {
    target = fs.readlinkSync(lockPath);
  } catch {
    return; // no lock (or not a symlink) – nothing to clean
  }
  const match = /^(.*)-(\d+)$/.exec(target);
  if (!match) {
    return;
  }
  const lockHost = match[1];
  const pid = Number(match[2]);

  let active = false;
  if (lockHost === os.hostname() && Number.isInteger(pid) && pid > 0) {
    try {
      process.kill(pid, 0);
      active = true;
      // Guard against PID reuse: on Linux verify that the process is actually Chromium.
      try {
        const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8");
        if (cmdline !== "" && !/chrom/i.test(cmdline)) {
          active = false;
        }
      } catch {
        // /proc not available – keep the conservative assumption.
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      active = code === "EPERM";
    }
  }

  if (!active) {
    for (const name of ["SingletonLock", "SingletonSocket", "SingletonCookie"]) {
      try {
        fs.rmSync(path.join(profileDir, name), { force: true });
      } catch {
        // Best effort; the browser launch below will surface real errors.
      }
    }
  }
}

const LOGIN_TEXT = /Bitte Benutzername und Passwort|Passwort vergessen\?/i;
const MFA_TEXT =
  /Einmal-?Passwort|Einmalpasswort|Einmal-Code|Authentifizierungscode|Bestätigungscode|Zwei-Faktor|2-Faktor|\bMFA\b/i;

async function readSignals(page: Page): Promise<PageSignals | null> {
  try {
    return await page.evaluate(
      ({ loginTextSource, mfaTextSource }) => {
        const visible = (el: Element): boolean => {
          const htmlEl = el as HTMLElement;
          const style = window.getComputedStyle(htmlEl);
          const rect = htmlEl.getBoundingClientRect();
          return (
            style.display !== "none" &&
            style.visibility !== "hidden" &&
            Number(style.opacity) !== 0 &&
            rect.width > 0 &&
            rect.height > 0
          );
        };

        const inputs = Array.from(document.querySelectorAll("input"));
        const visibleInputs = inputs.filter(visible);
        const hasVisiblePasswordInput = visibleInputs.some((input) => input.type === "password");
        const hasVisibleTextInput = visibleInputs.some(
          (input) => input.type === "text" || input.type === "tel" || input.type === "number" || input.type === "",
        );

        const bodyText = (document.body?.innerText ?? "").slice(0, 20_000);
        const hrefs = Array.from(document.querySelectorAll("a[href]")).map((a) => a.getAttribute("href") ?? "");
        const appMarker =
          hrefs.some((href) => /comp=syb(?!os)/i.test(href) || /comp=syfAuth&s=(logout|abmelden)/i.test(href)) ||
          /Benutzereinstellungen|Abmelden|Portal\s*›|Mein Portal/i.test(bodyText);

        return {
          url: window.location.href,
          title: document.title,
          hasVisiblePasswordInput,
          hasVisibleTextInput,
          loginText: new RegExp(loginTextSource, "i").test(bodyText),
          mfaText: new RegExp(mfaTextSource, "i").test(bodyText),
          appMarker,
        };
      },
      { loginTextSource: LOGIN_TEXT.source, mfaTextSource: MFA_TEXT.source },
    );
  } catch {
    // The page may be navigating right now.
    return null;
  }
}

function classify(signals: PageSignals): AuthState {
  if (signals.hasVisiblePasswordInput || signals.loginText) {
    return "login_required";
  }

  const url = signals.url;
  const stillOnAuthEndpoint = /[?&]comp=syfAuth\b/i.test(url) || /[?&]t=1\b/i.test(url);

  if (signals.mfaText && signals.hasVisibleTextInput && stillOnAuthEndpoint) {
    return "mfa_required";
  }

  const onPersonalList = /[?&]comp=sybPersonal\b/i.test(url) && /[?&]s=PersonalList\b/i.test(url);
  if (!stillOnAuthEndpoint && (onPersonalList || signals.appMarker)) {
    return "authenticated";
  }

  // A navigation to a known syBOS application page with no login/MFA prompt is
  // considered authenticated. The exact post-login markers are refined after
  // the first authorized inspection.
  if (!stillOnAuthEndpoint && /[?&]comp=syb[A-Za-z0-9_]*\b/i.test(url) && !signals.mfaText) {
    return "authenticated";
  }

  if (signals.mfaText && signals.hasVisibleTextInput) {
    return "mfa_required";
  }

  return "unknown";
}

function statusFromState(state: AuthState): AuthStatus {
  const checkedAt = new Date().toISOString();
  switch (state) {
    case "authenticated":
      return { authenticated: true, state, checkedAt, message: "Bei syBOS angemeldet." };
    case "login_required":
      return {
        authenticated: false,
        state,
        checkedAt,
        message: "Anmeldung erforderlich. Bitte sybos_login aufrufen und im geöffneten Browser anmelden.",
      };
    case "mfa_required":
      return {
        authenticated: false,
        state,
        checkedAt,
        message: "MFA-Code erforderlich. Bitte im geöffneten Browser den Code aus der Passwörter-App eingeben.",
      };
    default:
      return {
        authenticated: false,
        state,
        checkedAt,
        message: "Anmeldestatus konnte nicht eindeutig erkannt werden.",
      };
  }
}

export class SybosBrowser {
  private context: BrowserContext | null = null;
  /** true = headless background browser, false = visible window for interactive login. */
  private contextHeadless: boolean | null = null;
  private activePage: Page | null = null;
  private queue: Promise<void> = Promise.resolve();
  private launching: Promise<BrowserContext> | null = null;

  /** Serializes all browser operations so two tool calls cannot navigate at the same time. */
  runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private hasVisibleLoginWindow(): boolean {
    return this.context !== null && this.contextHeadless === false;
  }

  /**
   * Closes the current context (if any) and opens one in the requested mode. Persistent profile
   * cookies survive the switch, so after a visible login the session can continue headless.
   */
  private async openContext(headless: boolean): Promise<BrowserContext> {
    if (this.context) {
      if (this.contextHeadless === headless) {
        return this.context;
      }
      await this.closeContext();
    }

    const launching = this.launch(headless);
    this.launching = launching;
    try {
      const context = await launching;
      this.context = context;
      this.contextHeadless = headless;
      return context;
    } finally {
      this.launching = null;
    }
  }

  /** Existing context, or a new one in the default mode. Used by low-level page helpers. */
  private async ensureAnyContext(): Promise<BrowserContext> {
    if (this.context) {
      return this.context;
    }
    return this.openContext(!BACKGROUND_MODE);
  }

  /**
   * Ensures the automation browser (headless in background mode). A visible login window that
   * currently shows a login/MFA form is left untouched so the user can finish logging in.
   */
  private async ensureAutomationContext(): Promise<BrowserContext> {
    if (!BACKGROUND_MODE) {
      return this.openContext(false);
    }
    if (this.context) {
      if (this.contextHeadless) {
        return this.context;
      }
      const current = await this.readState();
      if (current.state === "login_required" || current.state === "mfa_required") {
        return this.context;
      }
      // An authenticated (or unknown) visible window is no longer needed for automation.
      return this.openContext(true);
    }
    return this.openContext(true);
  }

  private async launch(headless: boolean): Promise<BrowserContext> {
    fs.mkdirSync(PROFILE_DIR, { recursive: true, mode: 0o700 });
    // mkdir's mode is ignored for an existing directory, so make sure it is tight.
    try {
      fs.chmodSync(PROFILE_DIR, 0o700);
    } catch {
      // Best effort; launching will surface a real filesystem error if needed.
    }

    cleanupStaleProfileLocks(PROFILE_DIR);

    if (!fs.existsSync(CHROME_PATH)) {
      throw new Error(
        `Chrome wurde unter ${CHROME_PATH} nicht gefunden. Setze SYBOS_CHROME_PATH auf den richtigen Pfad.`,
      );
    }

    if (!headless) {
      ensureGuiEnvironment();
    }

    let context: BrowserContext;
    try {
      context = await chromium.launchPersistentContext(PROFILE_DIR, {
        executablePath: CHROME_PATH,
        headless,
        viewport: headless ? HEADLESS_VIEWPORT : null,
        locale: "de-AT",
        timezoneId: "Europe/Vienna",
        args: [
          "--disable-dev-shm-usage",
          "--no-first-run",
          "--no-default-browser-check",
          ...(process.env.SYBOS_NO_SANDBOX === "1" ? ["--no-sandbox", "--disable-setuid-sandbox"] : []),
        ],
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (/ProcessSingleton|SingletonLock|profile.*in use|already in use/i.test(detail)) {
        throw new Error(
          "Das syBOS-Browserprofil wird bereits von einem anderen Prozess verwendet. Bitte das offene syBOS-Chrome-Fenster schließen und erneut versuchen.",
        );
      }
      if (!headless && /Missing X server|XServer running|\$DISPLAY/i.test(detail)) {
        throw new Error(
          "Kein GUI-Display für das syBOS-Anmeldefenster verfügbar. Der MCP-Server braucht WSLg mit DISPLAY=:0 (oder eine andere X11-Anzeige).",
        );
      }
      throw error;
    }

    context.setDefaultTimeout(20_000);
    context.setDefaultNavigationTimeout(30_000);

    context.on("page", (page) => {
      if (this.context === context) {
        this.activePage = page;
      }
    });
    context.on("close", () => {
      if (this.context === context) {
        this.context = null;
        this.contextHeadless = null;
        this.activePage = null;
      }
    });

    return context;
  }

  private async closeContext(): Promise<void> {
    const context = this.context;
    this.context = null;
    this.contextHeadless = null;
    this.activePage = null;
    if (context) {
      await context.close().catch(() => undefined);
    }
  }

  private async getPage(): Promise<Page> {
    const context = await this.ensureAnyContext();
    if (this.activePage && !this.activePage.isClosed()) {
      return this.activePage;
    }

    const openPages = context.pages().filter((page) => !page.isClosed());
    const page = openPages.at(-1) ?? (await context.newPage());
    this.activePage = page;
    return page;
  }

  async goto(url: string): Promise<Page> {
    const page = await this.getPage();
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(400);
    return page;
  }

  private isAppUrl(url: string): boolean {
    return /[?&]comp=syb[A-Za-z0-9_]*\b/i.test(url) && !/[?&]comp=syfAuth\b/i.test(url);
  }

  private isPortalUrl(url: string): boolean {
    return /\/portal\.php(?:[?#]|$)/i.test(url) || /[?&]comp=syfPortal\b/i.test(url);
  }

  /**
   * syBOS opens the actual application in a popup window whose window.name is checked by the
   * legacy client code. A plain page.goto() to an application URL would be redirected back to
   * portal.php, so the app window is opened through the "Start-Menü" entry on the portal once and
   * then reused for all further navigation. Runs in the headless background browser unless
   * SYBOS_BROWSER_MODE=visible is set.
   */
  async ensureAppPage(): Promise<Page> {
    const context = await this.ensureAutomationContext();

    const findAppPage = (): Page | null => {
      const pages = context.pages().filter((p) => !p.isClosed());
      return pages.find((p) => this.isAppUrl(p.url())) ?? null;
    };

    const existing = this.activePage && !this.activePage.isClosed() && this.isAppUrl(this.activePage.url())
      ? this.activePage
      : findAppPage();
    if (existing) {
      this.activePage = existing;
      return existing;
    }

    const page = await this.getPage();
    if (!this.isPortalUrl(page.url())) {
      await this.goto(BASE_URL);
      await page.waitForTimeout(800);
    }
    if (this.isAppUrl(page.url())) {
      this.activePage = page;
      return page;
    }

    // Already on portal.php after the login? Some login redirects land on it without the 800 ms
    // settle time; make sure the start widget is present.
    const startEntry = page.getByText("Start-Menü", { exact: true }).first();
    await startEntry.waitFor({ state: "visible", timeout: 10_000 }).catch(async () => {
      await page.goto(BASE_URL, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(1000);
    });

    const popupPromise = context.waitForEvent("page", { timeout: 10_000 }).catch(() => null);
    await page.getByText("Start-Menü", { exact: true }).first().click();
    const popup = await popupPromise;

    const candidate = popup ?? page;
    this.activePage = candidate;
    await candidate.waitForLoadState("domcontentloaded").catch(() => undefined);

    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const current = findAppPage();
      if (current) {
        this.activePage = current;
        await current.waitForLoadState("domcontentloaded").catch(() => undefined);
        return current;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }

    throw new Error("Das syBOS-Anwendungsfenster konnte nicht über das Start-Menü geöffnet werden.");
  }

  async ensureOnPersonalList(): Promise<Page> {
    const page = await this.ensureAppPage();
    if (!/[?&]comp=sybPersonal\b/i.test(page.url()) || !/[?&]s=PersonalList\b/i.test(page.url())) {
      await page.goto(PERSONAL_LIST_URL, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(400);
    }
    this.activePage = page;
    return page;
  }

  private async readState(): Promise<{ state: AuthState; page: Page | null }> {
    const context = await this.ensureAnyContext();
    const pages = context.pages().filter((page) => !page.isClosed());
    const active = this.activePage && !this.activePage.isClosed() ? this.activePage : null;

    // The active window decides first. This prevents a stale portal window from masking an
    // expired session / MFA prompt that is currently shown in the application popup.
    if (active) {
      const signals = await readSignals(active);
      if (signals) {
        const state = classify(signals);
        if (state !== "unknown") {
          return { state, page: active };
        }
      }
    }

    // If the active page is still loading or blank, prefer a pending login/MFA prompt on another
    // window over an authenticated-looking page, because that prompt needs user interaction.
    let pending: { state: AuthState; page: Page } | null = null;
    let authenticated: { state: AuthState; page: Page } | null = null;
    for (const page of pages) {
      if (page === active) {
        continue;
      }
      const signals = await readSignals(page);
      if (!signals) {
        continue;
      }
      const state = classify(signals);
      if (state === "mfa_required") {
        pending = { state, page };
      } else if (state === "login_required" && !pending) {
        pending = { state, page };
      } else if (state === "authenticated" && !authenticated) {
        authenticated = { state, page };
      }
    }

    if (pending) {
      return pending;
    }
    if (authenticated) {
      return authenticated;
    }
    return { state: "unknown", page: active };
  }

  /** Verifies the real server-side session in the headless background browser. */
  private async verifySessionInAutomation(): Promise<AuthStatus> {
    await this.openContext(true);
    const current = await this.readState();
    if (current.state === "login_required" || current.state === "mfa_required") {
      return statusFromState(current.state);
    }

    const page = await this.goto(PERSONAL_LIST_URL);
    await page.waitForTimeout(600);
    const { state } = await this.readState();
    return statusFromState(state);
  }

  /**
   * Called when the user completed login in the visible window. The window is closed immediately
   * (so it stops taking focus) and the session is verified in headless Chrome.
   */
  private async finishInteractiveLogin(): Promise<AuthStatus> {
    if (BACKGROUND_MODE && this.hasVisibleLoginWindow()) {
      await this.closeContext();
      try {
        return await this.verifySessionInAutomation();
      } catch {
        // The login itself was detected; do not turn a transient verification error into a failed login.
        return statusFromState("authenticated");
      }
    }
    return statusFromState("authenticated");
  }

  /**
   * Checks the session without stealing focus: in background mode this runs in headless Chrome.
   * A visible login/MFA window is never navigated away from or closed while the user is typing.
   */
  async checkAuth(): Promise<AuthStatus> {
    return this.runExclusive(async () => {
      if (this.hasVisibleLoginWindow()) {
        const current = await this.readState();
        if (current.state === "login_required" || current.state === "mfa_required") {
          return statusFromState(current.state);
        }
      }

      await this.ensureAutomationContext();
      const current = await this.readState();
      if (current.state === "login_required" || current.state === "mfa_required") {
        return statusFromState(current.state);
      }

      const page = await this.goto(PERSONAL_LIST_URL);
      await page.waitForTimeout(600);
      const { state } = await this.readState();
      return statusFromState(state);
    });
  }

  /**
   * Waits for an already open visible login/MFA window to finish. Without a visible login window
   * there is nothing the user could complete in background mode, so the current state is returned
   * immediately. Once authenticated, the visible window is closed and the state is re-verified
   * headless.
   */
  async waitForAuth(waitSeconds: number): Promise<AuthStatus> {
    const seconds = Math.max(0, Math.min(MAX_LOGIN_WAIT_SECONDS, Math.floor(waitSeconds)));
    return this.runExclusive(async () => {
      if (BACKGROUND_MODE && !this.hasVisibleLoginWindow()) {
        const { state } = await this.readState();
        return statusFromState(state);
      }

      const deadline = Date.now() + seconds * 1000;
      while (true) {
        const { state } = await this.readState();
        if (state === "authenticated") {
          return this.finishInteractiveLogin();
        }
        if (Date.now() >= deadline) {
          return statusFromState(state);
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    });
  }

  /**
   * Opens the syBOS login in the visible browser only if a login is actually required, and waits
   * up to `waitSeconds` for the user to complete password + TOTP. If the stored session is still
   * valid, no window is opened at all. Credentials are never read, typed, or logged.
   */
  async login(waitSeconds: number = DEFAULT_LOGIN_WAIT_SECONDS): Promise<AuthStatus> {
    const seconds = Math.max(0, Math.min(MAX_LOGIN_WAIT_SECONDS, Math.floor(waitSeconds)));
    return this.runExclusive(async () => {
      // Check the stored session first – headless in background mode, so no window pops up
      // when the user is already signed in.
      if (!this.context) {
        await this.openContext(!BACKGROUND_MODE ? false : true);
      }

      let current = await this.readState();
      if (current.state === "authenticated") {
        return this.finishInteractiveLogin();
      }

      // A login is required. Switch to the visible browser (if we are not already in it).
      if (!this.hasVisibleLoginWindow()) {
        await this.openContext(false);
      }

      // Never navigate away from an existing login/MFA form; only open the login form when the
      // visible window is still blank or on an unrecognized page.
      current = await this.readState();
      if (current.state !== "authenticated" && current.state !== "mfa_required" && current.state !== "login_required") {
        await this.goto(BASE_URL);
        await pageSettle(500);
        current = await this.readState();
        if (current.state === "unknown") {
          await this.goto(PERSONAL_LIST_URL);
        }
      }

      const page = await this.getPage();
      await page.bringToFront();

      const deadline = Date.now() + seconds * 1000;
      while (true) {
        const { state } = await this.readState();
        if (state === "authenticated") {
          return this.finishInteractiveLogin();
        }
        if (Date.now() >= deadline) {
          const pending = state === "mfa_required" ? "mfa_required" : state === "login_required" ? "login_required" : "unknown";
          const status = statusFromState(pending);
          status.message = `${status.message} Das Browserfenster bleibt geöffnet; nach Abschluss der Anmeldung erneut den Status prüfen.`;
          return status;
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    });
  }

  /* ------------------------------------------------------------------------ */
  /* Terminal-driven login (headless, credentials passed in memory only)       */
  /* ------------------------------------------------------------------------ */

  private async waitForLoginOutcome(
    step: "login" | "mfa",
    timeoutMs: number,
  ): Promise<{ state: AuthState; page: Page | null; errorText: string | null }> {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const current = await this.readState();
      if (current.state === "unknown") {
        // Navigation in progress or a portal page without a recognized marker. Give the page a
        // moment to settle; the session is verified explicitly afterwards.
        if (Date.now() - started < 2_500) {
          await pageSettle(300);
          continue;
        }
        return { ...current, errorText: null };
      }
      const waiting = step === "login" ? current.state === "login_required" : current.state === "mfa_required";
      if (!waiting) {
        return { ...current, errorText: null };
      }
      if (Date.now() - started > 1_800) {
        const errorText = current.page ? await extractLoginError(current.page) : null;
        if (errorText) {
          return { ...current, errorText };
        }
      }
      await pageSettle(250);
    }
    const current = await this.readState();
    return {
      ...current,
      errorText: current.page ? await extractLoginError(current.page) : null,
    };
  }

  /**
   * Verifies the fresh session directly in the current headless context by opening the personal
   * list. The context stays open afterwards so subsequent syBOS operations can reuse the session
   * immediately (and so session-only cookies are not lost by a premature browser restart).
   */
  private async finalizeTerminalLogin(): Promise<TerminalLoginResult> {
    try {
      const page = await this.goto(PERSONAL_LIST_URL);
      await pageSettle(700);
      const { state } = await this.readState();
      if (state === "authenticated") {
        return {
          authenticated: true,
          state: "authenticated",
          checkedAt: new Date().toISOString(),
          message: "Bei syBOS angemeldet. Die Sitzung wurde im Browserprofil gespeichert.",
        };
      }
      // The context may have landed on a portal without a recognized marker; retry once via root.
      await page.goto(BASE_URL, { waitUntil: "domcontentloaded" }).catch(() => undefined);
      await pageSettle(700);
      const retry = await this.readState();
      if (retry.state === "authenticated") {
        return {
          authenticated: true,
          state: "authenticated",
          checkedAt: new Date().toISOString(),
          message: "Bei syBOS angemeldet. Die Sitzung wurde im Browserprofil gespeichert.",
        };
      }
      await this.closeContext();
      return {
        authenticated: false,
        state: "login_failed",
        checkedAt: new Date().toISOString(),
        message: `Die Anmeldung konnte nicht bestätigt werden (Status: ${retry.state}).`,
      };
    } catch (error) {
      await this.closeContext().catch(() => undefined);
      return {
        authenticated: false,
        state: "login_failed",
        checkedAt: new Date().toISOString(),
        message: `Die Anmeldung konnte nicht überprüft werden: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  private async submitTerminalMfa(page: Page | null, totp?: string): Promise<TerminalLoginResult> {
    if (!totp || totp.trim() === "") {
      return {
        authenticated: false,
        state: "mfa_required",
        checkedAt: new Date().toISOString(),
        message: "MFA-Code erforderlich. Bitte den aktuellen 6-stelligen TOTP-Code eingeben.",
      };
    }
    const code = totp.replace(/\s+/g, "");
    if (!/^\d{6}$/.test(code)) {
      return {
        authenticated: false,
        state: "mfa_required",
        checkedAt: new Date().toISOString(),
        message: "Der MFA-Code muss aus genau 6 Ziffern bestehen.",
      };
    }

    let target = page && !page.isClosed() ? page : (await this.readState()).page;
    if (!target || target.isClosed()) {
      target = await this.getPage();
    }
    if (!(await markOtpInput(target, true))) {
      await this.closeContext();
      return {
        authenticated: false,
        state: "login_failed",
        checkedAt: new Date().toISOString(),
        message: "Das MFA-Eingabefeld konnte nicht gefunden werden.",
      };
    }
    await target.locator(`[${LOGIN_TARGET_ATTR}="otp"]`).first().fill(code);
    await submitLoginForm(target);
    const outcome = await this.waitForLoginOutcome("mfa", 15_000);
    if (outcome.state === "authenticated" || outcome.state === "unknown") {
      return this.finalizeTerminalLogin();
    }
    await this.closeContext();
    return {
      authenticated: false,
      state: "login_failed",
      checkedAt: new Date().toISOString(),
      message: outcome.errorText
        ? `Der MFA-Code wurde nicht akzeptiert: ${outcome.errorText}`
        : "Der MFA-Code wurde nicht akzeptiert oder ist abgelaufen.",
    };
  }

  /**
   * Interactive terminal login without a visible browser window. The caller collects username,
   * password (and, when requested, the current TOTP code) on the command line and passes them in.
   * Nothing is logged or persisted except the regular Chrome profile session cookies.
   *
   * Call first with username + password. If the result is `mfa_required`, call again with `totp`.
   */
  async loginWithCredentials(input: TerminalLoginInput): Promise<TerminalLoginResult> {
    return this.runExclusive(async () => {
      const failed = (message: string, state: TerminalLoginState = "login_failed"): TerminalLoginResult => ({
        authenticated: false,
        state,
        checkedAt: new Date().toISOString(),
        message,
      });

      try {
        await this.openContext(true);
        let current = await this.readState();

        // A fresh credential attempt while an old MFA prompt is still open (e.g. after the user
        // aborted the CLI with Ctrl+C) must restart from the login form instead of reusing it.
        if (current.state === "mfa_required" && input.username && input.password !== undefined) {
          await this.closeContext();
          await this.openContext(true);
          await this.goto(BASE_URL);
          await pageSettle(900);
          current = await this.readState();
        }

        if (current.state === "unknown") {
          await this.goto(BASE_URL);
          await pageSettle(900);
          current = await this.readState();
        }
        if (current.state === "authenticated") {
          return this.finalizeTerminalLogin();
        }
        if (current.state === "mfa_required") {
          return this.submitTerminalMfa(current.page, input.totp);
        }
        if (current.state !== "login_required") {
          await this.closeContext();
          return failed("Die syBOS-Anmeldeseite konnte nicht erkannt werden.", "unknown");
        }
        if (!input.username || input.password === undefined) {
          return failed("Benutzername und Passwort erforderlich.", "login_failed");
        }

        for (let attempt = 0; attempt < 2; attempt += 1) {
          current = await this.readState();
          if (current.state === "authenticated") {
            return this.finalizeTerminalLogin();
          }
          if (current.state === "mfa_required") {
            return this.submitTerminalMfa(current.page, input.totp);
          }
          if (current.state !== "login_required") {
            await pageSettle(500);
            current = await this.readState();
          }
          if (current.state === "authenticated" || current.state === "mfa_required") {
            continue;
          }
          if (current.state !== "login_required") {
            await this.closeContext();
            return failed("Die Anmeldeseite hat sich unerwartet verändert.", "unknown");
          }

          const page = current.page && !current.page.isClosed() ? current.page : await this.getPage();

          if (await markLoginInput(page, "username")) {
            await page.locator(`[${LOGIN_TARGET_ATTR}="username"]`).first().fill(input.username);
            await pageSettle(150);
          }
          if (await markLoginInput(page, "password")) {
            await page.locator(`[${LOGIN_TARGET_ATTR}="password"]`).first().fill(input.password);
          } else if (attempt === 1) {
            await this.closeContext();
            return failed("Das Passwortfeld konnte nicht gefunden werden.");
          }

          // Some deployments show the OTP field on the same page as username and password.
          if (await markOtpInput(page, false)) {
            if (!input.totp) {
              return {
                authenticated: false,
                state: "mfa_required",
                checkedAt: new Date().toISOString(),
                message: "MFA-Code erforderlich. Bitte den aktuellen 6-stelligen TOTP-Code eingeben.",
              };
            }
            const code = input.totp.replace(/\s+/g, "");
            if (!/^\d{6}$/.test(code)) {
              return failed("Der MFA-Code muss aus genau 6 Ziffern bestehen.", "mfa_required");
            }
            await page.locator(`[${LOGIN_TARGET_ATTR}="otp"]`).first().fill(code);
          }

          await submitLoginForm(page);
          const outcome = await this.waitForLoginOutcome("login", 15_000);
          if (outcome.state === "authenticated" || outcome.state === "unknown") {
            return this.finalizeTerminalLogin();
          }
          if (outcome.state === "mfa_required") {
            return this.submitTerminalMfa(outcome.page, input.totp);
          }
          if (outcome.errorText) {
            await this.closeContext();
            return failed(`Anmeldung fehlgeschlagen: ${outcome.errorText}`);
          }
          // Still on a login form without an error: maybe a two-step form (username first). Retry once.
        }

        await this.closeContext();
        return failed("Anmeldung fehlgeschlagen. Bitte Benutzername und Passwort prüfen.");
      } catch (error) {
        await this.closeContext().catch(() => undefined);
        return failed(`Anmeldung fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  }

  /** Aborts a terminal login in progress and releases the browser context. */
  async cancelTerminalLogin(): Promise<void> {
    await this.runExclusive(async () => {
      await this.closeContext();
    });
  }

  /**
   * Captures the current active page for the local live viewer. This does not acquire the
   * operation lock, so the viewer can show what is happening while a tool call is running.
   * A failed capture (e.g. mid-navigation) simply returns null; the viewer retries.
   */
  async captureScreenshot(): Promise<{ data: Buffer; mode: ViewerMode } | null> {
    const context = this.context;
    if (!context) {
      return null;
    }
    const pages = context.pages().filter((page) => !page.isClosed());
    if (pages.length === 0) {
      return null;
    }
    const page =
      this.activePage && !this.activePage.isClosed() && pages.includes(this.activePage)
        ? this.activePage
        : pages[pages.length - 1];

    try {
      const data = await page.screenshot({ type: "jpeg", quality: 72, timeout: 1_500 });
      return {
        data,
        mode: this.contextHeadless ? "headless" : "login-window",
      };
    } catch {
      return null;
    }
  }

  getViewerMode(): ViewerMode {
    if (!this.context) {
      return "inactive";
    }
    return this.contextHeadless ? "headless" : "login-window";
  }

  async close(): Promise<void> {
    await this.closeContext();
  }
}

function pageSettle(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
