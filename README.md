# Spanwerk

**Verwaltung von NC-Programmen, Rüstplänen und Fertigungsdaten für kleine CNC-Betriebe.**
Mehr als ein Windows-Explorer, viel weniger Aufwand als ein Konzern-PLM: Dateien liegen strukturiert nach
**Kunde › Projekt › Auftrag**, jede Änderung ist eine nachvollziehbare **Revision**, und an die Maschine geht nur ein **freigegebener Stand**.

## Schnellstart

Voraussetzung: **Node.js ab 22.5**. Es gibt keine weiteren Abhängigkeiten und kein `npm install`.

```bash
npm run seed     # optional: Demo-Daten laden
npm start        # http://localhost:3000
```

| Benutzer | Passwort | Rolle |
|---|---|---|
| `admin` | `admin` | Administrator (beim ersten Start angelegt, Passwort bitte sofort ändern) |
| `mueller`, `schmidt` | `demo1234` | NC-Programmierer / AV (nur mit Demo-Daten) |
| `werker` | `demo1234` | Maschinenbediener (nur mit Demo-Daten) |

Konfiguration über Umgebungsvariablen: `PORT` (3000), `HOST` (0.0.0.0), `DATA_DIR` (./data), `MAX_UPLOAD_MB` (200).

## Funktionen

**Ablage & Struktur**
- Baum Kunde › Projekt › Auftrag (Teilenummer, Werkstoff, Stückzahl, Termin, Status) und dazu ein Bereich „Allgemein“ für Standardmakros, Messzyklen und Vorlagen
- Dokumenttypen: NC-Programm, Rüstplan, Zeichnung, CAD/CAM, Dokument, Sonstiges; Zuordnung zu Maschinen
- Upload per Drag & Drop. Ein bereits vorhandener Dateiname wird automatisch als **neue Revision** erkannt
- Dateien werden inhaltsadressiert gespeichert (SHA-256): bitgenau, doppelte Inhalte belegen keinen Platz
- Import einer bestehenden Ordnerablage (siehe unten)

**Versionierung & Freigabe**
- Fortlaufende Versionen (V1, V2, …). Bei der Freigabe vergibt das System einen **Änderungsindex** (A, B, C, …)
- Workflow: *Entwurf → In Prüfung → Freigegeben* (oder *Abgelehnt* mit Begründung). Der vorherige Stand wird automatisch *Ersetzt*
- **Vier-Augen-Prinzip**: Eigene Revisionen kann man nicht selbst freigeben. Für Ein-Mann-Betriebe lässt es sich abschalten
- **Auschecken/Einchecken**: Ein gesperrtes Dokument kann nur sein Bearbeiter ändern
- Ein Admin kann eine Freigabe zurückziehen, z. B. bei einem Fehler im Programm
- **Lückenloser Verlauf**: Jede Aktion wird mit Benutzer und Zeit protokolliert

**NC-spezifisch**
- NC-Viewer mit Syntax-Hervorhebung (Heidenhain Klartext, Siemens, Fanuc/ISO) und Steuerungserkennung
- **Werkzeugliste** wird automatisch aus `TOOL CALL`, `T12 M6` und `T="NAME"` gelesen, inklusive Kommentar und Drehzahl
- **Revisionsvergleich** Seite an Seite mit Markierung der geänderten Zeichen (z. B. `F200 → F150`) und der Option „Leerzeichen ignorieren“
- Latin-1-Dateien (Umlaute in alten Steuerungsdateien) werden richtig gelesen
- Volltextsuche über alle Programme: `T12` findet auch `TOOL CALL 12`, außerdem z. B. `G54` oder `CYCL DEF 200`, mit Sprung zur Zeile

**Rüstpläne**
- Strukturiertes Formular: Maschine, Spannmittel, Nullpunkt, Rohteil, Werkzeuge (Platz, Länge, Radius, Aufnahme), Rüstschritte, Prüfmerkmale
- Werkzeuge lassen sich **aus den verknüpften NC-Programmen übernehmen**
- Rüstpläne durchlaufen dieselbe Versionierung und Freigabe wie Programme
- Druckansicht für die Maschine

**Werkstatt**
- **Werkstattansicht** (Schalter oben rechts): Es werden nur freigegebene Stände angezeigt
- Die Rolle *Maschinenbediener* sieht nur freigegebene Stände. Das prüft auch der Server, nicht nur die Oberfläche
- Bediener können Rückmeldungen und Einfahrnotizen zu einer Revision schreiben und den Auftragsstatus setzen

## Bestehende Ordner übernehmen

```bash
node --no-warnings import.js "D:\CNC\Kunden" --dry-run     # erst ansehen
node --no-warnings import.js "D:\CNC\Kunden" --released    # importieren, Stände direkt als Index A freigeben
```

Erwartete Struktur: `<Kunde>/<Projekt>/<Auftrag>/Dateien…`. Namen wie `K-1001 Hydrotec` werden in Nummer und Name zerlegt.
Dateien in tieferen Unterordnern landen beim Auftrag, der Unterordnerpfad wird als Schlagwort übernommen.

## Technik

- `server.js`: HTTP-Server und REST-API (Node.js-Standardbibliothek)
- `db.js`: SQLite über das eingebaute `node:sqlite`, Schema, Passwort-Hashing (scrypt), Dateiablage
- `public/`: Oberfläche als Single-Page-App in reinem JavaScript, ohne Build-Schritt; `nc.js` enthält Highlighter, Werkzeug-Parser und Diff (Myers)
- Sicherheit: Session-Cookies (HttpOnly, SameSite), CSRF-Header, Content-Security-Policy, Downloads mit `nosniff` und Sandbox, Rechteprüfung serverseitig
- Daten: `data/spanwerk.db` und `data/blobs/`. **Backup = diesen Ordner sichern** (am besten bei gestopptem Server oder mit `sqlite3 .backup`)

```bash
npm test   # End-to-End-Test der API und der NC-Funktionen
```

## Mögliche nächste Schritte

- DNC-Übertragung an die Maschinen (Netzwerkfreigabe/FTP der Steuerung, serielle Schnittstelle)
- Rückspielen geänderter Programme von der Maschine mit automatischem Vergleich
- Werkzeugverwaltung (Werkzeugstamm, Abgleich mit dem Magazin)
- Anmeldung über Windows/Active Directory (LDAP), Betrieb als Windows-Dienst
- Fotos direkt im Rüstplan, Export als PDF, QR-Code am Auftrag für den schnellen Aufruf an der Maschine
- Erstmusterprüfberichte (EMPB) und Prüfprotokolle zum Auftrag
