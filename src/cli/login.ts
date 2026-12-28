import { DEFAULT_LOGIN_WAIT_SECONDS, MAX_LOGIN_WAIT_SECONDS, PROFILE_DIR } from "../config.js";
import { SybosBrowser } from "../browser.js";

const totalSecondsArg = process.argv.find((arg) => arg.startsWith("--timeout="));
const totalSeconds = Math.max(30, Number(totalSecondsArg?.split("=")[1] ?? 600));

const browser = new SybosBrowser();

async function main(): Promise<void> {
  console.log("syBOS: Chrome wird geöffnet. Bitte im Browser mit Benutzername, Passwort und TOTP anmelden.");
  console.log(`Browserprofil: ${PROFILE_DIR}`);
  console.log("Passwort und Einmalcode werden nicht ausgelesen, gespeichert oder protokolliert.");

  const deadline = Date.now() + totalSeconds * 1000;
  let first = true;
  while (Date.now() < deadline) {
    const remaining = Math.ceil((deadline - Date.now()) / 1000);
    const wait = first ? MAX_LOGIN_WAIT_SECONDS : Math.min(DEFAULT_LOGIN_WAIT_SECONDS, remaining);
    first = false;
    const status = await browser.login(wait);
    if (status.authenticated) {
      console.log(`Angemeldet (${status.checkedAt}). Die Sitzung wurde im Browserprofil gespeichert.`);
      await browser.close();
      return;
    }
    console.log(`Noch nicht angemeldet (${status.state}). Warte weiter auf die Anmeldung im Browser ...`);
  }

  console.error("Zeitüberschreitung: Die Anmeldung wurde nicht abgeschlossen.");
  await browser.close();
  process.exitCode = 1;
}

main().catch(async (error) => {
  console.error(error instanceof Error ? error.message : String(error));
  await browser.close().catch(() => undefined);
  process.exitCode = 1;
});
