# Praxisraum

Responsiver Praxissoftware-MVP mit React, Express und SQLite. Die Demo enthält fiktive Daten.

## Lokal starten

Node.js 24 und npm werden benötigt.

```sh
npm ci
npm run build
npm start
```

Die Anwendung läuft auf http://localhost:3000 im Profil `local` und ist nur auf diesem Rechner erreichbar. Beim ersten Aufruf richtet ein Assistent die Praxis und das eigene Konto ein. Die Demo mit fiktiven Daten startet mit `DEMO=1 npm start`. Für die React-Entwicklung kann parallel `npm run dev` gestartet werden; Vite leitet die API-Zugriffe an Port 3000 weiter.

## Betriebsprofile

`PRAXIS_PROFILE` legt fest, wie Praxisraum betrieben wird. Einzelheiten stehen in [ARCHITEKTUR.md](ARCHITEKTUR.md), Abschnitt 2.

- **`local`** (Standard): ein Computer, nur über `localhost` erreichbar, genau eine Praxis.
- **`lan`**: Server im Praxisnetz, genau eine Praxis, HTTPS verpflichtend. Entweder spricht der Server selbst HTTPS (`TLS_CERT_FILE`, `TLS_KEY_FILE`, dann lauscht er auf allen Adressen), oder ein TLS-Proxy auf demselben Rechner steht davor (dann lauscht er nur auf `127.0.0.1`). `PUBLIC_URL` ist die Adresse, unter der die Praxis den Server aufruft. Beim ersten Start steht in der Konsole ein **Einrichtungscode**, den der Einrichtungsassistent abfragt.

  ```sh
  PRAXIS_PROFILE=lan PUBLIC_URL=https://praxis.lan TLS_CERT_FILE=/etc/praxisraum/cert.pem TLS_KEY_FILE=/etc/praxisraum/key.pem npm start
  ```

- **`saas`**: viele Praxen, HTTPS über einen Proxy, Verschlüsselung und Zwei-Faktor-Anmeldung sind Pflicht. Praxen werden nur über die Kommandozeile angelegt. `SERVER_KEY_FILE` muss auf eine vom Betreiber erzeugte Datei zeigen (`openssl rand -base64 32`, Rechte 600, außerhalb von `DATA_DIR`).

Der **Serverschlüssel** verschlüsselt die Geheimnisse der Zwei-Faktor-Anmeldung. Bei `local` und `lan` wird er beim ersten Start unter `~/.config/praxisraum/server.key` angelegt (anderer Ort mit `SERVER_KEY_FILE`). Er gehört nicht in dasselbe Backup wie `DATA_DIR`. Geht er verloren, hilft `reset-mfa`.

Bestehende Installationen: Der Demo-Modus ist nicht mehr automatisch aktiv (früher bis `DEMO=0`), und der Server lauscht ohne Profil nur noch auf `127.0.0.1`. Für einen öffentlichen Demo-Server daher `PRAXIS_PROFILE=saas DEMO=1` samt `PUBLIC_URL` und `SERVER_KEY_FILE` setzen.

## Windows-Paket

```sh
npm run package:windows
```

baut in `build/` zwei Dateien für Windows 10/11 (x64):

- `Praxisraum-<version>-Setup.exe`: Installer für den angemeldeten Benutzer, ohne Administratorrechte. Er legt Verknüpfungen im Startmenü und auf dem Desktop an und auf Wunsch einen Autostart. Für den Installer muss NSIS (`makensis`) installiert sein, unter Linux mit `apt install nsis`.
- `Praxisraum-<version>-win-x64.zip`: dasselbe zum Entpacken, ohne Installation.

Das Paket bringt Node.js für Windows mit. Das Skript lädt es von nodejs.org und prüft die Prüfsumme. Die Laufzeitabhängigkeiten werden mit den Windows-Binärdateien installiert (`sharp`). Gestartet wird über `Praxisraum.cmd` im Profil `local`: Ein Konsolenfenster zeigt, dass Praxisraum läuft, und der Browser öffnet sich. Ein zweiter Start öffnet nur den Browser. Die Daten liegen in `%LOCALAPPDATA%\Praxisraum\Daten`, der Serverschlüssel getrennt davon in `…\Schluessel`, Einstellungen (z. B. für das Profil `lan`) in `…\praxisraum.env`. Update und Deinstallation lassen die Daten unverändert. Hinweise für Anwenderinnen und Anwender stehen in [`windows/LIESMICH.txt`](windows/LIESMICH.txt), die Einrichtung als Server im Praxisnetz mit Zertifikat in [`windows/PRAXISNETZ.txt`](windows/PRAXISNETZ.txt). Ohne Signatur warnt Windows SmartScreen beim ersten Start (siehe unten).

Notfallbefehle brauchen in den Profilen `local` und `lan` keine Praxiskennung, z. B. `Praxisraum.cmd reset-mfa lisa`.

### Installer signieren

Ist `PRAXISRAUM_SIGN` gesetzt, signiert `npm run package:windows` den Installer und das darin enthaltene Deinstallationsprogramm (Authenticode). Die Variable enthält den Befehl, der eine Datei signiert; [`scripts/sign-windows.mjs`](scripts/sign-windows.mjs) setzt `{datei}` ein und, wenn das Werkzeug eine eigene Ausgabedatei braucht, `{ausgabe}`. `node.exe` ist bereits von Node.js signiert. `Praxisraum.cmd` lässt sich als Batchdatei nicht signieren. Im ZIP liegt deshalb keine weitere Programmdatei, die eine eigene Signatur bräuchte.

Für die Signatur braucht es ein **Code-Signing-Zertifikat**, das auf die herausgebende Person oder Firma ausgestellt ist. Ein selbst erstelltes Zertifikat hilft gegen SmartScreen nicht. Seit 2023 liegt der private Schlüssel solcher Zertifikate immer auf einem Hardware-Token oder in einem Cloud-Dienst, nicht mehr als Datei. Übliche Wege:

- **Microsoft Trusted Signing** (Azure): monatliches Abo, Identitätsprüfung durch Microsoft, Signieren über die Cloud. Für welche Länder und Rechtsformen es angeboten wird, vorher bei Microsoft prüfen. Beispiel mit [jsign](https://ebourg.github.io/jsign/) und der Azure-CLI:

  ```sh
  export PRAXISRAUM_SIGN='jsign --storetype TRUSTEDSIGNING --keystore weu.codesigning.azure.net --storepass "$(az account get-access-token --resource https://codesigning.azure.net --query accessToken -o tsv)" --alias <konto>/<zertifikatprofil> --tsaurl http://timestamp.acs.microsoft.com --tsmode RFC3161 {datei}'
  ```

- **Zertifikat einer Zertifizierungsstelle** (OV oder EV, z. B. Sectigo, SSL.com, Certum) auf einem USB-Token. Beispiel mit `osslsigncode` (`apt install osslsigncode`) über PKCS#11; Modul und Schlüssel-URI nennt der Token-Hersteller:

  ```sh
  export PRAXISRAUM_SIGN='osslsigncode sign -pkcs11module /usr/lib/<token-modul>.so -key "pkcs11:..." -certs zertifikat.pem -n Praxisraum -h sha256 -t http://timestamp.digicert.com -in {datei} -out {ausgabe}'
  ```

Der Zeitstempel (`-t`, `--tsaurl`) sorgt dafür, dass die Signatur auch nach Ablauf des Zertifikats gültig bleibt.

Mit der Signatur zeigt Windows den Namen der herausgebenden Person oder Firma statt „Unbekannter Herausgeber“. SmartScreen warnt bei neuen Zertifikaten trotzdem, bis genug Downloads eine Reputation aufgebaut haben. Das gilt inzwischen auch für EV-Zertifikate. Prüfen lässt sich die Signatur mit `osslsigncode verify -in build/Praxisraum-<version>-Setup.exe` oder unter Windows in den Dateieigenschaften, Reiter „Digitale Signaturen“.

## macOS-Paket

```sh
npm run package:macos            # Apple-Chip und Intel
npm run package:macos -- arm64   # nur Apple-Chip
```

baut in `build/` je eine ZIP-Datei mit `Praxisraum.app` für Macs mit Apple-Chip (`macos-arm64`) und mit Intel-Prozessor (`macos-x64`), ab macOS 13.5. Das Skript läuft auch unter Linux. Es lädt Node.js für macOS von nodejs.org, prüft die Prüfsumme und installiert die Laufzeitabhängigkeiten mit den macOS-Binärdateien (`sharp`). Das Symbol wird aus `windows/praxisraum.ico` erzeugt.

Ein Doppelklick auf die App öffnet ein Terminal-Fenster, in dem Praxisraum im Profil `local` läuft, und danach den Browser. Schließen des Fensters beendet Praxisraum, ein zweiter Start öffnet nur den Browser. Das Startprogramm ist dasselbe wie unter Windows ([`windows/launcher.mjs`](windows/launcher.mjs)). Die Daten liegen in `~/Library/Application Support/Praxisraum/Daten`, der Serverschlüssel in `…/Schluessel`, die Einstellungen in `…/praxisraum.env`. Notfallbefehle: `/Applications/Praxisraum.app/Contents/Resources/Praxisraum.command reset-mfa lisa`. Hinweise für Anwenderinnen und Anwender stehen in [`macos/LIESMICH.txt`](macos/LIESMICH.txt).

**Nicht signiert.** Die App ist weder mit einer Apple-Entwickler-ID signiert noch von Apple beglaubigt (notarisiert). macOS blockiert sie deshalb nach dem Herunterladen. Freigeben lässt sie sich einmalig mit `xattr -dr com.apple.quarantine /Applications/Praxisraum.app`. Für eine Weitergabe an Praxen braucht es eine Mitgliedschaft im Apple Developer Program, eine Signatur mit „Developer ID Application“ und die Beglaubigung durch Apple; beides lässt sich nachrüsten. Das Paket ist bisher nur unter Linux zusammengestellt und geprüft (Aufbau, Architektur der Binärdateien, Startprogramm mit nachgestelltem macOS), noch nicht auf einem echten Mac gestartet.

## Tests

```sh
npm test
```

Die Tests starten den Server mit einem temporären Datenverzeichnis und prüfen API und Datenbankmigrationen.

## Datenbank und Migrationen

Registry und Praxisdatenbanken tragen ihre Schemaversion in `PRAGMA user_version`. Beim Öffnen führt der Server fehlende Migrationen aus `db/registry-migrations.js` und `db/tenant-migrations.js` aus, jeweils in einer eigenen Transaktion. Eine Datenbank mit neuerer Schemaversion als bekannt öffnet der Server nicht. Bestehende Installationen werden beim ersten Start automatisch übernommen. Vor einem Update ein Backup von `DATA_DIR` anlegen.

Migration 2 überführt die frühere Sammeltabelle `records` in relationale Tabellen. Findet sie verwaiste Datensätze (z. B. einen Termin ohne Patient), bricht sie ohne Änderungen ab und der Server startet nicht. Die Meldung nennt die Anzahl je Art.

Neue Schemaänderungen kommen immer als zusätzliche Migration ans Ende der Liste. Veröffentlichte Migrationen werden nicht verändert. Zielarchitektur und Umsetzungsplan stehen in [ARCHITEKTUR.md](ARCHITEKTUR.md).

## Mandanten

Jede registrierte Praxis erhält eine eigene SQLite-Datei unter `DATA_DIR` (Standard `./data`). Darin liegen Patienten, Fotos, Befunde, Rechnungen, Termine und Integrationseinstellungen. Eine zentrale SQLite-Datei speichert Praxiszuordnungen, Anmeldedaten und Sitzungen. Die API ermittelt die Praxis ausschließlich über die serverseitig geprüfte Sitzung. Die Praxiskennung wird nur bei der Anmeldung ausgewertet. Jede Demo-Sitzung bekommt eine eigene befüllte Datenbank.

Eine Praxis kann über die Kommandozeile provisioniert werden. `PRACTICE_PASSWORD` vorher aus einem Secret-Store bereitstellen oder interaktiv in die Umgebung laden.

```sh
npm start -- create praxis-nord "Praxis Nord" praxisleitung
```

Der dabei angelegte Benutzer ist die Praxisleitung. In den Profilen `local` und `lan` gibt es genau eine Praxis; `create` lehnt eine zweite ab. Im Profil `saas` schaltet `create` die Verschlüsselung ein und gibt den Wiederherstellungsschlüssel einmal aus (mit `ENCRYPT=1` auch in den anderen Profilen). Eine bestehende, unverschlüsselte Praxis stellt `PRACTICE_PASSWORD=… npm start -- enable-encryption praxis-nord praxisleitung` vor dem Wechsel nach `saas` um.

## Benutzer, Rollen und Zwei-Faktor-Anmeldung

Die Praxisleitung legt unter „Benutzer & Rollen“ weitere Benutzer an und vergibt eine Rolle: Praxisleitung, Therapeut/in oder Verwaltung (ohne Verlauf, Befunde und Anamnese). Neue Benutzer bekommen ein vorläufiges Passwort und müssen es bei der ersten Anmeldung ändern. Unter „Mein Konto“ ändert jeder Benutzer das eigene Passwort und richtet die Zwei-Faktor-Anmeldung mit einer Authenticator-App ein. Auf derselben Seite wie die Benutzer zeigt das Zugriffsprotokoll, wer wann welche Funktion aufgerufen hat, ohne Inhalte.

Notfallzugang mit Zugriff auf den Server:

```sh
PRACTICE_PASSWORD='vorläufiges Passwort' npm start -- reset-password praxis-nord praxisleitung
```

```sh
npm start -- reset-mfa praxis-nord praxisleitung
```

Die Rechte und das Rollenmodell beschreibt [ARCHITEKTUR.md](ARCHITEKTUR.md), Abschnitt 6.

## Verschlüsselung der Patientendaten

Die Praxisleitung schaltet unter „Benutzer & Rollen“ die Verschlüsselung ein. Dann werden Patientenakten, Verlauf, Fotos, Rechnungsinhalte, Mails, Bankbuchungen und das Google-Token in der Datenbank mit AES-256-GCM gespeichert; bestehende Daten werden im Hintergrund umgeschrieben. Beim Einschalten erscheint einmal ein **Wiederherstellungsschlüssel**. Er muss ausgedruckt oder abgeschrieben und getrennt verwahrt werden, denn ohne ihn sind die Daten verloren, wenn alle Passwörter vergessen werden.

Der Schlüssel liegt nur im Arbeitsspeicher, solange jemand angemeldet ist. Nach einem Neustart des Servers fragt die Oberfläche nach dem Passwort. SMS-Erinnerungen laufen trotzdem weiter, öffentliche Fragebögen werden angenommen und beim nächsten Entsperren übernommen. Einzelheiten und Grenzen stehen in [ARCHITEKTUR.md](ARCHITEKTUR.md), Abschnitt 5.

## Google Kalender

Die Kalenderansicht kann Belegt-Zeiten aus dem primären Google-Kalender anzeigen. Dafür in Google Cloud die Calendar API aktivieren und einen OAuth-Webclient mit der Redirect-URI `PUBLIC_URL/api/google/callback` anlegen. Die Servervariablen `GOOGLE_CLIENT_ID` und `GOOGLE_CLIENT_SECRET` setzen. Anschließend die Verbindung in den Einstellungen der jeweiligen Praxis herstellen. Google erhält bei dieser Funktion keine Patientendaten. Über einen separaten Link im Termindialog kann ein neutral beschrifteter Termin manuell in Google Kalender gespeichert werden.

Der Server benötigt Netzwerkzugriff auf `oauth2.googleapis.com` und `www.googleapis.com`. Bei einem OAuth-Client im Testmodus kann Google die Gültigkeit von Refresh-Tokens begrenzen.

## SMS-Erinnerungen

`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` und `TWILIO_FROM` als Servervariablen setzen. Der Server benötigt Zugriff auf `api.twilio.com`. Dann den Versand pro Praxis in den Einstellungen aktivieren. Eine Erinnerung erfordert eine internationale Telefonnummer, dokumentierte SMS-Einwilligung in der Patientenakte sowie einen geplanten Termin mit aktivierter Erinnerung.

Der Hintergrundjob prüft einmal pro Minute geplante Termine innerhalb der kommenden 24 Stunden. Eine SMS enthält Datum und Uhrzeit. Der Status „An Anbieter übergeben“ bestätigt die Annahme durch Twilio. Der Job versucht pro Termin maximal einen Versand. Ein unklarer Status wird angezeigt und erfordert Prüfung beim Anbieter. Für laufende Erinnerungen muss der Server durchgehend laufen.

## Kartenzahlung am Terminal

Unter „Einstellungen“ → „Kartenzahlung“ wird ein Anbieter gewählt:

| Anbieter | Angaben | Terminal |
|---|---|---|
| Stripe | geheimer API-Schlüssel (`sk_live_…`, zum Testen `sk_test_…`) | Stripe-Terminal (z. B. WisePOS E, S700), im Stripe-Dashboard registriert |
| SumUp | API-Schlüssel (`sup_sk_…`) und Händlercode | SumUp Solo, mit dem Konto gekoppelt |
| Viva | Client-ID und Client-Secret der POS-APIs, Umgebung (Live oder Demo), eine frei wählbare Kassen-ID | Viva-Terminal oder Android-Gerät mit Viva Terminal-App |

„Terminals laden“ fragt die Terminals des Kontos ab. Danach erscheint in jeder ausgestellten, offenen Rechnung „Mit Karte kassieren“. Praxisraum schickt den offenen Betrag an das Terminal und zeigt den Stand an. Nach erfolgreicher Zahlung gilt die Rechnung als bezahlt. Der Server braucht dafür Zugriff auf `api.stripe.com`, `api.sumup.com` bzw. `api.vivapayments.com` und `accounts.vivapayments.com`. Eine öffentliche Adresse ist nicht nötig.

Die Anbindungen sind gegen eine Nachbildung der APIs getestet, noch nicht mit echten Konten und Terminals; für Viva siehe die Hinweise in [`ARCHITEKTUR.md`](ARCHITEKTUR.md), Abschnitt 7. Vor dem Einsatz bitte mit einem Testkonto (Stripe: `sk_test_…` mit einem simulierten Terminal, dem die Karte über die Test-API `present_payment_method` vorgelegt wird; Viva: Demo-Umgebung) eine Zahlung durchspielen. Rückerstattungen laufen über das Portal des Anbieters.

## Dokumente und Import von Patientenordnern

In jeder Patientenakte gibt es den Bereich „Dokumente“ für beliebige Dateien (Befunde, Bilder, Word-Dateien …). Ein Klick auf den Dateinamen öffnet die Vorschau direkt in der Akte, ohne Herunterladen; mit den Pfeiltasten ← und → blättert man zum vorigen oder nächsten Dokument.

Die Vorschau zeigt PDF, Bilder (auch HEIC vom iPhone, TIFF, BMP) und Text immer. Für Word, Excel, PowerPoint, OpenDocument, Pages, Numbers und Keynote in voller Darstellung sollte auf dem Rechner, auf dem Praxisraum läuft, [LibreOffice](https://de.libreoffice.org/download/download/) installiert sein (kostenlos; wird automatisch gefunden, sonst `PRAXISRAUM_SOFFICE=/pfad/zu/soffice` setzen). Ohne LibreOffice gibt es am Mac die Quick-Look-Vorschau, sonst eine vereinfachte Textansicht für Word, OpenDocument, Excel (.xlsx/.ods) und RTF; nur für wenige Formate (z. B. PowerPoint unter Windows) bleibt dann nur der Download.

Bestehende Unterlagen lassen sich unter „Einstellungen“ → „Patientenordner importieren“ übernehmen. Gewählt wird ein lokaler Ordner mit einem Unterordner je Patient:

```
Patienten/
  Anna Huber/
    Therapieverlauf.docx
    Röntgen.pdf
  Huber, Josef (1951)/
    Fotos/Knie.jpg
```

Der Ordnername ist der Name des Patienten, normalerweise „Vorname Nachname“; „Nachname, Vorname“, „Nachname Vorname“, Anreden und ein Geburtsdatum werden erkannt. Vorhandene Akten werden zugeordnet, fehlende angelegt. Fotos (auch HEIC vom iPhone) kommen zu den Sitzungsfotos, nach Aufnahmetag sortiert; alle anderen Dateien unverändert zu den Dokumenten. Mit der Option „Verlauf extrahieren“ werden Textdokumente (Word, Pages, OpenDocument, RTF, Text) zusätzlich gelesen: Jede Zeile, die mit einem Datum beginnt (z. B. „22.02.2023“ oder „08.03.23“), startet einen eigenen Verlaufseintrag; Text davor wird als Vorgeschichte übernommen, ein Dokument ohne Datumsblöcke wird ein einziger Eintrag. Diese Einträge erscheinen im Verlauf als „Verlaufsnotiz“ und werden nicht verrechnet. Vor dem Import zeigt eine Vorschau Zuordnung und Dateien; danach lässt sich jeder Import rückgängig machen. Ordner aus iCloud Drive oder Google Drive bitte vorher vollständig auf den Rechner laden („Jetzt laden“ bzw. „Offline verfügbar“). Google Docs müssen als Word-Datei heruntergeladen werden, die `.gdoc`-Verknüpfungen enthalten keinen Text. Details in [`ARCHITEKTUR.md`](ARCHITEKTUR.md), Abschnitt 4.

## Umfang des MVP

Die Rechnungsansicht unterstützt Beträge, Rechnungsnummern, Zahlungsstatus und einfachen Druck. Für rechtskonforme Rechnungen und E-Rechnungen fehlen Pflichtangaben und Exportformate.

Ist in den Rechnungseinstellungen eine IBAN hinterlegt, tragen ausgestellte Rechnungen einen **QR-Code für die Überweisung** (EPC-Standard, in Österreich „Zahlen mit Code“, in Deutschland GiroCode). Banking-Apps übernehmen daraus Empfänger, IBAN, Betrag und die **Zahlungsreferenz** aus Patientennummer und Rechnungsnummer, z. B. `P0042 RE-2026-0120`. Empfänger ist der eingetragene Kontoinhaber, sonst der Name des Therapeuten; er sollte dem Namen auf dem Konto entsprechen, weil Banken ihn prüfen. Jede Akte hat dafür eine fortlaufende Patientennummer. Kommt eine Zahlung von einem unbekannten Konto, ordnet der Bankabgleich sie über die Patientennummer in der Referenz zu. Entwürfe, Gutschriften und stornierte Rechnungen haben keinen QR-Code.

Rechnungsnummern laufen je Kalenderjahr fortlaufend (`RE-2026-0001`, `RE-2026-0002` …) und werden erst beim Ausstellen vergeben. Beim Umstieg aus einem anderen Programm lässt sich unter **Einstellungen → Rechnungseinstellungen → Rechnungsnummern** die nächste Nummer des laufenden Jahres festlegen. Ist sie schon vergeben, beginnt Praxisraum mit der nächsten freien Nummer. Solange die Nummern noch frei sind, lässt sich eine zu hoch eingetragene Startnummer wieder senken.

Getrennte SQLite-Dateien trennen die Praxisdaten auf Datenbankebene. Die Anwendung und ihr Dateisystem werden gemeinsam betrieben. Vor Nutzung mit echten Gesundheitsdaten sind unter anderem Rollen und MFA, geschützte Backups mit Wiederherstellungstests, Protokollierung von Zugriffen, Verschlüsselung gespeicherter Daten und OAuth-Tokens, ein Löschkonzept sowie die Datenschutzprüfung der Betriebsumgebung und Auftragsverarbeiter erforderlich. Praxisübergreifende Provisionierung und Abrechnung erfolgen in diesem MVP außerhalb der App.

## Anamnese-Scans und Schrifterkennung

Bestehende Anamnese-Scans bleiben als Bilder in der Patientenakte verfügbar. Die Scan- und OCR-Schnittstellen speichern Originaldateien und erkannten Text getrennt.

Die automatische Erkennung verwendet das kostenlose Open-Source-Programm Tesseract lokal auf dem App-Server. Installiere Tesseract mit den Sprachdaten Deutsch und Englisch, z. B. unter Debian mit den Paketen `tesseract-ocr`, `tesseract-ocr-deu` und `tesseract-ocr-eng`. Alternativ können die Sprachdateien `deu.traineddata` und `eng.traineddata` in `DATA_DIR/tessdata` oder im Verzeichnis `OCR_TESSDATA_DIR` hinterlegt werden. Tesseract muss im Suchpfad des Servers verfügbar sein. API-Schlüssel und Internetzugang sind für die Erkennung nicht erforderlich.

Die Erkennung liefert Freitext für beliebige Vorlagen. Tesseract ist auf Druckschrift ausgelegt und kann Handschrift nur eingeschränkt erkennen. Bei fehlender Installation, Erkennungsfehlern oder leeren Ergebnissen bleiben Original und manuelle Texteingabe verfügbar.

## Digitaler Anamnese-Fragebogen

Unter **Verwaltung → Anamnese-Fragebogen** liegt eine bearbeitbare Vorlage pro Praxis. Die Startvorlage ist aus dem bereitgestellten Physiotherapie-Fragebogen abgeleitet und verwendet dessen Körpergrafik. Fragetypen sind Freitext, Einfachauswahl, Mehrfachauswahl und Bildmarkierung. Zu einer Markierungsfrage können bis zu acht Bilder hinzugefügt werden. Bildkoordinaten werden relativ zur Darstellung gespeichert, damit sie auch auf unterschiedlichen Bildschirmgrößen an derselben Stelle erscheinen.

Im Verlauf der Patientenakte kann die Praxis den Fragebogen selbst ausfüllen oder einen Patientenlink erstellen. Der Link ist ab Erstellung zehn Minuten gültig und nach der ersten erfolgreichen Abgabe verbraucht. Vor dieser Umstellung ausgestellte Links sind ungültig. Er enthält einen zufälligen Zugriffsschlüssel und gibt ausschließlich die für den Link eingefrorene Fragebogenvorlage frei. Die Antworten werden der zugeordneten Patientenakte in der jeweiligen Mandantendatenbank zugewiesen. Bereits gespeicherte Antworten behalten die Vorlage, mit der sie erfasst wurden. Links werden in der Praxisoberfläche zum Kopieren angezeigt und von der Anwendung nicht versendet.

Für Patienten außerhalb des Cloud-Arbeitsbereichs wird eine erreichbare HTTPS-Installation benötigt. Die private Cloud-Vorschau ist zum Testen vorgesehen.

Beim Speichern wird eine gezeichnete Unterschrift verlangt. Die Anwendung erzeugt lokal eine Kurzfassung mit beantworteten Fragen und eine Langfassung mit allen Fragen als PDF. Beide enthalten die Unterschrift und gegebenenfalls markierte Körperbilder. Gleichzeitig wird eine Anamnese mit den Antworten im Verlauf angelegt. Die PDFs und einzelnen Schmerzbild-Dateien erscheinen direkt am Anamnese-Eintrag sowie in der Sidebar unter **Sitzungsfotos**.

## Praxiskonten, CSV-Import und Ausstände

Unter **Einstellungen → Praxiskonten** wird je Konto die eigene IBAN und das Bankprofil hinterlegt. In der Patientenakte kann eine Patienten-IBAN gespeichert werden. Der CSV-Import unterstützt übliche Bezeichnungen für Buchungstag, Betrag bzw. Soll/Haben, Währung, Buchungstext, Gegenkonto und Transaktions-ID. Er erkennt Semikolon, Komma und Tabulator. BAWAG-Importe berücksichtigen zusätzlich Kontonummern im Buchungstext. Wenn vorhanden, wird eine Gegenkonto-Spalte bevorzugt. Eine eindeutige Rechnungsnummer im Text kann bei fehlendem Gegenkonto zur Zuordnung dienen. Unklare Zuordnungen bleiben in den Einstellungen einsehbar.

Für **BAWAG P.S.K.** erkennt der Import auch Umsatzlisten ohne Kopfzeile. Die sechs durch Semikolon getrennten Spalten enthalten die eigene IBAN, den Buchungstext, das Buchungsdatum, die Wertstellung, den Betrag und die Währung. Der Abgleich verwendet das Buchungsdatum und sucht die IBAN des Zahlungspartners im Buchungstext.

Buchungen werden pro Praxiskonto anhand ihrer Bank-Transaktions-ID dedupliziert. Fehlt diese, vergleicht der Import die normalisierten Buchungsdaten und die Anzahl gleichlautender Zeilen. Mehrere identische Buchungen innerhalb derselben Datei bleiben erhalten. Separate Buchungen, die über unterschiedliche Dateien hinweg identisch aussehen und keine Bank-ID haben, lassen sich nur anhand ihrer Häufigkeit im Export unterscheiden.

Im Dashboard zählen offene Restbeträge aus gestellten Rechnungen. Entwürfe und stornierte Rechnungen bleiben außen vor. Zugeordnete EUR-Zahlungen werden auf die ältesten offenen Rechnungen angerechnet. Das gilt auch für Vorauszahlungen. Manuell als bezahlt markierte Rechnungen tragen keinen Ausstand bei. Die Detailseite zeigt auch nicht angerechnete und negative Buchungen des Patienten. Die App importiert Dateien lokal auf dem App-Server und verbindet sich dabei mit keiner Bank.

Unter **Zahlungseingänge** lässt sich eine Buchung von der Anrechnung ausschließen. Der Ausschluss bleibt bei der automatischen Zuordnung und beim erneuten Import erhalten, bis die Buchung wieder berücksichtigt wird.

### Rechnungen per E-Mail

In den Rechnungseinstellungen lassen sich Praxisanschrift, Therapeutenanschrift, Praxis-E-Mail-Adresse und Logo hinterlegen. Beim Ausstellen werden die Angaben im Rechnungsdokument gespeichert. Für den Versand ist die dokumentierte Einwilligung für die jeweilige Empfängeradresse in der Patientenakte erforderlich.

Ein Anhang ist immer ein **kennwortgeschütztes PDF** (AES-256); lokal und im Praxisnetz (`local`, `lan`) ist das die einzige Versandart. Im Profil `saas` gibt es zusätzlich den **Download-Link** (24 Stunden, höchstens 5 Abrufe), wahlweise mit Kennwort. Das Kennwort erzeugt die Anwendung einmal je Patientenakte. Es steht nie in der Mail. Nach dem Versand und in der Patientenakte (Abschnitt „Rechnungen“) kann es angezeigt, kopiert oder als Zettel gedruckt und auf einem anderen Weg weitergegeben werden. Im Testversand ohne SMTP zeigt der Dialog einen Download-Link direkt an. Unter „Rechnungen“ gibt es außerdem einen CSV-Export für die Steuerberatung.

Für den echten Versand enthält die Servervariable `SMTP_ACCOUNTS` ein JSON-Objekt mit der Praxiskennung als Schlüssel. Der Wert enthält `host`, `port`, `user`, `password` und `from`. Die konfigurierte Adresse `from` muss der in der Praxis hinterlegten E-Mail-Adresse entsprechen. Port 465 verwendet direktes TLS, bei anderen Ports ist STARTTLS erforderlich. Für Demo-Praxen und Praxen ohne SMTP-Konfiguration wird lokal in den Mail-Ausgang zugestellt.
