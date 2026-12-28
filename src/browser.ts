import fs from "node:fs";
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
        args: ["--disable-dev-shm-usage", "--no-first-run", "--no-default-browser-check"],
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
