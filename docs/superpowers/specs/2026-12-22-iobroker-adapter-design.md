# Kindle-Dashboard in ioBroker: Machbarkeit und Plan

Datum: 2026-12-22 · Status: entschieden für TypeScript, siehe Nachtrag

## Nachtrag: Entscheidung für TypeScript

Eine Renderprobe hat das Hauptrisiko ausgeräumt: Takumi gibt das unveränderte HTML fast pixelgleich zu WeasyPrint aus, schneller und ohne Systempakete. Der Pi läuft mit 64 Bit, die Pakete passen.

Damit entfallen die Stufen 1 bis 3 in ihrer alten Form. Der Server wird direkt als ioBroker-Adapter in TypeScript gebaut, mit Datenpunkt-Auswahl und Admin-Tab. Vorteile gegenüber dem Python-Adapter: kein `py-controller`, kein unfertiges SDK, Historie über `getHistory` und damit auch aus InfluxDB 2, SQL oder dem History-Adapter.

Umsetzung: [Plan](../plans/2026-12-22-iobroker-adapter.md). Der Rest dieses Dokuments ist der Stand davor. Überholt sind die Empfehlung, die Stufen und der Abschnitt „Verworfene Alternativen“.

## Kurzantworten

**Geht das als ioBroker-Modul?** Ja, und in kleinen Schritten. Der größte Teil deines Wunschs (Datenpunkte auswählen, Editor im ioBroker-Admin) braucht noch keinen vollwertigen Adapter.

**Kommt man über ioBroker an die Abfrage-Informationen der InfluxDB?** Ja. Beides steht in der Objektdatenbank von ioBroker:

| Gesucht | Steht in |
|---|---|
| Adresse, Port, Datenbankname, Influx-Version | Objekt `system.adapter.influxdb.0`, Abschnitt `native` |
| Ob ein Datenpunkt geloggt wird | `common.custom["influxdb.0"].enabled` am Datenpunkt |
| Name der Messreihe (Measurement) | `common.custom["influxdb.0"].aliasId`, wenn leer: die ID des Datenpunkts |
| Name, Einheit, Typ für Titel und Achse | `common.name`, `common.unit`, `common.type` am Datenpunkt |

Aus einer Datenpunkt-ID ergibt sich also die komplette Abfrage. URL, Datenbank und Measurement muss niemand mehr eintippen. Nur ein Influx-Passwort gibt ioBroker nicht an andere Adapter heraus.

**Muss das Backend auf TypeScript umgestellt werden?** Nein. Seit js-controller 8 (stabil: 8.0.2 vom 16.12.2026) dürfen Adapter in Python geschrieben sein. Die Technik ist aber sehr jung, siehe [Stufe 3](#stufe-3-vollwertiger-python-adapter).

## Empfehlung

| Stufe | Ergebnis | Aufwand | Risiko |
|---|---|---|---|
| 0. Prüfen | Versionen und Daten auf dem Pi bekannt | sehr klein | keins |
| 1. Datenpunkt-Auswahl | Diagramme und Werte per ioBroker-Datenpunkt wählen | mittel | gering |
| 2. Tab im Admin | Editor sitzt im ioBroker-Admin, mit dessen Login, falls eingeschaltet | klein | gering |
| 3. Python-Adapter | ioBroker startet, konfiguriert und sichert alles selbst | mittel bis groß | mittel |

Stufe 1 und 2 umsetzen, dann entscheiden. Danach funktioniert alles, was du beschrieben hast; der Server läuft nur weiter als eigener systemd-Dienst. Stufe 3 lohnt sich, wenn du den Dienst loswerden oder das Projekt anderen zur Installation anbieten willst.

Der Kindle-Client bleibt in allen Stufen unverändert, solange Adresse und Port gleich bleiben.

## Stufe 0: Auf dem Pi prüfen

Von hier aus konnte ich deine Installation nicht einsehen.

```bash
iobroker version        # js-controller; Stufe 3 braucht >= 8.0.2
node -v                 # js-controller 8.0.2 braucht >= 22.22.2
uname -m                # aarch64 = 64 Bit
iobroker list instances | grep -E 'admin|influxdb|simple-api'
```

Im Admin unter „Adapter“ steht die Admin-Version. Stufe 2 braucht mindestens 8.3.0. Prüfe dort auch in den Einstellungen der Instanz `admin.0`, ob die Anmeldung (Authentifizierung) eingeschaltet ist.

Influx-Verbindung aus ioBroker lesen (gibt kein Passwort aus):

```bash
curl -s 'http://localhost:8087/objects?pattern=system.adapter.influxdb.0&type=instance' | python3 -c "
import json, sys
n = json.load(sys.stdin)['system.adapter.influxdb.0']['native']
print({k: n.get(k) for k in ('dbversion', 'protocol', 'host', 'port', 'dbname')}, 'Login:', bool(n.get('user')))"
```

Geloggte Datenpunkte und ihre Messreihen:

```bash
curl -s 'http://localhost:8087/objects?pattern=*&type=state' | python3 -c "
import json, sys
objs = json.load(sys.stdin)
logged = [(i, c['influxdb.0']) for i, o in objs.items()
          if (c := o.get('common', {}).get('custom') or {}).get('influxdb.0')]
print(len(objs), 'States,', len(logged), 'davon in influxdb.0')
for i, c in logged[:10]: print(i, '->', c.get('aliasId') or i)"
```

**Weiter mit Stufe 1, wenn** `dbversion` gleich `1.x` ist, kein Login gesetzt ist und bei der Wärmepumpe Namen wie `lambda_power_in` erscheinen. Heißt die Instanz nicht `influxdb.0`, die Befehle anpassen.

## Stufe 1: Datenpunkte auswählen

Läuft komplett im bestehenden FastAPI-Server. Quelle ist der simple-api-Adapter, den die Kachel `iobroker` schon nutzt.

**So sieht es im Editor aus**

```
Diagramm
Datenpunkt *  [ leistung                                     ▾ ]
              │ lambdawp.0.power_in    Leistung elektrisch · W │
              │ lambdawp.0.power_out   Leistung thermisch · kW │
Titel         [ (leer = Name des Datenpunkts)                  ]
Einheit       [ (leer = Einheit des Datenpunkts)               ]
Zeitraum      [ 24 ] Stunden
```

**Änderungen**

- **Neues Modul `app/iob.py`** mit drei Funktionen: geloggte Datenpunkte auflisten, eine ID in Influx-Verbindung plus Messreihe auflösen, aktuellen Wert lesen. Die Influx-Instanz muss mit `type=instance` abgefragt werden, sonst liefert simple-api nur Zustände. Objekte werden kurz zwischengespeichert. Die Adresse von simple-api wird eine Einstellung des Servers statt eines Felds je Kachel.
- **Neue Route `GET /api/datapoints`**, geschützt wie der Rest von `/api`. Sie liefert ID, Name, Einheit und Typ, wahlweise nur geloggte oder nur numerische Datenpunkte.
- **[_widget_form.html](../../../app/templates/_widget_form.html)**: Schemafelder mit `"format": "iob-state"` werden ein Textfeld mit Vorschlagsliste (`<datalist>`). Das kann jeder Browser ohne zusätzliche Bibliothek.
- **[graph.py](../../../app/widgets/graph.py)**: neues Feld `state_id`. Ist es gesetzt, kommen Verbindung, Messreihe, Titel und Einheit aus ioBroker. Es werden nur numerische Datenpunkte angeboten, weil Influx keinen Mittelwert über Ja/Nein-Werte bildet.
- **[graph.py](../../../app/widgets/graph.py#L15)**: Die Namensprüfung erlaubt heute nur Buchstaben, Ziffern, `_`, `.` und `-`. ioBroker-IDs dürfen mehr enthalten, daher Anführungszeichen und Backslashes maskieren statt ablehnen.
- **[iobroker.py](../../../app/widgets/iobroker.py)**: `state_id` bekommt dieselbe Auswahl; Beschriftung und Einheit kommen aus dem Objekt, wenn sie leer sind.

Bestehende Dashboards laufen unverändert weiter, `measurement` bleibt als Alternative erhalten.

**Tests:** ID mit und ohne Alias, nicht geloggter Datenpunkt, simple-api nicht erreichbar, Sonderzeichen in der ID, altes Dashboard mit `measurement`.

**Fertig, wenn** du im Editor einen Datenpunkt suchst, auswählst und das Diagramm ohne weitere Eingabe erscheint.

**Bewusst nicht dabei**

- *Der ioBroker-eigene Auswahldialog.* Es gibt ihn als Web-Komponente, laut README aber ohne Lösung für einen Admin mit Login.
- *Frei wählbare Datenpunkte für die Wärmepumpen-Kacheln.* Die festen Namen in [heatpump.py](../../../app/widgets/heatpump.py#L12-L20) passen zu deiner Anlage. Nötig wird das erst für andere Nutzer.

## Stufe 2: Editor als Tab im ioBroker-Admin

Der Admin kann einen Tab einbinden und dessen Webserver unter `/proxy/<instanz>/` durchreichen. Das funktioniert auch, wenn der Admin über HTTPS läuft, und ist auf Mitglieder der Administratorgruppe beschränkt. **Ist die Anmeldung im Admin ausgeschaltet, kommt jeder im LAN durch.** Dafür genügt ein Mini-Adapter ohne eigenen Prozess:

```
package.json
io-package.json     mode "none", adminTab.link "%protocol%://%ip%:%port%/editor",
                    adminTab.proxy true, native.bind und native.port = dein Server
admin/              Icon
```

**Änderungen am Server**

- **Relative Pfade.** `/static/…`, `/api/…`, `/dash/…` und `/editor` in [editor.js](../../../app/static/editor.js), [editor.css](../../../app/static/editor.css) und [editor.html](../../../app/templates/editor.html) führen im Tab sonst zum Admin statt zum Dashboard-Server.
- **Zugriffsschutz in [deps.py](../../../app/deps.py).** Der Port muss für den Kindle im LAN offen bleiben, damit ist `/editor` dort auch ohne Admin-Login erreichbar. `KD_EDITOR_PASSWORD` bleibt deshalb und gilt auch im Tab; der Browser fragt dort danach. Ein neuer Schalter `KD_TRUST_LOCAL=1` lässt Anfragen vom eigenen Rechner (der Admin-Proxy) ohne Passwort durch. Nur setzen, wenn die Anmeldung im Admin eingeschaltet ist, sonst wäre der Editor schlechter geschützt als heute.
- **uvicorn mit `--no-proxy-headers` starten.** Sonst ersetzt uvicorn bei Anfragen des lokalen Proxys die Absenderadresse durch die des Browsers, und der Schalter greift nicht.

**Fertig, wenn** Anlegen, Verschieben, Vorschau und Löschen im Admin-Tab funktionieren, `/editor` von einem anderen Gerät ohne Passwort abgewiesen wird und der Kindle weiter sein Bild bekommt.

**Annahme:** Admin und Dashboard-Server laufen auf demselben Rechner. Läuft ioBroker in Docker, kommt die Anfrage nicht vom eigenen Rechner; dann bleibt es bei der Passwortabfrage.

## Stufe 3: Vollwertiger Python-Adapter

### Wie es funktioniert

js-controller startet und überwacht den Python-Prozess wie jeden anderen Adapter. Ein zweiter Adapter, `py-controller`, baut die Python-Umgebung. Das Python-SDK `iobroker` gibt Zugriff auf Objekte, Zustände und Einstellungen.

### Reifegrad

- Das SDK (0.12.0) nennt sich selbst „early draft“, die Schnittstelle kann sich ändern.
- `py-controller` (0.1.4) steht weder im Stable- noch im Beta-Repository. Er muss **vor** unserem Adapter von Hand über `iobroker url` installiert werden, denn js-controller findet ihn sonst nicht.
- Erfahrungsberichte von Nutzern habe ich nicht gefunden.

### Zuerst ein Versuch

Ein Wegwerf-Adapter auf einer Testinstallation, nicht auf deinem Haus-ioBroker. Weiter nur, wenn alle Punkte klappen:

1. uvicorn läuft im Adapter mit. Das SDK besitzt die Ereignisschleife, der Webserver muss also als Aufgabe aus `on_ready` starten und beim Stoppen sauber enden.
2. Während des Renderns bleibt die Instanz grün. Der Adapter meldet sich alle 15 Sekunden, nach 25 Sekunden ohne Meldung gilt er als ausgefallen.
3. Pango, das WeasyPrint braucht, wird über `osDependencies` mitinstalliert.
4. Die Umgebung lässt sich auf dem Pi bauen. Für 64 Bit gibt es fertige Pakete für alle Abhängigkeiten (geprüft). Für 32 Bit fehlt mindestens Pillow.

### Umbau

| Heute | Als Adapter |
|---|---|
| `app/` | `python/app/` plus `__main__.py`; die Importe bleiben gleich |
| systemd-Dienst | js-controller; `mode` wechselt von `none` auf `daemon` |
| `config/dashboards/` | Ordner in `iobroker-data`, über `common.dataFolder` im ioBroker-Backup. Im Adapterordner gingen die Dateien beim Update verloren |
| `config/secrets.json` | verschlüsselte Felder in den Instanzeinstellungen; `$grafana_token` in Dashboards funktioniert weiter |
| `KD_EDITOR_PASSWORD` | ebenfalls Instanzeinstellung |
| simple-api in `app/iob.py` | direkter Zugriff über das SDK, simple-api wird überflüssig |

Umstieg: Dashboards kopieren, systemd-Dienst stoppen, Adapter auf demselben Port starten. Zurück geht es, indem der alte Dienst wieder startet.

### Historie: direkt aus Influx oder über ioBroker?

ioBroker bietet mit `getHistory` eine einheitliche Abfrage für InfluxDB 1/2, SQL und den History-Adapter. Das SDK kann solche Anfragen aber nur abschicken und nicht auf die Antwort warten. Die Antwort käme als normale Nachricht an, man müsste die Zuordnung selbst bauen.

- **Nur für dich:** bei der direkten Influx-Abfrage aus Stufe 1 bleiben. Sie ist fertig, und deine Verbrauchsrechnung ist gegen den Zähler geprüft.
- **Für andere:** auf `getHistory` umstellen, sonst läuft der Adapter nur mit InfluxDB 1.x ohne Login. Die neueren Befehle `aggregate` und `lastChange` meiden: Es gibt sie erst ab influxdb-Adapter 5.5.0, stabil ist 5.1.8.

## Verworfene Alternativen

**Neu in TypeScript.** Rund 2.000 Zeilen Python und 2.300 Zeilen Tests neu schreiben, ohne neue Funktion. Der Knackpunkt ist das Rendern: WeasyPrint gibt es für Node nicht, und Chromium soll auf dem Pi nicht laufen. Der beste Ersatz, den ich gefunden habe, ist Takumi. Es kann CSS Grid, wandelt eingebettete SVGs aber in Bilder um und bietet kein 32-Bit-ARM. Alle Kacheln müssten neu abgestimmt werden. Sinnvoll nur, wenn Stufe 3 scheitert **und** du den Adapter veröffentlichen willst.

**Node-Adapter, der den Python-Server startet.** Müsste die Python-Umgebung selbst verwalten, also genau das nachbauen, was `py-controller` schon tut.

## Deine Entscheidung

**Nur für dich oder für alle?** Für Stufe 1 und 2 ist das egal, danach bestimmt es den Umfang.

Meine Empfehlung: erst privat. Für eine Veröffentlichung kämen hinzu: `getHistory`, wählbare Datenpunkte für die Wärmepumpe, eine Lizenz (im Repo fehlt sie), ein npm-Paket, automatische Tests und eine Absprache mit dem ioBroker-Kernteam, das Admin-Tabs nur ungern sieht. Außerdem sollte `py-controller` vorher im offiziellen Repository stehen.

## Was geprüft ist und was nicht

**In Quellcode oder Doku gelesen (22.12.2026):** Python-Unterstützung, Speicherort von Alias und Verbindungsdaten, Admin-Proxy und Tab-Anzeige, fehlende Antwortfunktion im SDK, vollständige Objekte samt `common.custom` über simple-api, Repository-Status von `py-controller`.

**Ausgeführt:** Auflösung aller Python-Pakete für 64-Bit-ARM und x86; die Prüfbefehle aus Stufe 0 mit Beispieldaten.

**Noch nicht ausprobiert:** alles auf einem echten ioBroker, insbesondere die Befehle aus Stufe 0, der Mini-Adapter ohne Prozess und die Installation von Pango.

## Quellen

- [Python-Adapter: Vertrag des js-controllers](https://github.com/ioBroker/ioBroker.js-controller/blob/master/doc/PYTHON.md) und [Changelog](https://github.com/ioBroker/ioBroker.js-controller/blob/master/CHANGELOG.md)
- [py-controller](https://github.com/ioBroker/ioBroker.py-controller), [Python-SDK](https://github.com/ioBroker/iobroker-python), [Beispieladapter](https://github.com/ioBroker/ioBroker.pyexample)
- [influxdb-Adapter](https://github.com/ioBroker/ioBroker.influxdb)
- [Admin-Proxy für Tabs](https://github.com/ioBroker/ioBroker.admin/blob/master/src/lib/instanceProxy.ts)
- [simple-api](https://github.com/ioBroker/ioBroker.simple-api), [Auswahldialog als Web-Komponente](https://github.com/ioBroker/iobroker-webcomponent-selectid-dialog)
- [Anforderungen an veröffentlichte Adapter](https://github.com/ioBroker/ioBroker.repositories)
- [Takumi](https://github.com/kane50613/takumi)
