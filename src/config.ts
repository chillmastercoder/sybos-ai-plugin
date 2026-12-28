import os from "node:os";
import path from "node:path";

export const BASE_URL = (process.env.SYBOS_BASE_URL ?? "https://sybos.ooelfv.at/").replace(/\/?$/, "/");
export const PERSONAL_LIST_URL = new URL("index.php?comp=sybPersonal&s=PersonalList", BASE_URL).toString();

export const PROFILE_DIR =
  process.env.SYBOS_PROFILE_DIR ?? path.join(os.homedir(), ".local", "share", "sybos-mcp", "chrome-profile");

export const CHROME_PATH = process.env.SYBOS_CHROME_PATH ?? "/usr/bin/google-chrome";

/** How long interactive tools wait for the user before returning a pending status. */
export const DEFAULT_LOGIN_WAIT_SECONDS = 25;
export const MAX_LOGIN_WAIT_SECONDS = 55;

export const MAX_TABLE_PAGES = 100;

/**
 * Local live viewer: shows a screenshot stream of the automated browser in a normal browser tab
 * without ever opening or focusing an automation window.
 */
export const VIEWER_ENABLED = process.env.SYBOS_VIEWER !== "0";
export const VIEWER_HOST = process.env.SYBOS_VIEWER_HOST ?? "127.0.0.1";
const requestedViewerPort = Number(process.env.SYBOS_VIEWER_PORT ?? "3847");
export const VIEWER_PORT =
  Number.isInteger(requestedViewerPort) && requestedViewerPort > 0 && requestedViewerPort < 65536
    ? requestedViewerPort
    : 3847;
