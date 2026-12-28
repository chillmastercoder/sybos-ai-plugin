import http from "node:http";
import type { SybosBrowser, ViewerMode } from "./browser.js";
import { VIEWER_ENABLED, VIEWER_HOST, VIEWER_PORT } from "./config.js";

export interface ViewerHandle {
  url: string;
  port: number;
  close: () => Promise<void>;
}

const VIEWER_HTML = `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>syBOS Live-Ansicht</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; background: #0f172a; color: #e2e8f0;
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif;
  }
  header {
    display: flex; align-items: center; gap: 14px; flex-wrap: wrap;
    padding: 12px 18px; background: #111c33; border-bottom: 1px solid #24324d;
    position: sticky; top: 0; z-index: 2;
  }
  h1 { font-size: 16px; margin: 0; font-weight: 600; letter-spacing: .2px; }
  .badge {
    display: inline-flex; align-items: center; gap: 7px; padding: 4px 10px;
    border-radius: 999px; font-size: 12px; background: #1e293b; color: #94a3b8;
    border: 1px solid #334155;
  }
  .badge::before { content: ""; width: 8px; height: 8px; border-radius: 50%; background: #64748b; }
  .badge.headless { color: #86efac; border-color: #166534; background: #052e16; }
  .badge.headless::before { background: #22c55e; box-shadow: 0 0 8px #22c55e; }
  .badge.login-window { color: #fde68a; border-color: #92400e; background: #2a1a05; }
  .badge.login-window::before { background: #f59e0b; box-shadow: 0 0 8px #f59e0b; }
  .spacer { flex: 1; }
  #updated { font-size: 12px; color: #94a3b8; font-variant-numeric: tabular-nums; }
  main { padding: 18px; max-width: 1700px; margin: 0 auto; }
  .stage {
    position: relative; background: #020617; border: 1px solid #24324d; border-radius: 10px;
    min-height: 320px; display: flex; align-items: center; justify-content: center;
    overflow: hidden; box-shadow: 0 12px 40px rgba(0,0,0,.35);
  }
  #frame { display: none; width: 100%; height: auto; }
  #placeholder {
    display: flex; align-items: center; justify-content: center; text-align: center;
    padding: 60px 24px; color: #94a3b8; font-size: 14px; line-height: 1.5; max-width: 620px;
  }
  footer { margin-top: 10px; color: #64748b; font-size: 12px; line-height: 1.5; }
  code { color: #cbd5e1; }
</style>
</head>
<body>
<header>
  <h1>syBOS Live-Ansicht</h1>
  <span class="badge" id="badge"><span id="badgeText">Warte auf Aktivität</span></span>
  <span class="spacer"></span>
  <span id="updated"></span>
</header>
<main>
  <div class="stage">
    <img id="frame" alt="Aktuelle syBOS-Ansicht">
    <div id="placeholder">Noch keine Aufnahme. Sobald ein syBOS-Werkzeug ausgeführt wird, erscheint hier die aktuelle Browseransicht.</div>
  </div>
  <footer>
    Reine Zuschau-Ansicht der automatisierten Browseraktion (ca. alle 0,7 s aktualisiert). Es wird kein Fenster geöffnet und kein Fokus genommen.
    Das Anmeldefenster für Passwort und TOTP erscheint weiterhin separat, damit du den Code selbst eingeben kannst.
  </footer>
</main>
<script>
(function () {
  var img = document.getElementById('frame');
  var placeholder = document.getElementById('placeholder');
  var badge = document.getElementById('badge');
  var badgeText = document.getElementById('badgeText');
  var updated = document.getElementById('updated');
  var currentUrl = null;
  var lastOk = 0;

  function setMode(mode) {
    badge.className = 'badge ' + (mode || 'idle');
    if (mode === 'headless') {
      badgeText.textContent = 'Hintergrund-Chrome';
    } else if (mode === 'login-window') {
      badgeText.textContent = 'Anmeldefenster';
    } else {
      badgeText.textContent = 'Warte auf Aktivität';
    }
  }

  function showPlaceholder(text) {
    placeholder.textContent = text;
    placeholder.style.display = 'flex';
    img.style.display = 'none';
  }

  function refresh() {
    fetch('/frame.jpg?t=' + Date.now(), { cache: 'no-store' })
      .then(function (response) {
        setMode(response.headers.get('X-Sybos-Mode') || 'idle');
        if (response.status !== 200) {
          throw new Error('Kein Bild');
        }
        return response.blob();
      })
      .then(function (blob) {
        if (currentUrl) {
          URL.revokeObjectURL(currentUrl);
        }
        currentUrl = URL.createObjectURL(blob);
        img.src = currentUrl;
        img.style.display = 'block';
        placeholder.style.display = 'none';
        lastOk = Date.now();
        updated.textContent = 'Aktualisiert ' + new Date().toLocaleTimeString('de-AT');
      })
      .catch(function () {
        if (Date.now() - lastOk > 3500) {
          showPlaceholder('Keine aktive Browser-Sitzung. Sobald ein syBOS-Werkzeug ausgeführt wird, erscheint hier die Ansicht.');
          updated.textContent = '';
        }
      })
      .then(function () {
        setTimeout(refresh, 650);
      });
  }

  refresh();
})();
</script>
</body>
</html>`;

interface Frame {
  data: Buffer;
  mode: ViewerMode;
  at: number;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Starts the local live viewer on 127.0.0.1. Screenshots are captured on demand while at least
 * one viewer tab is polling; when nobody is watching, the viewer costs nothing.
 */
export async function startViewer(browser: SybosBrowser): Promise<ViewerHandle | null> {
  if (!VIEWER_ENABLED) {
    return null;
  }

  let lastFrame: Frame | null = null;
  let inFlight: Promise<Frame | null> | null = null;

  const getFrame = (): Promise<Frame | null> => {
    if (lastFrame && Date.now() - lastFrame.at < 350) {
      return Promise.resolve(lastFrame);
    }
    if (inFlight) {
      return inFlight;
    }
    inFlight = browser
      .captureScreenshot()
      .then((frame) => {
        if (frame) {
          lastFrame = { ...frame, at: Date.now() };
          return lastFrame;
        }
        return null;
      })
      .catch(() => null)
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  };

  const server = http.createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { Allow: "GET, HEAD" });
        res.end();
        return;
      }

      if (url.pathname === "/" || url.pathname === "/index.html") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(req.method === "HEAD" ? undefined : VIEWER_HTML);
        return;
      }

      if (url.pathname === "/frame.jpg") {
        const mode = browser.getViewerMode();
        const frame = mode === "inactive" ? null : await getFrame();
        if (!frame) {
          res.writeHead(204, {
            "Cache-Control": "no-store",
            "X-Sybos-Mode": mode,
          });
          res.end();
          return;
        }
        res.writeHead(200, {
          "Content-Type": "image/jpeg",
          "Content-Length": frame.data.length,
          "Cache-Control": "no-store, max-age=0",
          "X-Content-Type-Options": "nosniff",
          "X-Sybos-Mode": frame.mode,
        });
        res.end(req.method === "HEAD" ? undefined : frame.data);
        return;
      }

      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Nicht gefunden");
    })().catch(() => {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      }
      res.end();
    });
  });

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const result = await new Promise<{ server?: http.Server; code?: string }>((resolve) => {
      const onError = (error: NodeJS.ErrnoException): void => {
        resolve({ code: error.code });
      };
      server.once("error", onError);
      server.listen(VIEWER_PORT, VIEWER_HOST, () => {
        server.off("error", onError);
        resolve({ server });
      });
    });

    if (result.server) {
      const displayHost = VIEWER_HOST === "0.0.0.0" || VIEWER_HOST === "::" ? "localhost" : VIEWER_HOST;
      return {
        url: `http://${displayHost}:${VIEWER_PORT}/`,
        port: VIEWER_PORT,
        close: () =>
          new Promise<void>((resolve) => {
            result.server?.close(() => resolve());
            result.server?.closeAllConnections?.();
          }),
      };
    }

    if (result.code !== "EADDRINUSE") {
      break;
    }
    await wait(400);
  }

  return null;
}
