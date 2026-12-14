# Praxisraum – Architektur

Praxisraum soll mit **derselben Architektur** in drei Betriebsarten laufen: als Einzelplatzlösung auf dem Notebook einer Therapeutin oder eines Therapeuten, als Server im Netzwerk einer Gruppenpraxis und als SaaS über das Internet. Sensible Daten werden auf Feldebene verschlüsselt. Lokal und im eigenen Netzwerk entscheidet die Praxis, ob sie die Verschlüsselung nutzt.

Dieses Dokument beschreibt die Zielarchitektur, die getroffenen Entscheidungen und den Umsetzungsstand.

## 1. Entscheidungen im Überblick

| Thema | Entscheidung |
|---|---|
| Betriebsarten | Ein Programm, drei Betriebsprofile: `local`, `lan`, `saas` (Abschnitt 2). |
| Mandantentrennung | Eine SQLite-Datei je Praxis, dazu eine zentrale Registry ohne Patientendaten. |
| Datenbank | SQLite in allen Betriebsarten. Der Zugriff läuft über eine Speicherschicht, damit Postgres später möglich bleibt. |
| Datenmodell | Relational mit eigenen Tabellen je Fachobjekt, Fremdschlüsseln und einer Revision je Datensatz. |
| Verschlüsselung | Auf Feldebene, nur für sensible Felder, über ein einheitliches Speicherformat mit den Modi `none` und `aead`. |
| Ort der Entschlüsselung | **Auf dem Server**, mit Schlüsseln, die nur mit dem Passwort eines Benutzers geöffnet werden (Abschnitt 3). |
| Pflicht zur Verschlüsselung | `local` und `lan`: wählbar. `saas`: immer aktiv. |
| Rechnungsversand | Mit Kennwort verschlüsseltes PDF (AES-256) und/oder Download-Link mit 24 Stunden Gültigkeit. Das Kennwort erhält der Patient über einen anderen Kanal. |
| SaaS ohne Einsicht des Betreibers | Späterer Ausbau mit Entschlüsselung im Client (Abschnitt 10). Das Speicherformat ist darauf vorbereitet. |

## 2. Betriebsarten

```mermaid
flowchart LR
    subgraph Gemeinsam["Gleicher Code in allen Betriebsarten"]
        UI["React-Oberfläche"]
        API["Node.js/Express-API mit Fachlogik"]
        Store["Speicherschicht mit Feldverschlüsselung"]
        Reg[("Registry: Praxen, Logins, Sitzungen")]
        T1[("Praxis A.sqlite")]
        T2[("Praxis B.sqlite")]
        UI --> API --> Store
        Store --> Reg
        Store --> T1
        Store --> T2
    end
```

| | `local` (Notebook) | `lan` (Gruppenpraxis) | `saas` |
|---|---|---|---|
| Erreichbar unter | nur `127.0.0.1` | Praxisnetz, TLS verpflichtend | Internet, TLS verpflichtend |
| Praxen je Installation | genau eine | genau eine | viele |
| Benutzer | in der Regel einer | mehrere | mehrere je Praxis |
| Verschlüsselung | wählbar | wählbar | immer aktiv |
| Einrichtung der Praxis | automatisch beim ersten Start | Einrichtungsassistent oder Kommandozeile | Provisionierung durch den Betreiber |
| Betrieb | Therapeut/in | Praxis oder deren IT-Dienstleister | Betreiber als Auftragsverarbeiter |
| Demo-Modus | aus | aus | aus, nur ausdrücklich für Vorführungen |

Eine Installation mit einer Praxis ist im Code kein Sonderfall: Sie ist eine Registry mit genau einem Mandanten. Das Profil steuert nur Bindungsadresse, Pflicht zu TLS und Verschlüsselung, Provisionierung und Demo-Modus.

**Umgesetzt (Phase 6).** `PRAXIS_PROFILE` wählt das Profil; Standard ist `local`. Die Prüfung steckt in [`config/profile.js`](config/profile.js). Eine unzulässige Kombination bricht den Start mit einer Meldung ab, die sagt, was zu ändern ist.

| | `local` | `lan` | `saas` |
|---|---|---|---|
| Bindung | nur Loopback; jede andere Adresse ist ein Fehler | `0.0.0.0` mit eigenem Zertifikat, sonst `127.0.0.1` hinter einem TLS-Proxy | wie `lan` |
| TLS | – | `TLS_CERT_FILE`/`TLS_KEY_FILE` (Server spricht HTTPS selbst) oder Proxy auf demselben Rechner; ein Proxy auf einem anderen Rechner nur mit `ALLOW_PLAIN_HTTP_BEHIND_PROXY=1` | wie `lan` |
| `PUBLIC_URL` | optional (localhost oder HTTPS), nötig für öffentliche Links | Pflicht, HTTPS | Pflicht, HTTPS |
| Host-Prüfung | nur `localhost`, `127.0.0.1`, `[::1]` (Schutz gegen DNS-Rebinding) | – | – |
| Praxen | genau eine; Anmeldung ohne Praxiskennung | genau eine; Anmeldung ohne Praxiskennung | viele, Anmeldung mit Praxiskennung |
| Einrichtung | Assistent im Browser | Assistent mit einmaligem Code aus der Serverkonsole, oder Kommandozeile | nur Kommandozeile |
| Verschlüsselung | wählbar, im Assistenten vorgewählt | wie `local` | Pflicht: `create` schaltet sie ein, Ausschalten wird abgelehnt, der Server startet nicht mit unverschlüsselten Praxen (`enable-encryption` stellt bestehende um) |
| Zwei-Faktor-Anmeldung | wählbar je Praxis | wählbar je Praxis | Pflicht |
| Rechnungsversand | nur geschütztes PDF im Anhang | wie `local` | geschütztes PDF im Anhang oder Download-Link (Kennwort wählbar) |
| Demo | nur mit `DEMO=1` | nicht erlaubt | nur mit `DEMO=1` |
| Serverschlüssel | `~/.config/praxisraum/server.key`, beim ersten Start erzeugt | wie `local` | `SERVER_KEY_FILE` Pflicht, vom Betreiber bereitgestellt |

Der **Einrichtungscode** im Profil `lan` verhindert, dass jemand anderer im Praxisnetz die frisch installierte Praxis zuerst einrichtet und damit Praxisleitung wird. Er steht nur in der Konsole bzw. im Dienstprotokoll des Servers und verfällt mit der Einrichtung. Fehlversuche zählen wie beim Login.

## 3. Entschlüsselung auf dem Server

Die Fachlogik (PDF-Erzeugung, Tarife, Rechnungsstatus, Bankabgleich, Dashboard, OCR, SMS-Erinnerungen) läuft auf dem Server und braucht Klartext. Deshalb entschlüsselt der Server, aber nur mit Schlüsseln, die ein angemeldeter Benutzer freigibt:

1. Jede Praxis hat einen zufälligen **Praxisschlüssel**.
2. Der Praxisschlüssel liegt **für jeden Benutzer einzeln verpackt** in der Praxisdatenbank, geschützt mit einem Schlüssel, der aus dem Passwort des Benutzers abgeleitet ist.
3. Beim Login leitet der Server den Benutzerschlüssel ab, entpackt den Praxisschlüssel und hält ihn **nur im Arbeitsspeicher**, solange eine Sitzung dieser Praxis aktiv ist.
4. Ohne aktive Sitzung kann der Server die sensiblen Felder nicht lesen.

**Wogegen das schützt:** gestohlene Datenbankdateien, Backups und Speichermedien, ein verlorenes Notebook ohne laufende Sitzung, versehentlich offengelegte Kopien und Protokolle.

**Wogegen das nicht schützt:** Wer den laufenden Server kontrolliert, kann Schlüssel und Klartext abgreifen, solange Benutzer angemeldet sind, und durch veränderten Servercode auch Passwörter mitschreiben. Lokal und im Praxisnetz ist der Betreiber die Praxis selbst, das Risiko liegt also bei ihr. Im SaaS sind es der Betreiber, sein Hosting-Anbieter und jeder, der den Server übernimmt. Bietet Praxisraum SaaS an, muss das offen kommuniziert werden. Soll der Betreiber technisch keine Einsicht haben, ist der Ausbau aus Abschnitt 10 nötig.

**Damit der Ausbau ohne Schemaänderung möglich bleibt:**

- Kryptografie liegt ausschließlich in [`crypto/`](crypto) und in der Speicherschicht ([`db/fields.js`](db/fields.js)). Alle Verfahren (AES-256-GCM, HKDF-SHA-256, HMAC-SHA-256, X25519) gibt es auch in WebCrypto, das Format ist byteweise dokumentiert. Der Server nutzt `node:crypto` synchron, weil die Speicherschicht in synchronen SQLite-Transaktionen arbeitet und ein `await` mitten in einer Transaktion fremde Anfragen hineinlassen würde. Nur scrypt fehlt in WebCrypto und braucht im Browser später eine Bibliothek.
- Die Fachlogik erhält entschlüsselte Objekte und hängt nicht von Express oder SQL ab, damit sie später im Client laufen kann.
- Schlüsselhierarchie und Speicherformat sind bereits so angelegt, wie der Client sie später braucht.

## 4. Datenmodell und Feldklassifikation

Jede Spalte wird in [`db/schema.js`](db/schema.js) einer Klasse zugeordnet. [`test/schema.test.js`](test/schema.test.js) schlägt fehl, wenn eine Tabelle oder Spalte keine Klasse hat.

| Klasse | Inhalt | Speicherung |
|---|---|---|
| **Struktur** | IDs, Fremdschlüssel, Zeitstempel, Status, Revisionen, Rechnungsnummern | Klartext, nötig für Integrität, Sortierung und Sperren |
| **Allgemein** | Einstellungen ohne Geheimnisse, Fragebogenvorlagen, Tarife, Praxisanschrift | Klartext |
| **Sensibel** | Patientenstammdaten, Verlauf, Befunde, Fotos, Dokumente, Scans, OCR-Text, Fragebogenantworten, Unterschriften, Rechnungsinhalte, Rechnungsdokumente, Mailtexte, Bankbuchungstexte, IBAN, OAuth-Tokens | Verschlüsselungsformat aus Abschnitt 5 |
| **Versand** | Rufnummern in SMS-Versandaufträgen | Klartext, damit der Versand ohne entsperrte Praxis läuft (Abschnitt 5) |
| **Token** | Rechnungsdateien hinter Download-Links | immer verschlüsselt, mit einem Schlüssel aus dem Link selbst (Abschnitt 7) |

Leicht zu übersehen sind:

- **Geheimnisse in den Einstellungen.** Das Google-Refresh-Token lag früher in `settings`; seit Migration 4 liegt es verschlüsselt in `secrets`.
- **Kopien von Inhalten.** `sent_mail` (Mailtext und PDF), `invoice_documents` (Patientenanschrift), `bank_bookings.body` und Fragebogeneinladungen enthalten Patientendaten.
- **Metadaten.** Zeitstempel und Zuordnungen wie „Notiz gehört zu Patient X“ bleiben Klartext. Sie verraten Häufigkeit und Umfang einer Behandlung, aber keine Inhalte. Das wird bewusst akzeptiert und in der Datenschutzdokumentation beschrieben.
- **Fragebogenvorlagen.** Sie gelten als allgemein. Sehr spezifische Vorlagen können Hinweise auf Behandlungsschwerpunkte geben.

**Folgen für das relationale Modell.** Auf verschlüsselten Feldern kann SQLite nicht filtern, sortieren, summieren oder Eindeutigkeit prüfen. Beträge für Auswertungen bleiben deshalb als Strukturdaten im Klartext, oder die Auswertung läuft nach dem Entschlüsseln. Für exakte Suche, etwa die IBAN beim Bankabgleich, gibt es einen **Suchindex** aus einem HMAC mit eigenem Schlüssel. Volltextsuche läuft über die entschlüsselten Daten im Arbeitsspeicher.

Patienten, Termine, Verlaufseinträge und Rechnungen haben eine **Revision**, die bei jeder Änderung steigt. Schickt der Client die Revision mit, auf der seine Änderung beruht, speichert der Server nur, wenn der Datensatz seitdem unverändert ist, sonst antwortet er mit 409. Das Frontend schickt die Revision bereits mit, weil seine Formulare den gelesenen Datensatz übernehmen. Das verhindert, dass sich mehrere Benutzer gegenseitig überschreiben, und ist später die Grundlage für die Synchronisierung.

**Aufbau seit Migration 2.** Die frühere Sammeltabelle `records` (eine JSON-Spalte für alles) ist aufgelöst in `patients`, `appointments`, `findings`, `invoices`, `invoice_sessions` und `invoice_positions`. Abhängige Daten (Fotos, SMS-Status, Fragebögen, Einladungen, Rechnungsdokumente) verweisen per Fremdschlüssel darauf und werden beim Löschen mitgelöscht. Beträge stehen in Cent. Die API liefert weiterhin dieselben Objekte wie zuvor, die Zuordnung liegt in [`db/entities.js`](db/entities.js). Felder aus Altbeständen ohne eigene Spalte bleiben in der Spalte `legacy` erhalten. Die Umstellung bricht ohne Änderungen ab, wenn sie verwaiste Datensätze findet, etwa einen Termin ohne Patient.

### Dokumente und Import von Patientenordnern

**Umgesetzt (Phase 8).** Jede Akte hat einen Bereich „Dokumente“ für beliebige Dateien: Bilder, PDF, Word, Pages und alles andere. Code: [`documents.js`](documents.js) (Routen), [`db/documents.js`](db/documents.js) (Speicher), [`patient-import.js`](patient-import.js) (Namenserkennung, von Server und Oberfläche genutzt), [`src/documents.jsx`](src/documents.jsx).

- **Speicherung.** `patient_documents` enthält Dateiname, Inhalt und SHA-256 als sensible Spalten (im Modus `aead` verschlüsselt). Typ, Größe, Änderungsdatum der Datei und Importlauf sind Strukturdaten. Eine Datei darf höchstens 50 MB groß sein. Liegt dieselbe Datei (gleiche Prüfsumme) schon beim Patienten, wird sie nicht noch einmal gespeichert.
- **Ausliefern.** Im Browser angezeigt werden nur JPEG, PNG, GIF, WebP und PDF, und nur, wenn der Inhalt zum Typ passt. Alles andere wird als `application/octet-stream` heruntergeladen, damit eine hochgeladene HTML- oder SVG-Datei nie als Seite von Praxisraum läuft.
- **Vorschau.** Ein Klick auf den Dateinamen öffnet die Vorschau in der Akte; mit ← und → (oder den Pfeilknöpfen) blättert man durch alle Dokumente des Patienten. PDF, JPEG, PNG, GIF, WebP, AVIF und Text zeigt der Browser selbst ([`src/document-viewer.jsx`](src/document-viewer.jsx)). Für alles andere wandelt der Server um ([`document-preview.js`](document-preview.js), `GET /api/documents/:id/preview`): Office-Dateien (Word, Excel, PowerPoint, OpenDocument, Pages, Numbers, Keynote, RTF …) mit LibreOffice in ein PDF, HEIC/HEIF, TIFF und BMP in PNG. Fehlt LibreOffice, nutzt der Server am Mac Bordmittel (`textutil` für Word/RTF/ODT, `sips` für Bilder, Quick Look für den Rest) und liest alte `.doc`-Dateien als Text; der Browser zeigt `.docx` (mammoth), `.odt`, `.xlsx`/`.ods`, RTF und die eingebettete Pages-Vorschau vereinfacht selbst an. Was dann noch übrig bleibt, hat keine Vorschau, nur den Download. Für die Umwandlung schreibt der Server eine entschlüsselte Kopie in einen eigenen temporären Ordner (Rechte 0700, Datei 0600) und löscht ihn sofort danach; LibreOffice läuft mit eigenem Profil und immer nur einmal gleichzeitig. Ergebnisse bleiben bis 64 MB im Arbeitsspeicher, damit das Blättern schnell ist; Löschen und „Import rückgängig“ entfernen sie dort. Umgewandeltes HTML erscheint nur in einem `iframe` mit `sandbox` und einer Content-Security-Policy ohne Skripte und ohne Netz.
- **Berechtigung.** Dokumente gelten als klinische Inhalte (`clinical`): Behandelnde und Praxisleitung sehen sie, die Verwaltung nicht. Eine Akte mit Dokumenten lässt sich wie eine mit Verlauf oder Rechnungen nicht löschen.
- **Import.** Unter „Einstellungen“ → „Patientenordner importieren“ (Berechtigung `settings`, also nur Praxisleitung) wählt man einen lokalen Ordner mit einem Unterordner je Patient. Ordner aus iCloud Drive, Google Drive für den Desktop oder OneDrive werden ebenso gewählt; eine direkte Anbindung der Cloud-Dienste gibt es bewusst nicht (iCloud hat keine offizielle Schnittstelle, Google verlangt für den Lesezugriff auf Drive eine Prüfung der App). Der Browser liest die Dateien, zeigt eine Vorschau und lädt dann jede Datei einzeln hoch. So funktioniert der Import in allen Profilen und mit entsperrter Verschlüsselung.
- **Namen.** Der Normalfall ist „Vorname Nachname“. [`patient-import.js`](patient-import.js) erkennt außerdem „Nachname, Vorname“, „Nachname Vorname“ (über eine Liste häufiger Vornamen oder einen groß geschriebenen Nachnamen), Anreden und Titel sowie ein Geburtsdatum oder -jahr im Ordnernamen. Vorhandene Akten werden ohne Rücksicht auf Reihenfolge, Groß- und Kleinschreibung, Akzente und Umschreibungen (ue für ü) gefunden; bei mehreren Treffern entscheidet das Geburtsdatum oder die Praxisleitung in der Vorschau. Unsichere Fälle sind dort markiert und lassen sich korrigieren.
- **Übersprungen** werden Dateien direkt im gewählten Ordner, Systemdateien (`.DS_Store`, `Thumbs.db`, `desktop.ini`), temporäre Office-Dateien, nicht heruntergeladene iCloud-Platzhalter (`.name.icloud`), Google-Docs-Verknüpfungen (`.gdoc`) ohne Inhalt, leere und zu große Dateien. Die Vorschau und der Bericht listen sie auf.
- **Fotos** (JPEG, PNG, WebP, GIF, HEIC/HEIF, TIFF, BMP, AVIF) kommen zu den Sitzungsfotos ([`import-media.js`](import-media.js)). Der Server speichert sie als JPEG, richtig gedreht, mit höchstens 3000 Pixeln und ohne Metadaten. Für die Gruppierung nach Aufnahmetag dient das EXIF-Datum, ersatzweise das Änderungsdatum der Datei. Hat der Import aus einem Dokument einen Eintrag für diesen Tag erzeugt, werden die Fotos dort angehängt. Sonst stehen sie direkt in der Patientenakte mit Datum in `session_photos` (Migration 10). Doppelte Fotos erkennt `imported_photos.sha256` (sensibel). Ein nicht lesbares Bild wird unverändert ein Dokument.
- **Verlauf extrahieren** (auswählbar). Textdokumente (Word `.docx`/`.doc`, Pages, OpenDocument, RTF, Text) werden zusätzlich gelesen ([`document-text.js`](document-text.js); Pages über [`iwork-text.js`](iwork-text.js), notfalls LibreOffice) und in Verlaufseinträge zerlegt ([`history-blocks.js`](history-blocks.js)): Ein Block beginnt mit einer Zeile, die mit einem Datum anfängt („22. 02. 2023“, „08.03.23“, „8. März 2023“, „2023-03-08“); Text in derselben Zeile hinter dem Datum gehört dazu, ein Datum mitten in einer Zeile beginnt keinen Block. Daten in der Zukunft oder vor 1950 zählen nicht. Text vor dem ersten Block wird als „Vorgeschichte“ am Tag des ersten Blocks übernommen; ohne Datumsblock wird das ganze Dokument ein Eintrag am Änderungsdatum der Datei. Einträge über 20 000 Zeichen werden geteilt. Die Einträge haben die Art `note` („Verlaufsnotiz“): Sie stehen im Verlauf, sind keine Sitzungen, werden nicht verrechnet und erscheinen nicht unter „Befunde“. Das Dokument selbst liegt weiterhin unter „Dokumente“. Google Docs liegen im Drive-Ordner nur als `.gdoc`-Verknüpfung ohne Inhalt und müssen vorher als Word-Datei heruntergeladen werden.
- **Rückgängig.** Jeder Lauf steht in `imports`, die von ihm angelegten Patienten in `import_patients`, seine Verlaufseinträge in `import_findings` (Migration 9). Rückgängig entfernt die Dokumente, Verlaufseinträge und Fotos des Laufs und die neu angelegten Patienten, außer bei denen inzwischen etwas anderes erfasst wurde.

## 5. Verschlüsselung auf Feldebene

Umgesetzt in Phase 4. Die Praxisleitung schaltet die Verschlüsselung unter „Benutzer & Rollen“ ein oder aus; der Einrichtungsassistent schlägt sie vor. Im Profil `saas` ist sie Pflicht (Abschnitt 2).

### Speicherformat

Verschlüsselt werden alle Spalten der Klasse **sensibel** aus [`db/schema.js`](db/schema.js). Ein verschlüsselter Wert ist ein BLOB ([`crypto/envelope.js`](crypto/envelope.js)):

| Teil | Länge | Inhalt |
|---|---|---|
| Kennung | 4 Byte | `00 50 52 58` („\0PRX“) |
| Formatversion | 1 Byte | `1` |
| Modus | 1 Byte | `1` = `aead` (AES-256-GCM mit Datenschlüssel), `2` = `inbox` (X25519 + HKDF-SHA-256 + AES-256-GCM, nur mit dem öffentlichen Schlüssel der Praxis verschlüsselt) |
| Werttyp | 1 Byte | `0` Text (UTF-8), `1` Bytes |
| Schlüssel-ID | 4 Byte | Zeile in `practice_keys` |
| nur `inbox` | 32 Byte | flüchtiger öffentlicher Schlüssel des Absenders |
| Nonce | 12 Byte | zufällig |
| Nutzdaten | Rest | Chiffrat, danach 16 Byte Tag (wie WebCrypto) |

- **Modus `none` hat keinen Kopf.** Ein Wert ohne Kennung ist Klartext. Klartext steht als Text in der Spalte, Bilder und PDFs beginnen nie mit einem Nullbyte gefolgt von „PRX“. Gelesen werden immer beide Formen; deshalb sind gemischte Zustände während eines Wechsels unproblematisch und das Schema ist in beiden Modi gleich.
- **Zusätzlich authentifiziert** sind der ganze Kopf und der Kontext aus Praxis-ID, Tabelle, Spalte und Zeilenschlüssel (`rowKeys` in `db/schema.js`, bei Bankbuchungen Konto, Fingerabdruck und Vorkommen). Ein Wert, der in eine andere Zeile, Spalte oder Praxis kopiert wird, lässt sich nicht mehr öffnen; das prüft ein Test.
- **Große Anhänge** (Fotos, PDFs) werden derzeit als Ganzes verschlüsselt. Sie sind auf 7 MB begrenzt; das Format lässt eine blockweise Variante als neuen Modus zu.

### Schlüsselhierarchie

```mermaid
flowchart LR
    PW["Passwort des Benutzers"] -->|"scrypt, eigener Salt"| UK["Benutzerschlüssel"]
    RK["Wiederherstellungsschlüssel"] -->|"HKDF"| RKK["Schlüssel zum Entpacken"]
    UK -->|"entpackt"| PK["Praxisschlüssel"]
    RKK -->|"entpackt"| PK
    PK -->|"entpackt"| DK["Datenschlüssel"]
    PK -->|"entpackt"| IK["Indexschlüssel"]
    PK -->|"entpackt"| IB["privater Inbox-Schlüssel"]
    DK -->|"verschlüsselt"| F["Sensible Felder"]
    IK -->|"HMAC"| FP["Fingerabdrücke von Bankbuchungen"]
```

- **Tabellen:** `key_wraps` enthält je Benutzer eine mit seinem Passwort verpackte Kopie des Praxisschlüssels sowie die Kopie für den Wiederherstellungsschlüssel. `practice_keys` enthält Daten-, Index- und Inbox-Schlüssel, verpackt mit dem Praxisschlüssel. Alles liegt in der Praxisdatenbank, damit eine Sicherung der Praxisdatei mit einem Passwort oder dem Wiederherstellungsschlüssel für sich allein lesbar ist.
- **Login und Verschlüsselung sind getrennt.** Der Login-Hash in der Registry und der Benutzerschlüssel entstehen mit verschiedenen Salts. Der gespeicherte Login-Hash hilft nicht beim Entschlüsseln.
- **Ein Datenschlüssel je Praxis** statt je Akte. Die Schlüssel-ID steht in jedem Wert; Schlüssel je Akte (für gezieltes Löschen und die Entschlüsselung im Client) können später ohne Formatänderung dazukommen.
- **Wiederherstellungsschlüssel:** 256 Bit, angezeigt als 13 Gruppen zu vier Zeichen (Crockford-Base32). Er wird beim Einschalten einmal angezeigt und kann von der Praxisleitung neu erzeugt werden; der alte wird dabei ungültig.
- **Suchindex:** Bankbuchungen werden über einen Fingerabdruck ihrer festen Angaben erkannt. Im Modus `aead` ist er ein HMAC mit dem Indexschlüssel, damit er nicht als Prüfwert für vermutete Buchungen dient. Weitere Suchen laufen nach dem Entschlüsseln im Arbeitsspeicher.

### Alle Schlüssel im Überblick

Bis auf den Inbox-Schlüssel sind alle Schlüssel **symmetrisch**: Derselbe Schlüssel ver- und entschlüsselt. Ein Schlüsselpaar braucht es nur, wo jemand verschlüsseln soll, der nicht entschlüsseln darf.

| Schlüssel | Art | Entsteht | Liegt | Schützt |
|---|---|---|---|---|
| Benutzerschlüssel (KEK) | symmetrisch, 256 Bit | bei jeder Anmeldung per scrypt aus Passwort und eigenem Salt | nirgends, nur kurz im Arbeitsspeicher | die Kopie des Praxisschlüssels in `key_wraps` (AES-256-GCM) |
| Wiederherstellungsschlüssel | symmetrisch, 256 Bit | zufällig beim Einschalten, per HKDF zum KEK | nur auf Papier bei der Praxis | seine Kopie des Praxisschlüssels in `key_wraps` |
| Praxisschlüssel | symmetrisch, 256 Bit | zufällig beim Einschalten | verpackt in `key_wraps`, entsperrt im Arbeitsspeicher | die Schlüssel in `practice_keys` |
| Datenschlüssel | symmetrisch, 256 Bit | zufällig | verpackt in `practice_keys` | sensible Felder (AES-256-GCM) |
| Indexschlüssel | symmetrisch, 256 Bit | zufällig | verpackt in `practice_keys` | Fingerabdrücke von Bankbuchungen (HMAC-SHA-256, kein Verschlüsseln) |
| Inbox-Schlüsselpaar | **asymmetrisch**, X25519 | zufällig | öffentlicher Teil offen, privater Teil verpackt in `practice_keys` | Fragebogenantworten, die bei gesperrter Praxis eingehen |
| Serverschlüssel | symmetrisch, 256 Bit | beim ersten Start (`local`, `lan`) oder vom Betreiber (`saas`) | Datei außerhalb von `DATA_DIR` | per HKDF den Schlüssel für die TOTP-Geheimnisse in der Registry |
| Download-Schlüssel | symmetrisch, 256 Bit | je Link per HKDF aus Token, Praxis und Link-ID | der Token steht im Link im Mail-Ausgang, öffentlich wird er über seinen SHA-256 aufgelöst | die Rechnung in `downloads` (nur `saas`) |
| PDF-Kennwort | Kennwort, 80 Bit | zufällig je Patientenakte | `patient_secrets`, mit dem Datenschlüssel verschlüsselt | Rechnungs-PDF (AES-256, Revision 6) |
| API-Schlüssel des Zahlungsanbieters | Zugangsdaten | beim Anbieter erzeugt, in den Einstellungen eingegeben | `secrets`, mit dem Datenschlüssel verschlüsselt | Zugriff auf das Konto bei Stripe, Viva oder SumUp (Abschnitt 7) |

Nicht von der Anwendung verwaltet: Das **TLS-Zertifikat** im Profil `lan` (`TLS_CERT_FILE`, `TLS_KEY_FILE`) ist ebenfalls ein Schlüsselpaar. Es schützt nur die Verbindung zwischen Browser und Server, nicht die gespeicherten Daten.

Der Inbox-Schlüssel wird nur gebraucht, solange die Praxis gesperrt ist ([`db/fields.js`](db/fields.js), `sealForPractice`). Ist sie entsperrt, verschlüsselt der Server Antworten direkt mit dem Datenschlüssel. Weitere Schlüsselpaare, etwa eines je Benutzer oder Gerät für die Freigabe des Praxisschlüssels ohne gemeinsames Geheimnis, kämen erst mit der Entschlüsselung im Client (Abschnitt 10).

### Entsperren und Sperren

- Die **Anmeldung** entsperrt die Praxis: Aus dem Passwort entsteht der Benutzerschlüssel, er entpackt den Praxisschlüssel, dieser die übrigen Schlüssel. Sie liegen dann nur im Arbeitsspeicher ([`crypto/vault.js`](crypto/vault.js)).
- **Gesperrt** wird, sobald es keine gültige Sitzung der Praxis mehr gibt (Abmelden, Ablauf, Deaktivierung), und bei jedem Neustart. Sitzungen überleben einen Neustart; die Oberfläche fragt dann nach dem Passwort („Praxisdaten entsperren“). Bis dahin antwortet der Server mit 423, außer für Entsperren, das eigene Konto und den Status der Verschlüsselung.
- **Neue Benutzer** und von der Praxisleitung gesetzte Passwörter bekommen sofort eine Schlüsselkopie. Wer das eigene Passwort ändert, verpackt die Kopie neu; das geht auch bei gesperrter Praxis, weil das bisherige Passwort die alte Kopie öffnet. Deaktivierte Benutzer verlieren ihre Kopie.
- **Ohne passende Kopie** (z. B. nach `reset-password` auf der Kommandozeile) bekommt ein Benutzer eine neue Kopie, sobald er sich anmeldet, während jemand anderes die Praxis entsperrt hat. Sonst entsperrt er mit seinem Passwort und dem Wiederherstellungsschlüssel. Ein Passwort-Reset durch einen Administrator ersetzt den Wiederherstellungsschlüssel nicht.
- Wer Zugriff auf den laufenden Server hat, kann einen Benutzer anlegen, sobald die Praxis entsperrt ist. Das entspricht dem in Abschnitt 3 beschriebenen Grenzfall.

### Wechsel des Modus

Einschalten erzeugt alle Schlüssel, schreibt die Fingerabdrücke der Bankbuchungen in derselben Transaktion um und stellt sofort auf `aead`; neue Werte werden ab dann verschlüsselt. Die bestehenden Werte schreibt ein Hintergrundjob in Schritten von 25 Zeilen um, jeder Schritt in einer eigenen Transaktion. Er läuft nur bei entsperrter Praxis und setzt nach einem Neustart beim nächsten Entsperren fort. Ausschalten läuft umgekehrt; am Ende werden alle Schlüssel gelöscht. Der Fortschritt steht unter „Benutzer & Rollen“.

### Hintergrundaufgaben ohne entsperrte Praxis

- **SMS-Erinnerungen** lesen nur noch **Versandaufträge** (`sms_jobs`): Termin-ID und Rufnummer im Klartext, angelegt und aktualisiert beim Speichern von Termin oder Patient, gelöscht nach dem Versuch oder wenn die Einwilligung entfällt. Der Text ist neutral (Datum und Uhrzeit). Die Rufnummer ist deshalb in der Klassifikation als eigene Klasse **Versand** geführt.
- **Öffentliche Fragebögen** brauchen nur Strukturdaten des Patienten. Kommt eine Antwort bei gesperrter Praxis an, liegt sie mit dem öffentlichen Inbox-Schlüssel verschlüsselt in `inbox` und wird beim nächsten Entsperren in Akte und Verlauf übernommen. Der Server kann sie bis dahin selbst nicht lesen.
- Google-Kalender, Texterkennung, Rechnungs-PDFs und Mailversand laufen nur in Anfragen eines angemeldeten Benutzers.
- **Download-Links für Rechnungen** brauchen den Praxisschlüssel nicht. Die Datei ist mit einem Schlüssel aus dem Link verschlüsselt (Abschnitt 7).

### Grenzen des aktuellen Stands

- Klartext bleiben bewusst: IDs, Zeitstempel, Datumsangaben von Terminen und Rechnungen, Beträge, Rechnungsnummern, Status, Zuordnungen, Rufnummern in Versandaufträgen, Namen des Praxispersonals im Zugriffsprotokoll, Fragebogenvorlagen und Tarife.
- Das TOTP-Geheimnis in der Registry ist mit dem **Serverschlüssel** verschlüsselt, nicht mit dem Praxisschlüssel, weil es vor dem Entsperren gebraucht wird. Der Serverschlüssel liegt außerhalb von `DATA_DIR` (der Start bricht sonst ab), damit eine Kopie der Datenbanken ihn nicht enthält. Auf einem Notebook liegen beide trotzdem auf derselben Platte; dagegen hilft nur die Festplattenverschlüsselung des Betriebssystems. Geht der Serverschlüssel verloren, setzt `reset-mfa` die Zwei-Faktor-Anmeldung zurück.
- Eine Rotation des Praxisschlüssels gibt es noch nicht. Nach einem Verdacht auf Abfluss ist heute „ausschalten und wieder einschalten“ der Weg.
- Schemamigrationen laufen beim Öffnen der Datenbank, also ohne Schlüssel. Sie dürfen ab Migration 4 **keine Inhalte sensibler Spalten** mehr lesen oder umformen. Solche Änderungen laufen künftig wie der Moduswechsel als Job nach dem Entsperren.

## 6. Mehrbenutzerbetrieb

Umgesetzt in Phase 3 (Registry-Migration 2, Praxis-Migration 3).

- **Benutzer liegen in der Registry** (`users`), nicht in der Praxisdatenbank. Die Anmeldung muss den Benutzer finden, bevor eine Praxisdatenbank geöffnet ist, und vor dem Entsperren des Praxisschlüssels. Jeder Benutzer gehört genau zu einer Praxis (`tenant`); der Benutzername ist je Praxis eindeutig. Die verpackten Kopien des Praxisschlüssels liegen trotzdem in der Praxisdatenbank (`key_wraps`, je Benutzer-ID), damit eine Sicherung der Praxisdatei zusammen mit den Passwörtern oder dem Wiederherstellungsschlüssel für sich allein lesbar bleibt.
- **Sitzungen** gehören zu einem Benutzer. Deaktivieren, Passwort setzen und Passwort ändern beenden die übrigen Sitzungen dieses Benutzers.
- **Rollen** sind fest im Code (`auth/roles.js`):

  | Rolle | Patienten und Termine | Verlauf, Befunde, Anamnese, Fotos | Rechnungen, Zahlungen, Mail | Einstellungen, Tarife, Fragebogen | Benutzer, Protokoll |
  |---|---|---|---|---|---|
  | Praxisleitung (`owner`) | ja | ja | ja | ja | ja |
  | Therapeut/in (`therapist`) | ja | ja | ja | nur lesen, soweit nötig | nein |
  | Verwaltung (`office`) | ja | nein | ja | nur lesen, soweit nötig | nein |

  Der Server ordnet jede Route über eine zentrale Tabelle (`permissionFor` in `auth/routes.js`) einer Berechtigung zu. Eine Route ohne Eintrag ist verboten, damit neue Routen nicht versehentlich offen sind. Für die Verwaltung filtert `/api/data` Verlauf und Befunde auf die Termindaten ohne Inhalt. Die Oberfläche blendet nicht erlaubte Bereiche nur aus; maßgeblich ist der Server.
- **Schutz der Praxisleitung:** Die letzte aktive Praxisleitung kann weder deaktiviert noch herabgestuft werden; niemand kann sich selbst deaktivieren oder die eigene Rolle ändern.
- **Neue Benutzer** bekommen ein vorläufiges Passwort und müssen es bei der ersten Anmeldung ändern. Bis dahin sperrt der Server alle Routen außer der Passwortänderung.
- **Zwei-Faktor-Anmeldung (TOTP, RFC 6238)** richtet jeder Benutzer unter „Mein Konto“ ein. Ein Code gilt nur einmal (gespeicherter letzter Zähler). Die Praxisleitung kann die Zwei-Faktor-Anmeldung eines Benutzers zurücksetzen. Die Praxisleitung kann sie für alle Benutzer verpflichtend machen; im Profil `saas` ist sie immer Pflicht. Wer sie dann noch nicht eingerichtet hat, kann nach der Anmeldung nur die Einrichtung aufrufen (wie beim vorläufigen Passwort). Das TOTP-Geheimnis ist mit dem Serverschlüssel verschlüsselt (Abschnitt 5); ältere Klartext-Geheimnisse werden beim Start umgestellt.
- **Anmeldeschutz:** Nur fehlgeschlagene Anmeldungen zählen, getrennt je IP-Adresse und je Praxis und Benutzer. Ein unbekannter Benutzer kostet dieselbe Rechenzeit wie ein falsches Passwort.
- **Zugriffsprotokoll** (`audit_log` in der Praxisdatenbank): Zeit, Benutzer, Rolle, Methode, Route mit `:id` statt IDs, betroffene ID und HTTP-Status, für jeden Aufruf unter `/api` sowie An- und Abmeldung. Keine Inhalte, keine Suchbegriffe. Die Praxisleitung sieht es unter „Benutzer & Rollen“ und kann es vollständig als CSV exportieren. Einträge werden nach `AUDIT_RETENTION_DAYS` (Standard 1095 Tage, mindestens 30) täglich gelöscht.
- **Notfallzugang** ohne Oberfläche, nur mit Zugriff auf den Server:
  `PRACTICE_PASSWORD=… npm start -- reset-password <praxis> <benutzer>` setzt ein vorläufiges Passwort, `npm start -- reset-mfa <praxis> <benutzer>` entfernt die Zwei-Faktor-Anmeldung, `PRACTICE_PASSWORD=… npm start -- enable-encryption <praxis> <benutzer>` schaltet die Verschlüsselung mit dem Passwort dieses Benutzers ein und gibt den Wiederherstellungsschlüssel aus. Bei eingeschalteter Verschlüsselung ersetzt `reset-password` den Zugang zu den Daten nicht (Abschnitt 5, „Entsperren und Sperren“).
- **Schlüsselkopien:** Ein neuer Benutzer bekommt die Kopie des Praxisschlüssels von der entsperrten Praxis. Beim Deaktivieren wird sie gelöscht. Was der Benutzer bereits gesehen oder exportiert hat, bleibt bei ihm; eine Rotation des Praxisschlüssels ist noch offen (Abschnitt 5).

## 7. Rechnungsversand

**Umgesetzt (Phase 5).** Was der Versanddialog anbietet, hängt vom Betriebsprofil ab:

- **`local` und `lan`:** nur als **kennwortgeschütztes PDF im Anhang**. Download-Links gibt es nicht, und die öffentlichen Download-Routen werden gar nicht registriert. Ein Server im Praxisnetz oder auf einem Notebook soll aus dem Internet nicht erreichbar sein müssen.
- **`saas`:** kennwortgeschütztes PDF im Anhang oder Download-Link. Beim Link ist das Kennwort wählbar, weil die Datei dort schon mit einem Schlüssel aus dem Link verschlüsselt ist und nur 24 Stunden abrufbar bleibt.

Ein ungeschützter Anhang ist in keinem Profil möglich; der Server schützt jeden Anhang, auch wenn die Anfrage etwas anderes verlangt.

**PDF-Verschlüsselung.** Geschützte PDFs verwenden **AES-256 nach Revision 6** (ISO 32000-2), siehe [`crypto/pdf.js`](crypto/pdf.js). PDFKit kann nur Revision 5. Dort prüft ein einziger SHA-256-Durchlauf das Kennwort, und es lässt sich sehr schnell durchprobieren. Die Objekte selbst werden in Revision 5 und 6 gleich verschlüsselt: AESV3 mit einem zufälligen Dateischlüssel. Deshalb lässt die Anwendung PDFKit den Inhalt verschlüsseln und ersetzt vor dem Schreiben nur die Kennworteinträge `U`, `UE`, `O` und `OE`. Die neuen Werte berechnet sie mit dem Hash-Algorithmus 2.B (64 und mehr Runden mit AES und SHA-256/384/512) und setzt `R 6`. Ein externes Werkzeug wie `qpdf` ist nicht nötig. Geprüft wird mit pdf.js in den Tests und unabhängig davon mit pypdf. Erlaubt sind Drucken, Kopieren und Barrierefreiheit, nicht aber Ändern. Das Besitzerkennwort ist zufällig und wird nicht gespeichert.

**Kennwort.** Es gibt ein Kennwort je Patientenakte (`patient_secrets`, Klasse sensibel). Die Anwendung erzeugt es beim ersten geschützten Versand zufällig: 16 Zeichen aus 32 gut unterscheidbaren Kleinbuchstaben und Ziffern, also 80 Bit, in Vierergruppen (`k7mq-…`). Statt einer Wortliste, wie zunächst geplant, genügt dieser Zeichensatz ohne zusätzliche Datei und lässt sich auch am Telefon buchstabieren. Das Kennwort steht nie in der Mail. Nach dem Versand zeigt der Dialog es mit „Kopieren“ und „Zettel drucken“ an; in der Patientenakte lässt es sich jederzeit anzeigen oder erneuern. Folgerechnungen verwenden dasselbe Kennwort.

**Download-Link.**

- Der Link `/rechnung#<token>` enthält ein zufälliges Token mit 256 Bit **im Fragment**. Das Fragment taucht weder in Server-Logs noch im Referer auf. Die Seite schickt es nur als Header `X-Download-Code`.
- Für den öffentlichen Abruf dient `SHA-256(token)` als Kennung: in der Registry (`download_tokens`, um die Praxis zu finden) und in der Praxisdatenbank (`downloads`).
- Die Datei in `downloads.pdf` ist mit einem Schlüssel verschlüsselt, der per HKDF aus dem Token, der Praxis und der Link-ID abgeleitet wird. Sie liegt im üblichen Feldformat mit Schlüssel-ID 0. So lässt sich der Link **auch bei gesperrter Praxis** abrufen. Der Mail-Ausgang speichert den versendeten Link als sensibles Feld. Bei aktiver Praxisverschlüsselung ist dieses Feld in der Datenbank verschlüsselt.
- Der Link gilt 24 Stunden und für höchstens 5 Abrufe. Gezählt wird atomar beim Abruf (`UPDATE … RETURNING`). Die Info-Anfrage (GET) verbraucht keinen Abruf, sodass Vorschaudienste von Mailprogrammen das Kontingent nicht aufbrauchen.
- Ein Hintergrundjob löscht abgelaufene Dateien und Tokens alle 10 Minuten. Scheitert der SMTP-Versand, wird der Link sofort ungültig.
- Jeder Abruf steht ohne Benutzer im Zugriffsprotokoll.
- Download-Links gibt es nur im Profil `saas`, das immer eine `PUBLIC_URL` hat.

**Archiv.** Der Mail-Ausgang speichert die **ungeschützte** Fassung, weil sie ohnehin in der Praxisdatenbank liegt und dort der Feldverschlüsselung unterliegt. Er vermerkt außerdem Zustellart und Schutz. Den Link-Token enthält das Archiv nicht.

**Neutralität.** Absendername, Betreff und Dateiname bleiben neutral (Rechnungsnummer), denn schon „Rechnung Psychotherapie“ verrät ein Behandlungsverhältnis.

**Export.** `GET /api/invoices/export.csv?year=JJJJ` liefert die ausgestellten Rechnungen im Klartext für Steuerberatung und Aufbewahrung, als CSV mit Semikolon, UTF-8 mit BOM und Schutz vor Formeln. Der Export setzt eine entsperrte Praxis und die Berechtigung „billing“ voraus und wird protokolliert.

### Kartenzahlung am Terminal

**Umgesetzt (Phase 7).** Offene Rechnungen lassen sich an einem Kartenterminal kassieren, über **Stripe Terminal**, **Viva** (Cloud Terminal API) oder **SumUp** (Cloud API für Solo-Terminals). Eingerichtet wird das unter „Einstellungen“ → „Kartenzahlung“ (Berechtigung `settings`); kassieren darf, wer Rechnungen bearbeitet (`billing`). Code: [`payments/providers.js`](payments/providers.js) (je Anbieter ein Adapter mit `readers`, `start`, `status`, `cancel`), [`payments/routes.js`](payments/routes.js), [`db/payments.js`](db/payments.js).

- **Ablauf.** „Mit Karte kassieren“ legt eine Zahlung in `card_payments` an und schickt den offenen Betrag der Rechnung an das gewählte Terminal. Die Oberfläche fragt den Stand alle zwei Sekunden ab; der Server fragt dabei beim Anbieter nach. Webhooks werden nicht verwendet, damit das auch in `local` und `lan` ohne öffentliche Adresse funktioniert. Je Rechnung kann nur eine Zahlung gleichzeitig laufen (eindeutiger Index). Nach zehn Minuten ohne Ergebnis bricht Praxisraum die Zahlung am Terminal ab.
- **Anrechnung.** Erfolgreiche Kartenzahlungen gehören fest zu ihrer Rechnung. Der Abgleich in [`banking.js`](banking.js) rechnet sie vor den Bankbuchungen an. Kassiert wird nur, was nach Bankbuchungen und früheren Kartenzahlungen noch offen ist. Die Rechnung gilt damit als bezahlt, ihr Status bleibt `Offen` wie bei Banküberweisungen.
- **Daten.** Praxisraum sieht keine Kartendaten; die verarbeitet nur das Terminal. `card_payments` enthält nur Kennungen beim Anbieter, Betrag, Status und die Meldung des Anbieters. Der API-Schlüssel (Stripe, SumUp) oder das Client-Secret (Viva) liegt in `secrets` und ist im Modus `aead` verschlüsselt. Anbieter, Terminal und weitere Angaben liegen in `settings`. Beim Anbieter erscheint nur „Rechnung <Nummer>“.
- **Demo.** Die Demo-Praxis bietet nur ein Demo-Terminal, das jede Zahlung nach vier Sekunden bestätigt.
- **Prüfstand.** Die Tests ([`test/card-payments.test.js`](test/card-payments.test.js)) laufen gegen eine Nachbildung der drei APIs ([`test/payment-mock.js`](test/payment-mock.js)). Endpunkte und Felder von Stripe und SumUp sind mit deren offiziellen SDKs (`stripe` 23.3, `@sumup/sdk` 0.2.6) abgeglichen. Die Viva-Anbindung beruht auf der Beschreibung der Cloud Terminal API (OAuth mit POS-API-Zugangsdaten, `ecr/v1/transactions:sale`, `ecr/v1/sessions/{id}`) und ist nicht gegen die aktuelle Dokumentation geprüft. **Keine der drei Anbindungen ist bisher mit einem echten Konto und Terminal erprobt.**
- **Offen.** Rückerstattungen laufen über das Portal des Anbieters; ein Storno oder eine Gutschrift in Praxisraum löst keine Rückzahlung aus. Trinkgeld, Ratenzahlung und Vorautorisierung sind nicht vorgesehen. Die Auszahlungen der Anbieter kommen als Sammelbuchung aufs Praxiskonto und werden im Bankabgleich keinem Patienten zugeordnet.

## 8. Schemamigrationen

**Umgesetzt (Phase 1).** Registry und jede Praxisdatenbank tragen ihre Schemaversion in `PRAGMA user_version`. Die Migrationen liegen in [`db/registry-migrations.js`](db/registry-migrations.js) und [`db/tenant-migrations.js`](db/tenant-migrations.js) und werden von [`db/migrate.js`](db/migrate.js) ausgeführt:

- Jede Migration läuft in einer eigenen Transaktion und erhöht die Version um genau eins. Schlägt sie fehl, bleibt die Datenbank auf dem vorherigen Stand.
- Eine veröffentlichte Migration wird nicht mehr verändert. Änderungen kommen als neue Migration ans Ende.
- Eine Datenbank mit höherer Version als bekannt wird nicht geöffnet. So kann eine ältere Programmversion nach einem Rollback keine neueren Daten beschädigen.
- Migration 1 enthält das Ausgangsschema mit `IF NOT EXISTS` und die bisherigen Datenkorrekturen. Bestehende Installationen (Version 0) werden dadurch ohne Datenverlust übernommen.

**Datenmigrationen mit Verschlüsselung.** Schemaänderungen laufen beim Öffnen der Datenbank. Änderungen an Inhalten verschlüsselter Felder, und der Wechsel zwischen `none` und `aead`, brauchen den Praxisschlüssel. Sie laufen daher als **Hintergrundjob nach dem Entsperren** in kleinen Chargen; der Fortschritt ergibt sich aus den Daten selbst (verschlüsselt oder nicht). Bis zum Abschluss liest der Code alte und neue Darstellung.

**Speicherschicht.** Sämtliches SQL liegt im Verzeichnis [`db/`](db): Registry, Datensätze mit Revisionen, Bank, Tarife und Rechnungsnummern, Mail-Ausgang, Fragebögen. Routen und Fachmodule rufen nur diese Funktionen auf. Die Stores verschlüsseln und entschlüsseln sensible Spalten über [`db/fields.js`](db/fields.js).

## 9. Umsetzungsplan

| Phase | Inhalt | Stand |
|---|---|---|
| 0 | Architektur festlegen (dieses Dokument) | erledigt |
| 1 | Versionierte Migrationen, Speicherschicht für Registry und Routen in `server.js`, Tests | erledigt |
| 2 | `records` in relationale Tabellen aufteilen, Revisionen, SQL der Fachmodule in die Speicherschicht, Klassifikation aller Spalten mit Test | erledigt |
| 3 | Mehrere Benutzer in der Registry, Rollen mit serverseitiger Prüfung jeder Route, Zugriffsprotokoll, Zwei-Faktor-Anmeldung, Passwortwechsel, Notfallbefehle | erledigt |
| 4 | Feldverschlüsselung mit `none`/`aead`, Schlüsselhierarchie, Entsperren beim Login, Wiederherstellungsschlüssel, Wechsel des Modus, Suchindex für Bankbuchungen, Versandaufträge, Eingang für öffentliche Fragebögen | erledigt |
| 5 | Rechnungs-PDFs mit AES-256 (Revision 6), Kennwort je Patient, Download-Link mit eigenem Schlüssel aus dem Token, CSV-Export | erledigt |
| 6 | Betriebsprofile `local`/`lan`/`saas`, Demo nur ausdrücklich, Bindung an `127.0.0.1` für `local`, HTTPS, Einrichtungsassistent, Pflichten im SaaS, Serverschlüssel für TOTP, Zwei-Faktor-Pflicht je Praxis, Aufbewahrung und Export des Zugriffsprotokolls | erledigt |
| 7 | Kartenzahlung am Terminal mit Stripe, Viva und SumUp, Einrichtung in den Einstellungen, Anrechnung im Bankabgleich | erledigt |
| 8 | Dokumente in der Patientenakte, Import von Patientenordnern mit Namenserkennung, Vorschau und Rückgängig (Migration 7); Fotos zu Sitzungsfotos, Verlauf aus Textdokumenten (Migration 9) | erledigt |
| 9 | Startnummer für Rechnungsnummern, Patientennummern (Migration 8), QR-Code für die Überweisung mit Zahlungsreferenz, Zuordnung von Bankbuchungen über die Referenz | erledigt |
| später | Entschlüsselung im Client für SaaS (Abschnitt 10), falls SaaS angeboten wird | zurückgestellt |

Phase 3 ist auch ohne Verschlüsselung nutzbar, Phase 4 setzt die Benutzer aus Phase 3 voraus. Jede Phase muss im Modus `none` vollständig funktionieren.

**Erledigt vor Phase 4:** Google-Token in eigener Tabelle `secrets`, Betrag der Bankbuchungen als Strukturspalte `cents`, Schaltflächen für Verlauf und Befunde bei der Verwaltung ausgeblendet.

**Bewusst offen:**

- `session_photos` hängt über `(type, entry)` an Terminen oder Verlaufseinträgen und hat deshalb keinen Fremdschlüssel. Das Löschen erledigt die Speicherschicht ausdrücklich.
- Die Bank-Zuordnungstabellen verweisen ohne Fremdschlüssel auf Patienten, Rechnungen und Sitzungen. Das ist gewollt: Eine Zuordnung zu einem gelöschten Patienten erscheint als nicht zugeordnet.
- Offene Punkte der Verschlüsselung stehen in Abschnitt 5 unter „Grenzen des aktuellen Stands“.

## 10. Späterer Ausbau: Entschlüsselung im Client für SaaS

Soll der SaaS-Betreiber technisch keine Akten lesen können, wandert die Entschlüsselung in einen **signierten Desktop-Client** (z. B. Tauri oder Electron). Der Server speichert dann nur noch und prüft Rechte. Dank des gemeinsamen Speicherformats und der getrennten Fachlogik ändert sich dabei vor allem, *wo* entschlüsselt wird. Vor diesem Ausbau sind folgende Punkte zu lösen:

- **Vertrauen in den Client.** Updates werden gegen einen mitgelieferten Prüfschlüssel geprüft. Release-Infrastruktur und Signierschlüssel sind vom SaaS-Betrieb getrennt. Eine reine Browser-App würde dem jeweils ausgelieferten Code vertrauen und genügt nicht.
- **Fachlogik im Client.** PDF, OCR, Tarife, Bankabgleich und Dashboard laufen auf dem entsperrten Praxisgerät. Die Rechnungsnummer vergibt weiterhin der Server atomar über eine eindeutige Vorgangs-ID.
- **Patientenfragebogen ohne laufenden Client.** Der Patientenbrowser verschlüsselt Antworten mit einem Einmalschlüssel, der mit dem öffentlichen Empfangsschlüssel der Praxis verpackt wird. Die Echtheit dieses Schlüssels muss unabhängig vom API-Server nachweisbar sein, etwa über eine vom Praxis-Client signierte Einladung.
- **Versand bei geschlossenem Client.** Der Client legt fertig verschlüsselte Exporte und Versandaufträge ab, die der Server zu einem festgelegten Zeitpunkt zustellt.
- **Mehrere Geräte und Offline-Betrieb.** Gerätefreigabe, pro Gerät verpackte Schlüssel, Änderungen nur gegen die erwartete Revision, Konfliktauflösung nach dem Entschlüsseln.
- **Umstellung bestehender Praxen.** Backup mit Wiederherstellungstest, Einrichtung der Schlüssel, Übernahme durch einen autorisierten Client, Abgleich und erst danach Umschaltung. Frühere Klartextbestände in SQLite-, WAL- und Backup-Dateien erhalten einen dokumentierten Umgang unter Beachtung der Aufbewahrungspflichten.

## 11. Betrieb und Rechtsrahmen in Österreich

Die Praxis ist für die Patientenakte typischerweise datenschutzrechtlich Verantwortliche. Ein SaaS-Betreiber ist bei weisungsgebundener Verarbeitung typischerweise Auftragsverarbeiter. Gesundheitsdaten, sichtbare Metadaten, Support, Unterauftragnehmer, Aufbewahrung, Export bei Vertragsende und Wiederherstellung gehören in das Betriebs- und Vertragskonzept. Für die Risikobeurteilung sind die Rechtsgrundlagen und die Erforderlichkeit einer Datenschutz-Folgenabschätzung je Verarbeitung zu prüfen. Für freiberufliche Physiotherapiepraxen sind die berufsrechtliche Dokumentation, die grundsätzlich mindestens zehnjährige Aufbewahrung und die Verschwiegenheit zu berücksichtigen. Elektronische Weitergaben, insbesondere an andere Gesundheitsdiensteanbieter, sind gesondert auf den Anwendungsbereich des GTelG zu prüfen. [DSGVO, insbesondere Art. 9, 28, 32–35](https://eur-lex.europa.eu/eli/reg/2016/679/oj?locale=de) · [MTD-Gesetz 2024](https://www.ris.bka.gv.at/eli/bgbl/I/2024/100) · [Gesundheitstelematikgesetz 2012](https://www.ris.bka.gv.at/eli/bgbl/I/2012/111)

Weil im SaaS mit Entschlüsselung auf dem Server der Betreiber technisch Zugriff auf Klartext hätte, sind dort Zugriffstrennung, Protokollierung, Vier-Augen-Prinzip bei Deployments und ein vertraglich geregelter Supportzugang besonders wichtig. Ob dieses Modell für die Verschwiegenheitspflichten der jeweiligen Berufsgruppe ausreicht, ist vor einem SaaS-Angebot rechtlich zu prüfen.

Für einen Vorfall muss der Betreiber ermitteln können, welche Mandanten, Metadaten, Geräte oder Schlüssel betroffen sind. Der Auftragsverarbeiter informiert betroffene Praxen unverzüglich. Die Praxis beurteilt Risiko, Behördenmeldung und gegebenenfalls Patienteninformation. Betriebsprotokolle sollen diese Prüfung ermöglichen und selbst frei von Akteninhalt, Schlüsseln und Zugriffstokens sein.

Die Freigabe für echte Patientendaten setzt eine technische Prüfung des implementierten Verfahrens und eine rechtliche Bewertung der konkreten Betriebs- und Übermittlungswege voraus.
