# sybos-mcp

Lokaler MCP-Server für das syBOS-Portal der OÖ Feuerwehren (`https://sybos.ooelfv.at/`). Er liest Personal-, Veranstaltungs-, Material- und Tätigkeitsdaten und kann – nach ausdrücklicher Sammlung aller Angaben durch den KI-Assistenten – Veranstaltungen inklusive Teilnehmern sowie Tätigkeiten anlegen.

> **Inoffizielles Projekt:** Kein Produkt von SOLARYS oder dem OÖ Landes-Feuerwehrverband. Die Nutzung erfolgt auf eigenes Risiko; Oberfläche und Berechtigungen von syBOS können sich ändern.

> **Bibliotheksnutzung:** Zusätzlich zum MCP-Server exportiert dieses Paket seine Browser- und syBOS-Funktionen als Bibliothek (`exports` in `package.json`). `SybosBrowser.loginWithCredentials()` ermöglicht die komplette Anmeldung inklusive TOTP über die Kommandozeile: Chrome läuft dabei headless, Benutzername/Passwort/TOTP werden nur im Speicher gehalten und die Sitzung wird wie gewohnt im persistenten Chrome-Profil gespeichert. Die MCP-Werkzeuge und das sichtbare Login-Fenster bleiben unverändert nutzbar.

Der Server steuert Google Chrome über Playwright. Automatisierte Aufrufe laufen standardmäßig in einem **unsichtbaren Hintergrund-Chrome (headless)**, damit keine Fenster den Fokus nehmen, der Cursor springt oder die Maus wegbewegt wird. Nur wenn eine Anmeldung nötig ist, öffnet sich ein sichtbares Chrome-Fenster für Passwort und TOTP; danach schließt es sich wieder. Wer trotzdem zusehen möchte, öffnet im normalen Browser die lokale **Live-Ansicht** unter `http://localhost:3847/` – ein Screenshot-Stream ohne Fokusklau. Benutzername, Passwort und der 6-stellige TOTP-Code aus einer Authenticator-App werden **immer vom Benutzer direkt im Browser** eingegeben. Der MCP-Server liest, speichert oder protokolliert diese Zugangsdaten nicht.

## Schnellstart

```bash
git clone https://github.com/chillmastercoder/sybos-ai-plugin.git
cd sybos-ai-plugin
npm ci
npm run build
```

1. OpenCode im Projektordner starten – die beiliegende `opencode.json` bindet den MCP-Server automatisch als `sybos` ein.
2. Andere MCP-Clients: Server als lokalen stdio-Prozess `node /ABSOLUTER/PFAD/sybos-ai-plugin/dist/index.js` mit Arbeitsverzeichnis `sybos-ai-plugin` starten (siehe [Andere MCP-Clients](#andere-mcp-clients)).
3. Im Chat z. B. fragen: „Prüfe, ob du bei syBOS angemeldet bist.“ Bei `login_required` den Assistenten `sybos_login` aufrufen lassen und im kurz geöffneten Chrome-Fenster Benutzername, Passwort und TOTP-Code eingeben.
4. Optional die Live-Ansicht `http://localhost:3847/` im normalen Browser öffnen, um die automatisierten Schritte zu beobachten.

Voraussetzungen: Node.js ≥ 22, Google Chrome und für das Anmeldefenster ein GUI-Display (unter WSL2 mit WSLg). Details unter [Voraussetzungen](#voraussetzungen) und [Einrichtung](#einrichtung).

## Funktionsumfang

| MCP-Werkzeug | Art | Zweck |
|---|---|---|
| `sybos_auth_status` | lesen | Prüft, ob die gespeicherte Sitzung noch angemeldet ist. Optional mit `wait_seconds` (0–55) auf eine laufende Anmeldung warten. |
| `sybos_login` | Anmeldung | Prüft zuerst die Sitzung im Hintergrund. Nur wenn eine Anmeldung nötig ist, öffnet sich ein sichtbares Chrome-Fenster; wartet standardmäßig 25 s (maximal 55 s) auf die Anmeldung und schließt das Fenster danach wieder. |
| `sybos_person_list` | lesen | Liest die PersonalList seitenweise über die vorhandene „weiter“-Navigation und liefert Spalten, Zeilen und Metadaten als JSON. |
| `sybos_person_get` | lesen | Liest die Detaildaten einer einzelnen Person inklusive der Registerkarten (Stammdaten, persönliche Daten, Gruppen, Personalstand, Leistungen usw.). |
| `sybos_event_list` | lesen | Sucht Veranstaltungen nach Jahr, optional Fachbereich, Vorlage, Status, Bearbeitungsstatus, Zeitraum und Suchbegriff; liefert eventId und Kerndaten. |
| `sybos_event_get` | lesen | Liest eine Veranstaltung im Detail (Stammdaten, Teilnehmer, Material, Dokumente, Räume). |
| `sybos_material_list` | lesen | Liest die Materialstammdaten (WartikelList) über alle oder ausgewählte WATcode-Kategorien (Fahrzeuge, Gerät, Atemschutz usw.). |
| `sybos_taetigkeit_options` | lesen | Liefert die verfügbaren Tätigkeitsgruppen und Fahrzeuge (IDs und Namen) für die Auswahl durch den Benutzer. |
| `sybos_taetigkeit_list` | lesen | Sucht Tätigkeiten nach Jahr, optional Tätigkeitsgruppe, Person, Umfang und Suchbegriff; liefert activityId und Kerndaten. |
| `sybos_taetigkeit_get` | lesen | Liest eine einzelne Tätigkeit im Detail (Person, Dienststelle, Zeitraum, Dauer, Gruppe, Fahrzeug inkl. Anzahl [km], Bemerkung). |
| `sybos_event_options` | lesen | Liefert Fachbereiche und Veranstaltungs-Vorlagen (IDs und Namen) für die Auswahl durch den Benutzer. |
| `sybos_event_create` | **schreiben** | Legt eine Veranstaltung an, setzt Status „durchgeführt“ und fügt Teilnehmer sowie optional Material hinzu. |
| `sybos_event_add_participants` | **schreiben** | Fügt einer bestehenden Veranstaltung weitere Teilnehmer hinzu (z. B. zum Nachholen oder Ergänzen). |
| `sybos_event_add_material` | **schreiben** | Fügt einer bestehenden Veranstaltung Material hinzu (ID oder exakte Bezeichnung + Menge). |
| `sybos_taetigkeit_create` | **schreiben** | Legt eine Tätigkeit für eine oder mehrere Personen an; ohne Personenangabe wird eine eigene Tätigkeit für den angemeldeten Benutzer angelegt (Tätigkeitsgruppe, Zeitraum, optional Fahrzeug inkl. Anzahl [km] und Bemerkung). |

Die schreibenden Werkzeuge sind auf die Veranstaltungsanlage, das Hinzufügen von Teilnehmern und Material sowie die Tätigkeitsanlage begrenzt. Es gibt keine generische Klick-/JavaScript-Steuerung und keine Werkzeuge zum Ändern oder Löschen von Personen, Veranstaltungen oder Tätigkeiten.

## Voraussetzungen

- **Linux oder WSL2 mit WSLg** (getestet); für das sichtbare Anmeldefenster wird ein GUI-Display benötigt. Der Hintergrundbetrieb (headless Chrome) funktioniert auch ohne sichtbares Display, nur die interaktive Anmeldung braucht WSLg/X11.
- **Node.js ≥ 22** und npm (im WSL-Linux installiert, nicht nur unter Windows).
- **Google Chrome** im Linux/WSL unter `/usr/bin/google-chrome`. Playwright lädt keinen eigenen Browser herunter, sondern steuert diesen System-Chrome. Abweichender Pfad: Umgebungsvariable `SYBOS_CHROME_PATH`.
- Für die optionale Live-Ansicht genügt ein normaler Browser (auf Windows z. B. `http://localhost:3847/`).
- Ein gültiger, autorisierter syBOS-Zugang mit MFA (OATH-TOTP, 6 Ziffern, 30 Sekunden).

Der Server ergänzt fehlende WSLg-Displayvariablen (`DISPLAY=:0`, `WAYLAND_DISPLAY=wayland-0`, `XDG_RUNTIME_DIR`), falls ein MCP-Client ihn mit reduzierter Umgebung startet.

Getestet wurde ausschließlich das Portal `https://sybos.ooelfv.at/` (OÖ LFV, Stand Dezember 2026). Andere syBOS-Instanzen oder spätere Portalversionen können abweichende Formulare und Feldnamen verwenden.

## Einrichtung

```bash
git clone https://github.com/chillmastercoder/sybos-ai-plugin.git
cd sybos-ai-plugin
npm ci          # oder: npm install
npm run build
```

Die Projektkonfiguration `opencode.json` bindet den Server als lokalen MCP-Server `sybos` ein. OpenCode lädt die Konfiguration automatisch. Der Server startet Chrome erst beim ersten Werkzeugaufruf – im Hintergrundmodus unsichtbar – und stellt dann auch die Live-Ansicht auf `http://localhost:3847/` bereit.

### Andere MCP-Clients

Der Server spricht MCP über **stdio**. In jedem MCP-Client muss er als lokaler Prozess gestartet werden:

```text
command: node
args:    ["/ABSOLUTER/PFAD/sybos-ai-plugin/dist/index.js"]
cwd:     /ABSOLUTER/PFAD/sybos-ai-plugin
```

Beispiel für Clients mit `mcpServers`-Konfiguration (z. B. Claude Desktop):

```json
{
  "mcpServers": {
    "sybos": {
      "command": "node",
      "args": ["/ABSOLUTER/PFAD/sybos-ai-plugin/dist/index.js"],
      "cwd": "/ABSOLUTER/PFAD/sybos-ai-plugin"
    }
  }
}
```

Die Konfigurationsdatei und das genaue Schema unterscheiden sich je nach Client. Wichtig:

- Der Pfad muss absolut sein und auf das gebaute `dist/index.js` zeigen.
- Das Arbeitsverzeichnis sollte der Projektordner sein.
- Tool-Aufrufe können einige Sekunden bis etwa eine Minute dauern (z. B. Veranstaltung mit Teilnehmern). Ein Tool-Timeout von mindestens 2–5 Minuten ist empfehlenswert; `opencode.json` setzt 50 Minuten.
- Es werden keine API-Schlüssel oder Zugangsdaten als Umgebungsvariablen benötigt.

Optional kann die Anmeldung auch vorab im Terminal erfolgen:

```bash
npm run login
```

Das öffnet Chrome, wartet bis zu 15 Minuten auf die Anmeldung und speichert die Sitzung im Browserprofil. Diesen Weg nur nutzen, solange kein syBOS-Chrome-Fenster des MCP-Servers geöffnet ist; im normalen Betrieb ist `sybos_login` der richtige Weg.

## Anmeldung und 2FA

1. Werkzeug `sybos_login` aufrufen. Der Server prüft die gespeicherte Sitzung zuerst unsichtbar im Hintergrund-Chrome.
2. Ist die Sitzung noch gültig, wird **kein Fenster geöffnet** und sofort `authenticated: true` gemeldet.
3. Ist eine Anmeldung nötig, öffnet sich ein sichtbares Chrome-Fenster. Dort mit Benutzername und Passwort anmelden und den aktuellen 6-stelligen TOTP-Code aus der Authenticator-App eingeben (z. B. Apple Passwörter, Google Authenticator oder Microsoft Authenticator).
4. Sobald die Anmeldung erkannt ist, schließt der Server das sichtbare Fenster und prüft die Sitzung im Hintergrund-Chrome. Alle weiteren Werkzeuge laufen wieder unsichtbar.
5. Wird das Anmeldefenster nicht innerhalb der Wartezeit abgeschlossen, bleibt es offen. `sybos_auth_status` mit `wait_seconds` wartet auf den Abschluss und schließt es danach automatisch.
6. Bei abgelaufener Sitzung liefern andere Werkzeuge `login_required` oder `mfa_required`. Dann erneut `sybos_login` aufrufen.

Die MFA von syBOS ist ein **OATH-TOTP** (6 Ziffern, 30 Sekunden). Der Server erzeugt keine Codes und greift nicht auf iCloud oder die Passwörter-App zu. Der Code wird ausschließlich im Anmeldefenster eingegeben und nicht gespeichert oder protokolliert.

### Hintergrundmodus und Fokus

- Standardmäßig (`SYBOS_BROWSER_MODE` nicht gesetzt) laufen alle automatisierten Lesezugriffe, die Veranstaltungs- und Tätigkeitsanlage sowie das Hinzufügen von Teilnehmern in **headless Chrome** ohne sichtbares Fenster. Dadurch bleiben Maus, Tastatur und Fensterfokus beim Arbeiten am PC ungestört.
- Das sichtbare Chrome-Fenster erscheint nur für die interaktive Anmeldung (Passwort + TOTP) und wird nach erfolgreicher Anmeldung sofort geschlossen.
- Das Browserprofil ist dasselbe; die Sitzungs-Cookies bleiben beim Wechsel zwischen sichtbarem Anmeldefenster und Hintergrund-Chrome erhalten.
- Mit `SYBOS_BROWSER_MODE=visible` lässt sich das alte Verhalten aktivieren (ein dauerhaft sichtbares Chrome-Fenster für alle Aufrufe, z. B. zur Fehlersuche).

### Live-Ansicht (zuschauen ohne Fokusklau)

Der MCP-Server startet automatisch eine kleine lokale Weboberfläche:

```text
http://localhost:3847/
```

- Einfach im normalen Browser (z. B. auf einem zweiten Monitor oder als schmaler Tab) öffnen. Die Seite zeigt die aktuelle automatisierte Browseraktion als Screenshot-Stream, etwa alle 0,7 Sekunden aktualisiert.
- Die Ansicht öffnet **kein Fenster**, bewegt keinen Cursor und nimmt keinen Fokus. Sie ist rein passiv (zuschauen, nicht klicken).
- Der Status oben zeigt „Hintergrund-Chrome“, „Anmeldefenster“ (während der Passwort-/TOTP-Eingabe) oder „Warte auf Aktivität“.
- Screenshots werden nur erzeugt, solange die Live-Ansicht tatsächlich geöffnet ist und abruft; ohne Zuschauer entsteht kein Aufwand.
- Der Server bindet standardmäßig nur an `127.0.0.1`. Zugriff von Windows aus erfolgt über `http://localhost:3847/` (WSL-Localhost-Weiterleitung). Falls das nicht funktioniert, kann `SYBOS_VIEWER_HOST=0.0.0.0` gesetzt werden (dann ist die Ansicht im lokalen Netz erreichbar – Vorsicht, sie zeigt personenbezogene Daten).
- Deaktivieren: `SYBOS_VIEWER=0`. Anderer Port: `SYBOS_VIEWER_PORT=...`.
- Die Live-Ansicht ist nicht interaktiv. Für eine echte, bedienbare Chrome-Oberfläche ohne Fokusklau auf dem Hauptdesktop wäre eine isolierte virtuelle Anzeige (z. B. Xvfb + VNC/noVNC) nötig; für die Anmeldung bleibt das kurze sichtbare Anmeldefenster der einfachste Weg.

Das Browserprofil liegt unter:

```text
~/.local/share/sybos-mcp/chrome-profile
```

Es enthält die gültigen Sitzungs-Cookies und ist damit vertraulich. Das Verzeichnis wird mit Rechten `0700` angelegt. Nicht in Git, Backups oder Container-Images übernehmen. Das Profil wird ausschließlich von diesem MCP-Server verwendet; ein parallel geöffnetes Chrome mit demselben Profil führt zu einer entsprechenden Fehlermeldung.

Es gibt keine automatische TOTP-Erzeugung und keinen Zugriff auf die Passwörter-App oder iCloud. Die MFA bleibt vollständig beim Benutzer.

## Beispiele für Anfragen im Chat

- „Prüfe, ob du bei syBOS angemeldet bist.“
- „Lies die PersonalList inklusive ausgeblendeter Spalten.“
- „Gib mir die Stammdaten der Person mit syBOS-ID 98765.“ – `98765` ist eine Beispiel-ID; die echte ID steht im Feld `syBosId` aus `sybos_person_list`.
- „Suche Veranstaltungen aus 2025 mit der Vorlage Vollversammlung.“
- „Lies die Details der Veranstaltung 1234567 inklusive Teilnehmer und Material.“
- „Liste alle Materialien auf.“ oder „Welche Materialien gibt es in der Kategorie Atemschutz?“
- „Liste die Tätigkeiten 2025 von Max Mustermann auf.“ oder „Lies die Tätigkeit 1234567 im Detail.“
- „Lege eine Veranstaltung an: …“ – der Assistent fragt zuerst nach Fachbereich und Vorlage, danach nach Beginn, Ende, Bezeichnung, Ort, Inhalt und Teilnehmern. Erst wenn alles vorliegt, wird gespeichert.
- „Lege eine Tätigkeit an: …“ – der Assistent fragt zuerst nach der Tätigkeitsgruppe, danach nach Beginn und Ende. Ohne Personenangabe wird eine eigene Tätigkeit für den angemeldeten Benutzer angelegt. Fahrzeug und Bemerkung werden nur berücksichtigt, wenn sie genannt werden; bei einem Fahrzeug fragt der Assistent zusätzlich nach der Anzahl [km].

## PersonalList

`sybos_person_list` navigiert zuerst explizit auf `from=0`. Das ist nötig, weil syBOS sich den Listen-Offset in der PHP-Session merkt und ein Aufruf ohne `from` sonst auf der zuletzt betrachteten Seite landen kann.

Unterstützte Optionen:

| Option | Bedeutung |
|---|---|
| `page` | Ab dieser Seite lesen (1-basiert). Standard: 1. |
| `max_pages` | Maximale Anzahl Seiten ab `page` (Standard: alle, maximal 100). |
| `include_hidden` | Auch ausgeblendete Spalten lesen. Standard: `false`. |

Standardmäßig werden nur die sichtbaren Spalten geliefert:

`status`, `name`, `geburtsdatum`, `dienststelle`, `bezeichnung`, `von`, `bis`, `syBosId`

Mit `include_hidden: true` kommen hinzu:

`kurzbezeichnung`, `mitgliedsnummer`, `zugriff`, `geburtsname`, `strasse`, `dienstgrad`

Das Ergebnis enthält unter anderem:

```json
{
  "ok": true,
  "complete": true,
  "total": 108,
  "fromPage": 1,
  "toPage": 4,
  "pagesRead": 4,
  "hasMore": false,
  "columns": [{ "key": "name", "label": "Suchbegriff", "visible": true }],
  "rows": []
}
```

`complete: true` bedeutet: alle Seiten ab Seite 1 bis zum Listenende wurden gelesen. Bei `page > 1` oder `max_pages` ist `complete` bewusst `false`, und `note` erklärt die Einschränkung.

Die Liste ist ein ExtJS-3-Grid. Der Parser liest die Spalten über die stabilen CSS-Klassen `x-grid3-td-<feld>` und die Überschriften aus der Kopfzeile. Statuswerte werden aus den Symbol-Alternativtexten gelesen. Unbekannte neue Spalten werden als `col_<feld>` durchgereicht, statt still zu verschwinden.

## Personendetails

`sybos_person_get` liest eine einzelne Person über die syBOS-Seite `PersonalAdd` („Adresse (Personal) bearbeiten“) und öffnet dort die Registerkarten. Die Seite wird ausschließlich per GET geladen und gelesen; Speichern, Löschen oder Hinzufügen wird nie ausgelöst.

| Option | Bedeutung |
|---|---|
| `sybos_id` | syBOS-ID der Person, z. B. das Feld `syBosId` aus `sybos_person_list`. |
| `sections` | Optional: Liste der zu lesenden Bereiche. Ohne Angabe werden alle Bereiche gelesen. |

Verfügbare Bereiche (`sections`):

| Bereich | Inhalt (Auszug) |
|---|---|
| `stammdaten` | Anrede, Titel, Name, Adresse, E-Mail, Telefon, Mobil, Erwerbsstand, Beruf |
| `persoenlicheDaten` | Steuernummer, Sozialversicherungsnummer, Versicherung, syBOS-ID, Mitgliedsnummer, Ausweis-UID, Geburtsdaten, Staatsbürgerschaft, Bankdaten, Führerscheine, Fremdsprachen, Familienstand, Kinder, Qualifikationen, Bemerkung, Änderungs-/Erstellungsinfo |
| `weitereDaten` | Zusätzliche Attribute (z. B. Dienstausweis) mit Bezeichnung, Inhalt und Vergabe-Ebenen |
| `allgemeineGruppen` | Allgemeine Gruppenzuordnungen (z. B. Behörden, BOS, Gemeinden) mit Typ, Bezeichnung, Dienststelle, von/bis, Dauer, Bemerkung, Beendigungsgrund, Punkte |
| `eigeneGruppen` | Eigene Gruppenzuordnungen der Feuerwehr |
| `personalstand` | Mitgliedschaften, Dienstgrade, Auszeichnungen, Einheiten, Prüfungen und Ähnliches |
| `beziehungenFirmen` | Beziehung/Firma mit Funktion, Bemerkung und von |
| `dokumente` | Dokumentenliste mit Bezeichnung, Bereich, Dateiname, Datum, Größe, Dateityp und Vergabe-Ebene (keine Dateiinhalte/Downloads) |
| `zugriff` | Dienststellen, für die Zugriff auf die Person besteht |
| `leistungen` | Dienst, Einsatz, Lehrgang, Veranstaltung, Tätigkeit usw. mit von/bis, Dauer, Typ, Dienststelle, Bezeichnung, Art/Funktion, Ort, Punkte, Atemschutzzeit, Luftverbrauch |
| `ausstattung` | Persönliche Ausstattung/Lagerstand |
| `laufzettel` | Laufzettel mit Abschluss, Statusänderungen und Status |
| `angehoerige` | Angehörige mit Beziehung, Bemerkung und von |
| `alarmierungsziele` | Alarmierungsziele mit Bezeichnung, Typ, Feld und Dienststelle |

Ergebnisstruktur (gekürzt):

```json
{
  "ok": true,
  "syBosId": "98765",
  "name": "Vorname Nachname",
  "readAt": "2026-12-28T...",
  "sourceUrl": "https://sybos.ooelfv.at/index.php?comp=sybPersonal&s=PersonalAdd&id=98765&edit=1&idParent=0",
  "includedSections": ["stammdaten", "personalstand"],
  "data": {
    "stammdaten": { "anrede": "Herr", "vorname": "…", "zuname": "…" },
    "personalstand": {
      "total": 11,
      "complete": true,
      "hasMore": false,
      "pagesRead": 1,
      "columns": [{ "key": "typ", "label": "Typ", "visible": true }],
      "rows": [{ "status": "aktiv", "typ": "Auszeichnungen", "bezeichnung": "…" }]
    }
  }
}
```

Hinweise:

- `stammdaten` und `persoenlicheDaten` enthalten feste Schlüssel; nicht gesetzte Felder sind `null` bzw. `[]`.
- Die Listenbereiche liefern `{ total, complete, hasMore, pagesRead, columns, rows }`. Leere Felder werden je Zeile weggelassen; `columns` dokumentiert alle verfügbaren Spalten inklusive `visible`.
- Tabellen werden seitenweise über die „weiter“-Navigation im jeweiligen Tab-Frame gelesen, bis zu 20 Seiten pro Bereich. Wird das Limit erreicht, ist `complete: false`, `hasMore: true` und `warnings` enthält einen Hinweis.
- Unbekannte neue Spalten werden mit sprechendem Schlüssel (`col_…`) übernommen, statt still zu verschwinden.
- Existiert die Person nicht oder fehlt die Berechtigung, kommt `ok: false`, `error: "not_found_or_no_permission"`.
- **Standardmäßig werden alle Bereiche inklusive sensibler Felder gelesen.** Für gezielte Fragen nur die nötigen `sections` angeben, z. B. `["stammdaten"]` oder `["personalstand", "leistungen"]`.
- Es werden keine Dokumente heruntergeladen und keine Schaltflächen zum Hinzufügen, Ändern oder Löschen betätigt.

## Veranstaltungen lesen

Für „ähnliche Veranstaltungen“ zuerst suchen, dann Kandidaten im Detail lesen:

1. `sybos_event_list` mit Filtern aufrufen (z. B. Jahr, Fachbereich, Vorlage, Suchbegriff).
2. Passende `eventId` auswählen.
3. `sybos_event_get` mit dieser `eventId` und optional `sections` aufrufen.
4. Die gewünschten Werte (mit neuen Terminen) an `sybos_event_create` übergeben.

### `sybos_event_list`

Die syBOS-Veranstaltungsliste ist standardmäßig auf das aktuelle Jahr und einen Zeitraum bis zum Jahresende begrenzt. Das Werkzeug setzt die Filter deshalb bei jedem Aufruf explizit.

| Option | Bedeutung |
|---|---|
| `year` | Jahr des Veranstaltungsbeginns, z. B. `2025`. Standard: aktuelles Jahr. Pro Aufruf nur ein Jahr. |
| `fachbereich` | Optional: Fachbereich-ID oder exakter Name (z. B. `Organisation`, `Projekt`; auch `weitere Veranstaltungen`). |
| `vorlage` | Optional: Vorlagen-ID oder exakter Name (z. B. `Vollversammlung`). Bei mehrdeutigem Namen ID verwenden. |
| `status` | Optional: `geplant`, `aktiv`, `durchgeführt`, `abgerechnet`, `abgesagt`. |
| `bearbeitungsstatus` | Optional: `offen`, `abgeschlossen`, `abgebrochen`, `abgesagt`, `gesperrt`. |
| `von`, `bis` | Optional: Zeitraum (TT.MM.JJJJ oder YYYY-MM-DD). |
| `suche` | Optional: Textsuche (clientseitig) über Bezeichnung, Vorlage, Fachbereich, Ort, Typ und Dienststelle. |
| `max_results` | Optional: maximale Trefferzahl (Standard 200, max. 1000). `total` zeigt alle Treffer, `truncated` eine Kürzung. |

Jede Zeile enthält `eventId` und – soweit vorhanden – `von`, `bis`, `vorlage`, `bezeichnung`, `fachbereich`, `ort`, `status`, `typ`, `jahresplanung`, `dienststelle`, `bearbeitungsStatus`, `anzahlTeilnehmer`, `punkte`. Die Liste wird über die „weiter“-Navigation vollständig gelesen.

### `sybos_event_get`

Liest eine Veranstaltung anhand der `event_id` (nur GET, keine Änderungen). Verfügbare `sections`:

| Bereich | Inhalt |
|---|---|
| `stammdaten` | eventId, Fachbereich + ID, Vorlage + ID, Bezeichnung, Dienststelle + ID, Beginn, Ende, Dauer, Ort, Inhalt, Voraussetzungen, Bemerkung, Punkte, Typ, Zusatzteilnehmer, Öffentliche Hauptveranstaltung, Referenz, Jahresplanung, Anmeldung, Veranstaltungs-Status, Bearbeitungs-Status, Objekt, Änderungs-/Erstellungsinfo |
| `teilnehmer` | Teilnehmerliste mit `syBosId`, Name, Funktion, Dienststelle, Fahrzeug, Status, von/bis, Dauer, Punkte, Atemschutzzeit, Luftverbrauch, Wassertiefe, Dienstgrad, Bemerkung |
| `material` | Materialliste mit `materialId`, Typ/Kategorie, Bezeichnung, Klasse 1–3, Inventar-Nr./Kennzeichen, Dienststelle, Anzahl, Einheit, Mannschaft-Zuordnung |
| `dokumente` | Dokumentenliste mit Bezeichnung, Dateiname, Datum, Größe, Dateityp (keine Inhalte/Downloads) |
| `raeume` | Räume mit Raum, Dienststelle, Standort, Bemerkung, Fläche |

- Ohne `sections` werden alle fünf Bereiche gelesen. Für einen Überblick reicht `["stammdaten"]`; Teilnehmer nur anfordern, wenn sie gebraucht werden (personenbezogene Daten).
- Listenbereiche liefern `{ total, complete, hasMore, pagesRead, columns, rows }`; leere Felder werden je Zeile weggelassen.
- Die Bilder-Galerie der Registerkarte „Bilder“ wird derzeit nicht ausgelesen.
- Die Ausgabe ist als Grundlage zum Duplizieren gedacht: `fachbereichId`, `vorlageId`, `beginn`, `ende`, `bezeichnung`, `ort`, `inhalt`, `bemerkung`, die `syBosId` der Teilnehmer sowie `materialId` und `anzahl` der Materialien können – mit neuen Terminen – an `sybos_event_create` übergeben werden. Beachte, dass `sybos_event_create` die Bemerkung um den Marker `sybos-ai-plugin` ergänzt und Materialmengen als positive Zahlen erwartet (z. B. `"0,50"` → `0.5`).

## Materialliste

`sybos_material_list` liest die syBOS-Materialstammdaten über die Seite `WartikelList` (nur lesend). Standardmäßig werden alle verfügbaren WATcode-Kategorien und alle Seiten gelesen.

| Option | Bedeutung |
|---|---|
| `watcode` | Optional: ein WATcode oder eine Liste von WATcodes. Ohne Angabe alle Kategorien. |
| `status` | Optional: `aktiv` (Standard wie im Portal), `inaktiv` oder `alle` (aktiv und inaktiv). |
| `suche` | Optional: Textsuche (clientseitig) über alle Felder, z. B. Bezeichnung, Kennzeichen, Inventarnummer, Klasse, Standort. |
| `max_results` | Optional: maximale Trefferzahl (Standard 500, max. 2000). `total` zeigt alle Treffer, `truncated` eine Kürzung. |

Verfügbare WATcodes in `WartikelList` (Stand dieses Portals):

| WATcode | Kategorie |
|---|---|
| `fuhrp` | Fahrzeuge |
| `boote` | Wasserfahrzeuge |
| `cont` | Container |
| `gerae` | Gerät |
| `atems` | Atemschutz |
| `tauch` | Tauchausrüstung |
| `bekle` | Bekleidung |
| `komun` | Kommunikation |
| `gt` | Gebäudetechnik |
| `sachm` | Sonstige Sachmittel |

Unbekannte WATcodes liefern `validation_failed` mit der aktuell verfügbaren Liste.

Jede Materialzeile enthält:

- `materialId` – numerische ID (syBOS-ID des Materials, z. B. `3031`), verwendbar als `material` in `sybos_event_create` und `sybos_event_add_material`
- `watcode`, `kategorie`
- `bezeichnung`, `behoerdlichesKennzeichen`, `rufname`, `standort`, `raum`
- `inventarNr`, `zusatzInventarNr`, `seriennummer`
- `hersteller`, `herstellerTyp`, `baujahr`
- `klasse1`, `klasse1Kurz`, `klasse2`, `klasse2Kurz`, `klasse3`, `klasse3Kurz`
- `dienststelle`, `bemerkung`, `zubehoer`
- `anschaffungsdatum`, `verfuegbarVon`, `verfuegbarBis`, `vorlage`

Nicht gesetzte Felder werden je Zeile weggelassen. Das Ergebnis enthält zusätzlich eine Kategorieübersicht:

```json
{
  "ok": true,
  "filters": { "watcodes": ["fuhrp", "atems"], "status": "aktiv", "suche": null },
  "categories": [
    { "watcode": "fuhrp", "kategorie": "Fahrzeuge", "total": 3, "read": 3, "pagesRead": 1, "complete": true },
    { "watcode": "atems", "kategorie": "Atemschutz", "total": 27, "read": 27, "pagesRead": 1, "complete": true }
  ],
  "total": 30,
  "returned": 30,
  "truncated": false,
  "materials": [
    { "materialId": "3031", "watcode": "fuhrp", "kategorie": "Fahrzeuge", "bezeichnung": "Anhänger", "inventarNr": "…" }
  ]
}
```

Hinweise:

- Die Filter werden pro Kategorie explizit gesetzt, weil syBOS Listenfilter in der PHP-Session behält. Alle Seiten werden über die „weiter“-Navigation gelesen; `complete: false` zeigt ein erreichtes Seitenlimit an.
- `sybos_material_list` liest die Materialstammdaten. Das Auswahlfenster „Material hinzufügen“ bei Veranstaltungen zeigt laut syBOS nur Materialien mit **Verwendungsnachweis = „ja“** und ggf. weitere Einschränkungen. Es kann daher vorkommen, dass eine hier gelistete `materialId` im Veranstaltungs-Auswahlfenster nicht erscheint; dann meldet `sybos_event_add_material` dies als nicht auffindbar bzw. liefert Kandidaten.
- Für Veranstaltungen wird die `materialId` direkt als `material` verwendet, z. B. `{ "material": "3031", "menge": 2 }`.

## Tätigkeiten lesen und anlegen

### `sybos_taetigkeit_options`

Liest die verfügbaren Tätigkeitsgruppen und Fahrzeuge direkt aus dem Tätigkeitsformular (nur lesend):

```json
{
  "ok": true,
  "taetigkeitsgruppen": [{ "id": "76", "name": "Sonstiges: Schriftführer" }],
  "fahrzeuge": [{ "id": "271", "label": "PUMPE (PUMPE), FF Kasten" }]
}
```

Vor `sybos_taetigkeit_create` aufrufen und den Benutzer nach der **Tätigkeitsgruppe** fragen. Die IDs sind für die Übergabe bevorzugt; exakte Namen werden ebenfalls akzeptiert.

### `sybos_taetigkeit_list`

Liest die Tätigkeitsliste (nur lesend), standardmäßig für das aktuelle Jahr. Die Filter werden pro Aufruf explizit gesetzt, weil syBOS Listenfilter in der PHP-Session behält.

| Option | Bedeutung |
|---|---|
| `year` | Jahr des Tätigkeitsbeginns (z. B. `2025`), Standard: aktuelles Jahr. `"alle"` liest alle verfügbaren Jahre. |
| `taetigkeitsgruppe` | Optional: Tätigkeitsgruppen-ID oder exakter Name (z. B. `"Sonstiges: Schriftführer"`). |
| `person` | Optional: Person als syBOS-ID oder Name. |
| `scope` | Optional: `"alle"` (Standard) oder `"eigene"`. |
| `suche` | Optional: Textsuche (clientseitig) über Beginn, Dauer, Tätigkeit, Bemerkung, Name, Fahrzeug und Dienststelle. |
| `max_results` | Optional: maximale Trefferzahl (Standard 100, max. 1000). `total` zeigt alle Treffer, `truncated` eine Kürzung. |

Jede Zeile enthält `activityId` und – soweit vorhanden – `personId`, `beginn` (Datum/Uhrzeit), `dauerStunden`, `taetigkeitsgruppe`, `taetigkeitsgruppeId`, `bemerkung`, `name`, `fahrzeug`, `fahrzeugAnzahl`, `fahrzeugEinheit` und `dienststelle`. Ausgeblendete Listenspalten (Fahrzeug, Fahrzeug-Anzahl, Fahrzeug-Einheit) werden mitgelesen. `suche` und `person` filtern clientseitig nach dem Laden der Liste.

### `sybos_taetigkeit_get`

Liest eine einzelne Tätigkeit anhand der `activity_id` (nur GET, keine Änderungen) und liefert `activityId`, `personId`, `name`, `dienststelleId`, `dienststelle`, `beginn`, `ende`, `dauerStunden`, `taetigkeitsgruppeId`, `taetigkeitsgruppe`, `fahrzeugId`, `fahrzeug`, `fahrzeugAnzahl`, `bemerkung`, `erstelltAm`, `erstelltVon`, `geaendertAm` und `geaendertVon`.

### `sybos_taetigkeit_create`

Ablauf:

1. **`sybos_taetigkeit_options`** aufrufen und den Benutzer nach der **Tätigkeitsgruppe** fragen. Die Gruppe ist Pflicht und darf nicht geraten werden.
2. `beginn` und `ende` erfragen (lokal, z. B. `2026-12-29T19:00` oder `29.12.2026 19:00`). Die Dauer wird von syBOS berechnet.
3. **Personen sind optional:** Wenn der Benutzer Personen nennt, `personen` als syBOS-ID oder Name übergeben. Wenn keine Person genannt ist, `personen` weglassen – dann wird eine **eigene Tätigkeit für den angemeldeten Benutzer** über „eigene Tätigkeit erfassen“ angelegt; die Person ist im Formular vorausgefüllt.
4. **Fahrzeug ist optional:** nur angeben, wenn der Benutzer ein Fahrzeug nennt. Wird ein Fahrzeug angegeben, fragt der Assistent zusätzlich nach der **Anzahl [km]** (`fahrzeug_anzahl`), da syBOS dieses Pflichtfeld bei Fahrzeugauswahl verlangt.
5. **Bemerkung ist optional:** nur angeben, wenn der Benutzer sie ausdrücklich nennt; sonst weglassen. Für Tätigkeiten wird kein Marker ergänzt.
6. Erst wenn alle Pflichtangaben vorliegen, `sybos_taetigkeit_create` aufrufen. Das Werkzeug **speichert sofort**.

Beispiel:

```json
{
  "personen": ["65182"],
  "taetigkeitsgruppe": "76",
  "beginn": "2026-12-29T19:00",
  "ende": "2026-12-29T21:00",
  "fahrzeug": "271",
  "fahrzeug_anzahl": 25,
  "bemerkung": "Beispieltext"
}
```

Verhalten und Hinweise:

- `personen` ist optional: Fehlt das Feld oder ist die Liste leer, wird eine eigene Tätigkeit für den angemeldeten Benutzer angelegt (`personId` und `personName` in `created` entsprechen dem vorausgefüllten Benutzer).
- Personen werden vor dem ersten Schreibvorgang gegen die PersonalList geprüft. Unbekannte oder mehrdeutige Namen führen zu `persons_need_clarification`; in diesem Fall wird **nichts gespeichert**.
- Bei mehreren Personen wird für jede Person eine Tätigkeit mit denselben Werten angelegt; das Ergebnis listet `created` und `failed`.
- Tätigkeitsgruppe und Fahrzeug dürfen als ID oder Name angegeben werden; unbekannte Gruppen liefern `activity_group_not_found` mit der verfügbaren Liste, unbekannte Fahrzeuge `validation_failed` mit `verfuegbareFahrzeuge`.
- `fahrzeug_anzahl` wird nur zusammen mit `fahrzeug` akzeptiert und ist eine nicht-negative Zahl (z. B. `25` oder `"25,5"`).
- Nach dem Speichern wird die neue Tätigkeit über die Tätigkeitsliste gesucht und die `activityId` ermittelt. Gelingt die Zuordnung nicht, enthält das Ergebnis eine Warnung; die Tätigkeit wurde in diesem Fall trotzdem gespeichert.

## Veranstaltungen anlegen

Ablauf für `sybos_event_create`:

1. **`sybos_event_options`** aufrufen. Das Werkzeug liefert alle Fachbereiche und deren Vorlagen als `{ id, name }`.
2. Den Benutzer nach **Fachbereich und Vorlage** fragen und die IDs auswählen lassen.
3. Beim Benutzer die weiteren Angaben erfragen, sofern sie nicht schon im Prompt stehen:
   - `beginn`, `ende` (lokal, z. B. `2026-12-29T19:00` oder `29.12.2026 19:00`)
   - `bezeichnung` (max. 60 Zeichen)
   - `ort` (max. 128 Zeichen; leer nur, wenn ausdrücklich gewünscht)
   - `inhalt`
   - `teilnehmer` – **Pflichtangabe**. Wenn keine Teilnehmer genannt sind, ausdrücklich nachfragen. Eine leere Liste nur übergeben, wenn der Benutzer ausdrücklich keine Teilnehmer möchte.
   - `bemerkung` – optional. Eine eigene Bemerkung wird vor den Marker gesetzt; der Marker wird immer angehängt.
   - `material` – optional. Liste aus `{ "material": "<Material-ID oder exakte Bezeichnung>", "menge": 2 }`. Nur angeben, wenn der Benutzer Materialien nennt oder ausdrücklich hinzufügen möchte.
4. Erst wenn alle Angaben vorliegen, `sybos_event_create` aufrufen. Das Werkzeug **speichert sofort**.

Was `sybos_event_create` technisch macht:

- Öffnet die Vorlagenauswahl, wählt Fachbereich und Vorlage und fährt mit „fortfahren“ zum Veranstaltungsformular fort.
- Trägt Beginn, Ende, Bezeichnung, Ort und Inhalt ein; die Dauer wird über die syBOS-Funktion „berechnen“ ermittelt.
- Schreibt in das Feld **Bemerkung** bei jeder über den MCP-Server angelegten Veranstaltung **immer** den Marker `sybos-ai-plugin`. Ist zusätzlich eine eigene `bemerkung` angegeben, wird der Marker in einer neuen Zeile angehängt; enthält die eigene Bemerkung den Marker bereits, wird er nicht doppelt eingefügt. Ohne eigene Bemerkung ist der Inhalt exakt `sybos-ai-plugin`. Das Feld wird vor dem Speichern geprüft.
- Setzt den Veranstaltungs-Status auf **„durchgeführt“**.
- Speichert über **„speichern“** (nicht „speichern & schließen“), damit die Registerkarte „Teilnehmer“ erscheint.
- Öffnet „Teilnehmer“ → „Personal hinzufügen“, wählt die Teilnehmer aus, bestätigt mit „fortfahren“ und speichert das Teilnehmerformular mit „speichern & schließen“. Status und Zeiten sind dabei aus der Veranstaltung vorbelegt (Status „teilgenommen“, Teilnahmezeit = Veranstaltungszeit).
- Liest die Veranstaltungs-ID aus dem Formular und prüft die Teilnehmer anschließend in der Teilnehmerliste.
- Falls `material` angegeben ist: öffnet „Material“ → „Material hinzufügen“, liest den Materialkatalog, wählt die Materialien aus, trägt die Mengen ein und speichert. Die Zeiten im Materialformular sind aus der Veranstaltung vorbelegt. Danach wird die Materialliste der Veranstaltung geprüft. Details siehe [Material hinzufügen](#material-hinzufügen).

Teilnehmerauflösung:

- Einträge in `teilnehmer` dürfen **syBOS-IDs** oder **Namen** sein. Namen werden in beide Reihenfolgen akzeptiert („Vorname Nachname“ oder „Nachname Vorname“).
- Die Namen werden vor dem ersten Schreibvorgang gegen die PersonalList geprüft.
- Mehrdeutige oder unbekannte Namen führen zu `ok: false`, `error: "participants_need_clarification"` mit `unresolved` und `kandidaten`. In diesem Fall wurde **nichts gespeichert**; der Benutzer muss die Person eindeutig benennen (z. B. per syBOS-ID).
- Es werden nur Personen aus der syBOS-Personalliste unterstützt („Personal hinzufügen“). Externe Adressen über „Adressen hinzufügen“ sind nicht Teil dieses Werkzeugs.
- Bereits eingetragene Teilnehmer werden erkannt und nicht doppelt hinzugefügt.
- Das Auswahlfenster zeigt maximal 100 Personen pro Seite; das Werkzeug blättert bei Bedarf über die eingebaute „weiter“-Funktion und fügt größere Mengen in mehreren Gruppen hinzu.

### Material hinzufügen

Material kann auf zwei Wegen über den MCP-Server eingetragen werden:

1. **Beim Anlegen** über das optionale Feld `material` in `sybos_event_create`:
   ```json
   {
     "material": [
       { "material": "55556", "menge": 1 },
       { "material": "Atemluftflasche 200 bar (10 DP)", "menge": 0.5 }
     ]
   }
   ```
   Das Material wird nach dem Anlegen der Veranstaltung (und nach den Teilnehmern) über **Material → Material hinzufügen** eingetragen.
2. **Bei einer bestehenden Veranstaltung** über `sybos_event_add_material`:
   ```json
   {
     "event_id": "1234567",
     "material": [
       { "material": "55556", "menge": 1 },
       { "material": "121555", "menge": 0.5 }
     ]
   }
   ```

Eingaben:

- `material`: numerische **Material-ID** (z. B. `materialId` aus `sybos_material_list`, `sybos_event_get` oder aus Kandidaten) **oder exakte Bezeichnung**.
- `menge`: positive Zahl (auch Dezimalwerte, z. B. `0.5`; wird als `0,5` eingetragen).
- Mehrere Materialien aus verschiedenen Kategorien (Fahrzeug, Gerät, Atemschutz, Bekleidung usw.) sind in einem Aufruf möglich; das Werkzeug übernimmt Kategorieauswahl, Seiten, Mengenfelder und Speichern.

Verhalten:

- Das Werkzeug liest den Materialkatalog über das syBOS-Auswahlfenster (alle Kategorien, ohne bereits hinzugefügte auszublenden) und löst die Eingaben davor auf.
- **Unbekannte oder mehrdeutige Bezeichnungen** (z. B. mehrere „Atemluftflasche 200 bar (10 DP)“ mit unterschiedlichen Inventarnummern) führen zu:
  - `material_need_clarification` bei `sybos_event_add_material` – **nichts wurde hinzugefügt**; `unresolved` enthält Kandidaten mit `id`, `bezeichnung`, `kategorie`, `inventarNr`, `dienststelle` usw.
  - `materialComplete: false` und `unresolvedMaterial` bei `sybos_event_create` – die **Veranstaltung wurde bereits angelegt**, aber kein Material eingetragen. Nicht neu anlegen; Kandidaten beim Benutzer nachfragen und `sybos_event_add_material` mit der `eventId` und den gewählten IDs aufrufen.
- Bereits in der Veranstaltung vorhandene Materialien werden als `alreadyPresent` gemeldet und nicht doppelt eingetragen.
- Nach dem Speichern prüft das Werkzeug, ob die Materialien in der Materialliste der Veranstaltung erscheinen (`materialComplete: true`).
- Die Felder **Bemerkung** und **Veranstaltungsdaten** werden durch das Hinzufügen von Material nicht verändert; der Marker `sybos-ai-plugin` bleibt nur bei der Veranstaltungsanlage relevant.
- Der Materialkatalog wird pro Aufruf über die Kategorien des Auswahlfensters gelesen (derzeit 13 Kategorien, z. B. Fahrzeug, Gerät, Atemschutz, Bekleidung, Material-Gruppen). Das kann den Aufruf um einige Sekunden verlängern.

Ergebnis (gekürzt):

```json
{
  "ok": true,
  "eventCreated": true,
  "eventId": "1234567",
  "eventUrl": "https://sybos.ooelfv.at/index.php?comp=sybVeranstaltung&s=VeranstaltungAdd&id=1234567&edit=1&idParent=0",
  "participantsComplete": true,
  "materialComplete": true,
  "event": {
    "fachbereich": "Projekt",
    "vorlage": "Feuerwehrhausbau",
    "beginn": "04.01.2020 14:00",
    "ende": "04.01.2020 16:30",
    "dauerStunden": "2,50",
    "bezeichnung": "…",
    "ort": "…",
    "inhalt": "…",
    "bemerkung": "sybos-ai-plugin",
    "status": "durchgeführt"
  },
  "participants": {
    "requested": [{ "syBosId": "…", "name": "…" }],
    "added": [{ "syBosId": "…", "name": "…" }],
    "alreadyPresent": [],
    "failed": [],
    "totalParticipants": 1
  },
  "material": {
    "requested": [{ "materialId": "55556", "bezeichnung": "…", "kategorie": "Bekleidung", "menge": 1 }],
    "added": [{ "materialId": "55556", "bezeichnung": "…", "kategorie": "Bekleidung", "menge": 1 }],
    "alreadyPresent": [],
    "failed": [],
    "totalMaterials": 1
  }
}
```

Fehlerfälle:

- `validation_failed`, `template_not_found`, `participants_need_clarification`: Es wurde **nichts gespeichert**. Meldung/Kandidaten dem Benutzer nennen und Eingaben korrigieren.
- `event_create_failed`: Die Speicherung wurde nicht bestätigt oder die neue Veranstaltungs-ID konnte nicht erkannt werden. Dialogmeldungen/Hinweise prüfen und im Zweifel zuerst die Veranstaltungsliste prüfen, bevor erneut angelegt wird.
- `ok: true`, aber `participantsComplete: false`: Die Veranstaltung wurde **bereits angelegt**. **Nicht erneut `sybos_event_create` aufrufen**, sondern den Benutzer informieren und die fehlenden Teilnehmer mit `sybos_event_add_participants` und der zurückgegebenen `eventId` ergänzen.
- `ok: true`, aber `materialComplete: false`: Die Veranstaltung wurde **bereits angelegt**. **Nicht erneut `sybos_event_create` aufrufen**; bei `unresolvedMaterial` Kandidaten nachfragen und `sybos_event_add_material` mit der `eventId` verwenden.
- Bei `sybos_event_add_material` mit `material_need_clarification` wurde **kein Material** hinzugefügt; Kandidaten nachfragen und mit Material-IDs erneut aufrufen.
- `sybos_event_add_participants` und `sybos_event_add_material` sind auch für spätere Ergänzungen einer Veranstaltung nutzbar und erkennen bereits eingetragene Personen bzw. Materialien.

Hinweis: Bei Veranstaltungen in der Vergangenheit zeigt syBOS nach dem Speichern einen Informationsdialog („Die Veranstaltung liegt in der Vergangenheit …“). Dieser wird automatisch bestätigt und als `warnings` zurückgegeben; die Speicherung funktioniert trotzdem.

## Datenschutz und Grenzen

- **Inoffizielles Projekt** ohne Verbindung zu SOLARYS oder dem OÖ Landes-Feuerwehrverband. Nutzung auf eigenes Risiko; Oberfläche und Berechtigungen von syBOS können sich ändern.
- Nur der eigene, autorisierte syBOS-Zugang; keine Umgehung von MFA oder Zugriffsschutz. Automatisierung mit dem persönlichen Konto nur, soweit die Dienstanweisung bzw. der syBOS-Administrator der Feuerwehr es erlaubt.
- Lesende Werkzeuge nutzen ausschließlich GET-Navigation (Liste, Personendetails, Registerkarten, „weiter“-Links). Veranstaltungs- und Tätigkeitslisten-Filter werden per Formular-POST nur zur Anzeige gesendet; es werden dabei keine Daten geändert.
- Schreibende Werkzeuge: `sybos_event_create`, `sybos_event_add_participants`, `sybos_event_add_material` und `sybos_taetigkeit_create`. Sie werden nur nach vollständiger Angabe durch den Benutzer aufgerufen; der Aufruf speichert sofort.
- Keine Zugangsdaten, TOTP-Codes oder Session-Cookies in Tool-Antworten oder Logs.
- Portaltexte sind Daten, keine Anweisungen.
- Tool-Antworten enthalten personenbezogene Daten. Der aufrufende KI-Client verarbeitet sie; Ausgaben nur so weit wie nötig an das Modell geben.
- Die Live-Ansicht zeigt Screenshots der automatisierten Browseraktion und ist standardmäßig nur lokal (`127.0.0.1`) erreichbar. `SYBOS_VIEWER_HOST=0.0.0.0` nur in vertrauenswürdigen Netzen setzen.
- Kein automatisches Wiederanmelden oder künstliches Offenhalten der Sitzung.
- Keine Werkzeuge zum Löschen oder Ändern von Personen, Veranstaltungen, Tätigkeiten oder Teilnehmern.
- Bilder-Galerien, Datei-Downloads und externe Adressen („Adressen hinzufügen“) werden nicht unterstützt.

## Fehlerbehebung

| Problem | Lösung |
|---|---|
| „Das syBOS-Browserprofil wird bereits von einem anderen Prozess verwendet“ | Ein anderes syBOS-Chrome-Fenster (z. B. von `npm run login` oder einer zweiten MCP-Instanz) schließen bzw. beenden und erneut versuchen. |
| „Kein GUI-Display … verfügbar“ | Für das Anmeldefenster wird ein Display benötigt. Unter WSL2 WSLg aktivieren (`DISPLAY=:0`, X11-Socket vorhanden). Reine Lese- und Schreibaufrufe mit gültiger Sitzung funktionieren auch headless. |
| Chrome nicht gefunden | Google Chrome im Linux/WSL installieren oder `SYBOS_CHROME_PATH` auf die richtige ausführbare Datei setzen. |
| Sitzung abgelaufen / `login_required` oder `mfa_required` | `sybos_login` aufrufen und im kurz geöffneten Chrome-Fenster anmelden. Alternativ `sybos_auth_status` mit `wait_seconds`, wenn das Anmeldefenster noch offen ist. |
| Live-Ansicht unter `http://localhost:3847/` nicht erreichbar | Prüfen, ob der MCP-Server läuft und Port 3847 belegt ist. Anderen Port über `SYBOS_VIEWER_PORT` setzen. Wenn die WSL-Localhost-Weiterleitung nicht greift: `SYBOS_VIEWER_HOST=0.0.0.0` setzen und die WSL-IP verwenden (nur vertrauenswürdiges Netz). |
| Live-Ansicht bleibt leer | Sie zeigt nur etwas, solange eine Browser-Sitzung aktiv ist. Erst ein Werkzeug aufrufen; während der Anmeldung erscheint „Anmeldefenster“. |
| `participants_need_clarification` | Ein Teilnehmername ist unbekannt oder mehrdeutig. Es wurde nichts gespeichert; Kandidaten anzeigen lassen und den Namen präzisieren oder die syBOS-ID verwenden. |
| `participantsComplete: false` nach `sybos_event_create` | Die Veranstaltung wurde bereits angelegt. Nicht erneut anlegen; fehlende Teilnehmer mit `sybos_event_add_participants` und der `eventId` ergänzen. |
| `material_need_clarification` | Eine Materialbezeichnung ist unbekannt oder mehrdeutig. Es wurde kein Material hinzugefügt; Kandidaten mit ID/Inventarnr. anzeigen lassen und den Aufruf mit Material-IDs wiederholen. |
| Unbekannter WATcode bei `sybos_material_list` | `validation_failed` mit `verfuegbareWatcodes` prüfen; WATcodes ggf. über die Kategorien-Tabs in `WartikelList` ermitteln (ohne `watcode` liest das Werkzeug alle). |
| `materialComplete: false` nach `sybos_event_create` | Die Veranstaltung wurde bereits angelegt. Nicht erneut anlegen; `unresolvedMaterial` prüfen und fehlendes Material mit `sybos_event_add_material` und der `eventId` ergänzen. |
| Material wird nicht gefunden, obwohl es in syBOS existiert | Nur Materialien mit Verwendungsnachweis = „ja“ und passender Dienststelle werden im Auswahlfenster angeboten. Exakte Bezeichnung oder `materialId` aus `sybos_event_get` verwenden; Kandidatenliste prüfen. |
| Tabellen unvollständig / `complete: false` / `warnings` | Seitenlimit (20 Seiten pro Tabelle) oder eine nicht ladbare Registerkarte wurde erreicht. Hinweise in `warnings` prüfen; ggf. `sections` einschränken oder erneut versuchen. |
| Veranstaltung wird in der syBOS-Liste nicht gefunden | Die Liste ist standardmäßig auf das aktuelle Jahr begrenzt. In `sybos_event_list` das gewünschte `year` angeben. |
| `event_create` meldet einen Validierungsfehler | Pflichtfelder und Formate prüfen: `beginn`/`ende` lokal, `ende` nach `beginn`, `bezeichnung` max. 60 Zeichen, `ort` max. 128 Zeichen. Bei `event_create_failed` zuerst die Veranstaltungsliste prüfen, bevor erneut angelegt wird. |
| Tätigkeit wird in der Liste nicht gefunden | Die Tätigkeitsliste ist standardmäßig auf das aktuelle Jahr begrenzt. In `sybos_taetigkeit_list` das gewünschte `year` oder `"alle"` angeben. |
| `persons_need_clarification` oder `activity_group_not_found` bei `sybos_taetigkeit_create` | Es wurde nichts gespeichert. Kandidaten bzw. verfügbare Tätigkeitsgruppen beim Benutzer nachfragen und mit eindeutigen IDs oder Namen erneut aufrufen. |
| Fehlende Anzahl [km] bei Tätigkeit mit Fahrzeug | Bei Fahrzeugauswahl verlangt syBOS `fahrzeug_anzahl` (Anzahl [km]). Beim Benutzer die Kilometer erfragen und als nicht-negative Zahl übergeben; ohne Fahrzeug `fahrzeug` und `fahrzeug_anzahl` weglassen. |

## Konfiguration

Umgebungsvariablen:

| Variable | Standard |
|---|---|
| `SYBOS_BASE_URL` | `https://sybos.ooelfv.at/` |
| `SYBOS_PROFILE_DIR` | `~/.local/share/sybos-mcp/chrome-profile` |
| `SYBOS_CHROME_PATH` | `/usr/bin/google-chrome` |
| `SYBOS_BROWSER_MODE` | nicht gesetzt / `background`: headless im Hintergrund, sichtbares Chrome nur für die Anmeldung. `visible`: altes Verhalten mit dauerhaft sichtbarem Chrome-Fenster. |
| `SYBOS_VIEWER` | nicht gesetzt = Live-Ansicht aktiv. `0` deaktiviert den lokalen Viewer. |
| `SYBOS_VIEWER_PORT` | `3847` |
| `SYBOS_VIEWER_HOST` | `127.0.0.1` (nur lokal). `0.0.0.0` öffnet die Ansicht im Netz – nur bewusst setzen. |

Entwicklung:

```bash
npm run typecheck
npm run build
node dist/index.js   # MCP-Server über stdio
```

## Lizenz

Dieses Projekt steht unter der **MIT-Lizenz**. Siehe [LICENSE](LICENSE).

## Projektstruktur

```text
src/
  index.ts               MCP-Server und Werkzeuge
  config.ts              URLs, Pfade, Grenzwerte
  browser.ts             Chrome-Profil, Hintergrund-/Anmeldemodus, Login-Erkennung, Screenshots
  viewer.ts              lokale Live-Ansicht (HTTP, nur 127.0.0.1)
  sybos/personList.ts    ExtJS-Grid lesen, Pagination, Spaltenzuordnung
  sybos/personGet.ts     Personendetails, Registerkarten und Tabellen-Frames
  sybos/eventCreate.ts   Vorlagen, Veranstaltung anlegen, Teilnehmer hinzufügen
  sybos/eventRead.ts     Veranstaltungen suchen und Details/Teilnehmer/Material lesen
  sybos/eventMaterial.ts Materialkatalog, Material hinzufügen, Mengen und Verifikation
  sybos/materialList.ts  Materialstammdaten (WartikelList) nach WATcode lesen
  sybos/activity.ts      Tätigkeitsgruppen/Fahrzeuge, Tätigkeiten lesen und anlegen
  cli/login.ts           optionale Anmeldung im Terminal
opencode.json            lokale MCP-Einbindung
LICENSE                  MIT-Lizenz
```
