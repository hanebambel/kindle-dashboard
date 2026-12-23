# ioBroker-Adapter in TypeScript: Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Der Python-Server wird als ioBroker-Adapter `kindledashboard` in TypeScript neu gebaut, mit Editor im Admin und Auswahl von ioBroker-Datenpunkten.

**Architecture:** Ein Daemon-Adapter startet einen kleinen HTTP-Server (Node-Bordmittel). Kacheln holen Daten über eine schmale `Source`-Schnittstelle (aktueller Wert, Historie, Datenpunktliste), die im Betrieb der Adapter und in Tests eine Attrappe liefert. Die Jinja-Templates laufen fast unverändert in Nunjucks; Takumi macht aus dem HTML Pixel, eigener Code daraus ein 16-Stufen-PNG.

**Tech Stack:** Node ≥ 22.18, TypeScript (ESM), `@iobroker/adapter-core`, `nunjucks`, `takumi-js`, `tsdav`, `node-ical`; Tests mit `node:test` und `@iobroker/testing`.

**Spec:** [2026-12-22-iobroker-adapter-design.md](../specs/2026-12-22-iobroker-adapter-design.md)

## Global Constraints

- Entwicklung auf Branch `iobroker-adapter`. `app/`, `tests/` und `kindle_client/` bleiben unverändert, bis der Adapter auf dem Kindle abgenommen ist.
- Zielsystem: Raspberry Pi 4, `aarch64`, ohne Chromium und ohne zusätzliche Systempakete.
- Bestehende Dashboard-Dateien und die Schnittstelle zum Kindle (`GET /dash/<name>.png?device=`, `POST /tap/<name>` mit `{device,x,y}`) funktionieren unverändert. Standardport 8080.
- `/dash/<name>.png` liefert bei Renderfehlern ein Bild mit Status 200, nie einen 500er.
- `takumi-js` ist auf eine exakte Version festgelegt.
- Sprachen auf dem Kindle: Deutsch und Englisch.

## Review Focus

1. Sensor sendet seit Tagen nicht: Kachel zeigt „Stand …“, der Verbrauch wird nicht mit dem letzten Wert weitergerechnet (Task 2).
2. Datenpunkt gelöscht oder History-Instanz gestoppt: nur diese Kachel zeigt einen Fehler, nach spätestens 10 s (Task 2, 5).
3. Tag der Zeitumstellung: Tagesgrenzen liegen auf lokaler Mitternacht, der Tag hat 23 oder 25 Stunden (Task 2).
4. Serientermin mit verschobenem und abgesagtem Einzeltermin, ganztägige und bereits laufende Termine (Task 4).
5. Editor-Zugriff direkt über den LAN-Port ohne Passwort wird abgewiesen, Kindle-Pfade bleiben offen (Task 5).

## Dateien

| Datei | Aufgabe |
|---|---|
| `src/main.ts` | Adapter: Start, Stopp, Einstellungen, `Source` auf ioBroker |
| `src/source.ts` | Schnittstelle `Source`, Historie auf Intervalle bringen, Energie je Tag |
| `src/server.ts` | HTTP-Routen, Zugriffsschutz, Tipp-Logik |
| `src/render.ts` | Kachel → HTML → Pixel → PNG, Zwischenspeicher |
| `src/store.ts`, `src/theme.ts` | Dashboard-Dateien prüfen und speichern, Themes |
| `src/widgets/*.ts` | eine Datei je Kachelgruppe, `index.ts` als Register |
| `assets/` | Templates, Schriften, Icons, Editor (aus `app/` übernommen) |
| `admin/`, `io-package.json` | Einstellungen und Tab |
| `test/*.test.ts` | Tests |

---

### Task 1: Speicher, Themes, Kachelschema

**Files:** Create `src/store.ts`, `src/theme.ts`, `src/widgets/types.ts` · Test `test/store.test.ts`

**Interfaces — Produces:**
- `class Store(dir, isKnownType)` mit `load(name)`, `save(name, dash)`, `delete(name)`, `list()`; Fehler `NotFound`, `Invalid`
- `resolveTheme(theme)`, `validateTheme(theme)`, Konstanten für die Auswahllisten
- `interface Widget { type; template; cacheTtl; schema; fetch(cfg, env) }`, `coerceConfig(schema, raw)`, `class WidgetError`

- [x] Tests: Speichern und Laden ergibt dieselben Daten; Pfade wie `../x` und Kacheln außerhalb des Rasters, doppelte IDs, unbekannte Typen und Themes werden abgewiesen; `coerceConfig` wandelt `"12"` in `12`, lässt Leeres weg und meldet fehlende Pflichtfelder
- [x] Umsetzen, Tests grün, Commit

### Task 2: Datenquelle und Kacheln mit ioBroker-Daten

**Files:** Create `src/source.ts`, `src/widgets/graph.ts`, `heatpump.ts`, `iobroker.ts` · Test `test/source.test.ts`, `test/data-widgets.test.ts`

**Interfaces — Produces:**
- `interface Source { state(id); info(id); history(id, start, end, step); last(id); datapoints(q, logged) }`
- `hold(points, start, end, step): (number|null)[]` — ein Wert je Intervall, der letzte Wert gilt weiter; ganz ohne Messwert im Zeitraum nur `null`
- `energyWh(source, id, start, end): Promise<number|null>` — Minutenmittel aufsummiert, abgeschlossene Tage gemerkt

**Entscheidungen:** Das Feld heißt weiter `measurement` und nimmt eine Datenpunkt-ID oder einen Alias-Namen. Die Wärmepumpe bekommt je Wert ein Feld, vorbelegt mit den heutigen Namen. Abgefragt wird nur `getHistory` (`average`, `none`), weil `aggregate` im stabilen influxdb-Adapter fehlt.

- [x] Tests: `hold` mit Lücke, Vorwert und leerem Zeitraum; konstante 1000 W über einen Tag ergeben 24 kWh, am Tag der Umstellung 23 bzw. 25 kWh; veralteter Wert zeigt „Stand“; Skalen und Beschriftungen des Diagramms wie in `tests/widgets/test_graph.py`
- [x] Umsetzen, Tests grün, Commit

### Task 3: Uhr, Wetter, Tageslänge, Grafana

**Files:** Create `src/widgets/clock.ts`, `weather.ts`, `grafana.ts` · Test `test/web-widgets.test.ts`

- [x] Tests mit ersetztem `fetch`: Ortssuche mit Zwischenspeicher, unbekannter Ort, fehlende Sonnenzeiten, Balkenhöhen wie in `tests/widgets/test_daylight.py`, Token im Grafana-Aufruf
- [x] Umsetzen, Tests grün, Commit

### Task 4: Kalender

**Files:** Create `src/widgets/calendar.ts` · Test `test/calendar.test.ts`

**Interfaces — Produces:** `agenda(icsTexts, now, days, max, german)` ohne Netzwerk; `fetch` holt die Texte über CalDAV.

- [x] Tests: Serientermin mit Absage und Verschiebung, ganztägig, laufend, beendet, Sortierung, Tageskästchen nur beim ersten Termin des Tages
- [x] Umsetzen, gegen einen lokalen CalDAV-Server prüfen, Commit

### Task 5: Rendern, Server, Editor

**Files:** Create `src/render.ts`, `src/widgets/index.ts`, `src/server.ts`, `assets/**` · Test `test/render.test.ts`, `test/server.test.ts`

**Interfaces — Produces:**
- `class Renderer(env)` mit `dashboard(dash)`, `zoom(dash, id)`, `html(dash)`, `error(message)`
- `createServer(deps): http.Server`

**Zugriff:** `/dash`, `/tap`, `/health` offen. Editor und API nur über den Admin-Proxy (Anfrage vom eigenen Rechner mit `X-Forwarded-Prefix`) oder mit Passwort, falls eines gesetzt ist.

**Editor:** alle Pfade relativ; Felder mit `format: "iob-state"` oder `"iob-history"` erhalten Vorschläge aus `GET api/datapoints`.

- [x] Tests: PNG 758×1024, 8 Bit Grau, höchstens 16 Stufen; Fehler einer Kachel lässt die anderen stehen; Tippen vergrößert und geht zurück; Zugriffsregeln; Pfadausbruch bei statischen Dateien; Editorseite ohne absolute Pfade
- [x] Umsetzen, Tests grün
- [x] Bildvergleich gegen WeasyPrint wiederholen, Commit

### Task 6: Adapter

**Files:** Create `src/main.ts`, `io-package.json`, `admin/jsonConfig.json`, `admin/i18n/{en,de}.json`, Icon, `tsconfig*.json` · Test `test/package.js`, `test/integration.js`

**Einstellungen:** `port`, `bind`, `historyInstance` (leer = Standard des Systems), `editorPassword`, `grafanaToken`, `icloudPassword` (die letzten drei verschlüsselt). `$grafana_token` und `$icloud_app_password` in Dashboards verweisen darauf.

- [x] Schemaprüfung (`io-package.json`, `jsonConfig.json`) und Integrationstest mit echtem js-controller: Instanz startet, liefert ein Bild, Datenpunkt-Kachel zeigt den Wert, Stopp gibt den Port frei
- [x] README, `npm pack`, Commit

### Task 7: Abnahme auf Pi und Kindle (gemeinsam)

- [x] Adapter parallel auf Port 8090 installieren, Dashboards kopieren, Bilder vergleichen
- [ ] systemd-Dienst stoppen, Adapter auf 8080, Kindle prüfen, einige Tage laufen lassen
- [ ] Danach Python-Code entfernen
