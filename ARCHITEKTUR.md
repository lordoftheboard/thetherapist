# Praxisraum – Architektur der verschlüsselten Praxisverwaltung

Im Zielmodell arbeitet die Praxis mit einem installierten, signierten Client. Die SaaS verwaltet Zugänge, trennt Mandanten, synchronisiert verschlüsselte Daten und führt vorbereitete Versandaufträge aus. Der Client entschlüsselt die Patientenakte auf dem Praxisgerät. Patientinnen und Patienten können Anamnesebögen im Browser ausfüllen und freigegebene Dokumente ohne Installation abrufen.

## 1. Ausgangslage im Repository

Der aktuelle MVP ist eine responsive React-Anwendung mit Vite, einem Node.js-/Express-Server und SQLite. Der Server verarbeitet die fachlichen Daten im Klartext. Die nachfolgenden Abschnitte beschreiben den geplanten Umbau. Die bisherigen Windows- und macOS-Pakete starten den MVP mit einem lokalen Server und öffnen die Oberfläche im Browser.

| Bereich | Umsetzung im MVP |
|---|---|
| Anmeldung und Mandantentrennung | `accounts.sqlite` enthält u. a. Praxiszugänge, Sitzungen und die Zuordnung von Fragebogen-Tokens. Die API ermittelt die Praxis über die geprüfte Sitzung. Jede Praxis hat eine eigene Datei `<Praxis-ID>.sqlite` unter `DATA_DIR`. Aktuell gibt es einen Praxiszugang je Mandant. |
| Patientenakte | Stammdaten, Sitzungen, Anamnesen, Befunde, Termine und Rechnungen liegen in der Praxisdatenbank. Fotos, Scans und Fragebogenanhänge werden dort als Binärdaten gespeichert. |
| Dokumente | Der Server erstellt Rechnungen und Fragebogen-PDFs mit PDFKit. PDF.js zeigt Rechnungen im Browser an. Tesseract kann Scans auf dem App-Server verarbeiten. |
| Patientenlink | Der Server liefert einen leeren, für die Einladung festgelegten Fragebogen. Der Link gilt ab Erstellung zehn Minuten und wird mit der erfolgreichen Abgabe verbraucht. Heute verarbeitet der Server die Antworten und aktualisiert die Patientenakte. |
| Finanzen und Integrationen | Servermodule verarbeiten Tarife, Rechnungsstatus, Bank-CSV, Zahlungszuordnung und offene Beträge. Für Rechnungen gibt es einen lokalen Mail-Ausgang und optional SMTP. Weitere Integrationen sind Google-Kalender-Belegtzeiten und SMS-Erinnerungen. |

Implementierung und Betriebsparameter stehen in [server.js](server.js), [questionnaires.js](questionnaires.js), [invoice-lifecycle.js](invoice-lifecycle.js), [banking.js](banking.js) und der [README](README.md).

## 2. Zielarchitektur und Vertrauensgrenzen

```mermaid
flowchart TB
    Release["Unabhängige Release-Infrastruktur"] -->|"signiertes Installationspaket und Updates"| Client
    subgraph Praxis["Praxisgerät"]
        Client["Installierter Client mit React-Oberfläche"]
        Lokal["Entsperrte Akte, Suche, OCR, PDF und Abrechnung"]
        Client --- Lokal
    end
    subgraph Dienst["Praxisraum-SaaS"]
        API["API für Anmeldung, Berechtigungen und Synchronisierung"]
        Register[("Praxis-, Benutzer- und Gerätezuordnung")]
        Daten[("Getrennte Datenbank pro Praxis mit verschlüsselten Inhalten")]
        Versand["Freigaben und Versandaufträge"]
        API --- Register
        API --- Daten
        API --- Versand
    end
    Client <-->|"HTTPS, verschlüsselte Akten und erlaubte Metadaten"| API
    Formular["Patientenbrowser mit unabhängig ausgeliefertem Formular"] -->|"verschlüsselte Einsendung"| API
    Versand -->|"freigegebene Zustelldaten"| Provider["Mail- oder SMS-Dienst"]
```

**Schutzziel.** Eine Kopie der Praxisdatenbank, ein entwendetes Backup oder ein kompromittierter Speicher- und API-Server soll keine lesbaren Akten liefern. Dafür umfasst die Verschlüsselung auch Fotos, Unterschriften, Suchindizes, Buchungstexte und Dokumentkopien, aus denen sich Behandlungen rekonstruieren lassen. Ein kompromittiertes, entsperrtes Praxisgerät kann Klartext lesen. Ein kompromittierter Server kann außerdem Daten löschen, ältere Stände ausliefern oder die Synchronisierung unterbrechen. Vertraulichkeit, Integrität und Wiederherstellbarkeit erfordern jeweils eigene Maßnahmen.

**Vertrauen in den Client.** Der Client enthält Oberfläche und Kryptografie-Code. Updates werden vor der Installation gegen einen bereits vertrauenswürdigen Signaturschlüssel geprüft. Release-Zugang, Signierschlüssel und Update-Auslieferung sind von der SaaS-API zu trennen. API-Antworten werden als Daten verarbeitet. Als Desktop-Laufzeit kommen beispielsweise Tauri oder Electron infrage. Die Auswahl ist offen.

**Bewertete Alternativen.** Ein serverseitiger KMS, etwa OpenBao Transit, könnte pro Praxis einen Datenschlüssel schützen. In diesem Modell kann ein berechtigter Server Daten für PDF und OCR entschlüsseln. Bei einer reinen Browser-App mit lokaler Kryptografie vertraut die Praxis bei jedem Laden dem ausgelieferten Frontend. Der signierte Client reduziert diese Abhängigkeit vom SaaS-Betreiber und ermöglicht weiterhin zentrale Synchronisierung.

## 3. Schlüssel, Geräte und Wiederherstellung

| Schlüssel oder Zugang | Zweck und Speicherort |
|---|---|
| **Akten-DEK** (Data Encryption Key) | Zufälliger Datenschlüssel je Akte. Der Client verschlüsselt damit Inhalte oder schützt weitere Schlüssel für große Anhänge. Der Server speichert die verschlüsselten Daten und den verpackten DEK. |
| **Praxis-KEK** (Key Encryption Key) | Schützt die DEKs und den privaten Empfangsschlüssel der Praxis. Die Praxis verwaltet ihn beispielsweise in ihrem Bitwarden-Tresor. Bitwarden ist hier Aufbewahrungsort. Die App entsperrt die Schlüssel lokal. |
| **Empfangsschlüsselpaar** | Der öffentliche Schlüssel mit Schlüssel-ID und Status darf im Praxisprofil liegen. Der Patientenbrowser verwendet ihn für neue Einsendungen. Der passende private Schlüssel ist unter dem KEK geschützt und wird im Praxis-Client verwendet. |
| **Dokumentenkennwort des Patienten** | Eigenes zufälliges Geheimnis zum Öffnen eines PDF-Exports. Wenn die Praxis es für weitere Dokumente verwenden möchte, speichert der Client es unter dem Akten-DEK verschlüsselt. |
| **Signaturschlüssel für Releases** | Der Herausgeber signiert Updates. Der Client prüft sie mit dem mitgelieferten öffentlichen Prüfschlüssel. Die Release-Infrastruktur ist eine eigene Vertrauensdomäne. |

```mermaid
flowchart LR
    KEK["Praxis-KEK"] -->|"entsperrt lokal"| DEK["Akten-DEK"]
    DEK -->|"entschlüsselt"| Akte["Patientenakte und Dokumentenkennwort"]
    KEK -->|"entsperrt lokal"| Privat["Privater Empfangsschlüssel"]
    Pub["Öffentlicher Empfangsschlüssel"] -->|"schützt den Einmalschlüssel"| Umschlag["Verpackter Schlüssel der Einsendung"]
    Privat -->|"öffnet"| Umschlag
    Umschlag -->|"im Praxis-Client"| Einmal["Einmalschlüssel für genau diesen Bogen"]
```

Für die Umsetzung sind geprüfte Kryptografie-Bibliotheken und ein versioniertes Nachrichtenformat vorzusehen. Ein möglicher Baustein für Inhalte ist AES-256-GCM mit einem pro Schlüssel eindeutigen Nonce. Praxis-ID, Objekt-ID, Formatversion und Schlüssel-ID werden kryptografisch an das Objekt gebunden. Große Anhänge benötigen ein geeignetes, authentifiziertes Dateiformat. Verschlüsselte Inhalte und Schlüsselmaterial dürfen weder in Diagnoseprotokollen noch in ungeschützten temporären Dateien als Klartext zurückbleiben.

**Mehrere Geräte und Mitarbeitende.** SaaS-Anmeldung mit MFA, Gerätefreigabe und lokales Entsperren sind eigene Vorgänge. Ein bestehendes vertrauenswürdiges Gerät oder ein Wiederherstellungsgeheimnis autorisiert ein neues Gerät. Für Teams sind personenbezogene Berechtigungen und geräte- oder nutzerbezogen verpackte Schlüssel vorzusehen. Wer den gemeinsamen Praxis-KEK bereits kopiert hat, behält ihn auch nach Entzug des Logins. Sperren, Rotation und der Umgang mit bereits heruntergeladenen Daten gehören deshalb zusammen.

**Rotation und Verlust.** Bei einem planmäßigen KEK-Wechsel kann der Client die DEKs neu verpacken. Nach einem Schlüsselabfluss sind auch potenziell offengelegte DEKs und betroffene Inhalte zu betrachten. Neue Einladungen verwenden den aktuellen öffentlichen Empfangsschlüssel. Frühere private Schlüssel bleiben für ausstehende Einsendungen und benötigte Backups verfügbar. Eine separat verwahrte Wiederherstellungskopie mit erprobtem Wiederherstellungsablauf ist Voraussetzung für den produktiven Einsatz. Ein SaaS-Passwort-Reset stellt nur den Zugang zur API wieder her.

## 4. Anamnese ohne laufenden Praxis-Client

```mermaid
sequenceDiagram
    participant C as Praxis-Client
    participant S as SaaS
    participant P as Patientenbrowser
    C->>S: Einladung für eine Akte und Vorlagenversion anlegen
    C-->>P: Persönlichen Formularlink übermitteln
    P->>S: Leere Vorlage und Einladungsdaten abrufen
    P->>P: Praxisbindung und öffentlichen Empfangsschlüssel prüfen
    P->>P: Antworten, Unterschrift und Schmerzbild mit Einmalschlüssel verschlüsseln
    P->>S: Verschlüsselten Bogen und für die Praxis verpackten Einmalschlüssel abgeben
    S->>S: Gültigkeit prüfen, Einsendung speichern und Einladung atomar verbrauchen
    C->>S: Einsendung bei nächster Synchronisierung abrufen
    C->>C: Entschlüsseln, Stammdaten übernehmen und Anamnese mit Anhängen anlegen
```

Die Zehn-Minuten-Frist gilt auch beim Absenden. Der Patientenlink gibt ausschließlich die für den Bogen benötigte Vorlage frei. Im Zielmodell erstellt der entsperrte Praxis-Client Kurz- und Langfassung sowie den Verlaufseintrag. Eine bereits verarbeitete Einsendungs-ID verhindert doppelte Einträge bei Wiederholungen.

**Echtheit des Schlüssels.** Die Formularseite braucht eine vom API-Server unabhängig kontrollierte Auslieferung und einen verlässlichen Nachweis für die Bindung zwischen Praxis, Einladung und öffentlichem Schlüssel. Ein möglicher Entwurf ist eine vom Praxis-Client signierte Einladung mit einem separat bestätigten Prüfschlüssel. Ein Fingerabdruck aus derselben ungesicherten API-Antwort genügt dafür nicht. Auch Vorlagen und Bilder sind als passive Daten zu behandeln. Die Wahl des Verfahrens zur erstmaligen Bestätigung des Prüfschlüssels ist vor der Implementierung offen zu entscheiden.

## 5. PDF-Export, Downloadlink und Versand bei geschlossener Praxis

```mermaid
sequenceDiagram
    participant C as Entsperrter Praxis-Client
    participant S as SaaS und Versandwarteschlange
    participant P as Patient
    C->>C: Akte lokal öffnen und PDF mit Öffnungskennwort verschlüsseln
    C-->>P: Kennwort über getrennten, geprüften Kanal mitteilen
    C->>S: Verschlüsselten Export, Empfänger, Freigabe und Versandzeit speichern
    S-->>P: Zum Versandzeitpunkt einen 24 Stunden gültigen Link senden
    P->>S: Export während der Linkgültigkeit abrufen
    P->>P: PDF mit dem Dokumentenkennwort öffnen
    opt Link abgelaufen und Freigabe weiterhin aktiv
        P->>S: Ersatzlink anfordern
        S-->>P: Neuen Link an die bestätigte Adresse senden
    end
```

Der Server kann einen **vorbereiteten Export** bei geschlossenem Client versenden oder erneut zugänglich machen. Eine neue Akte mit inzwischen ergänzten Sitzungen kann er erst nach Verarbeitung durch einen entsperrten Client bereitstellen. Alternativ kann der Versanddienst das bereits geschützte PDF direkt anhängen. Die Einwilligung und die bestätigte Empfängeradresse müssen zur konkreten Freigabe passen. Für einen freigegebenen PDF-Anhang ist ein modernes Verschlüsselungsverfahren mit starkem Öffnungskennwort vorzusehen, etwa AES-256, Revision 6.

**Einstellungen für die Freigabe**

- **Kennwort.** Ein dauerhaftes Kennwort pro Patient vereinfacht wiederkehrende Rechnungen. Sein Verlust gefährdet alle erreichbaren PDFs mit demselben Kennwort. Für einen vollständigen Aktenexport kann die Praxis ein separates Exportkennwort verwenden. Ein Wechsel wirkt auf neu erzeugte PDFs.
- **Link und Freigabedauer.** Der Downloadlink gilt im Entwurf 24 Stunden. Ersatzlinks gehen nur innerhalb der von der Praxis festgelegten Freigabedauer an die bestätigte Adresse und ersetzen den alten Link. Widerruf und Ablauf beenden weitere Abrufe. Bereits heruntergeladene Kopien bleiben lesbar.
- **Zustelldaten.** Adresse, Versandzeit, Auftragsstatus und der neutrale Nachrichtentext stehen dem Versanddienst zur Verfügung. Das PDF-Kennwort wird separat übermittelt. Versandaufträge benötigen eine eindeutige ID, eine Prüfung von Widerruf und Einwilligung vor dem Versand sowie einen eigenen Status bei unklarem Provider-Ergebnis.

## 6. Fachfunktionen an der Verschlüsselungsgrenze

| Vorgang | Verarbeitung im Zielmodell |
|---|---|
| Patientenakte, Suche und OCR | Stammdaten, Verlauf, Fotos, Originalscans und erkannter Text werden im Client verarbeitet. Lokale Indizes und Caches benötigen denselben Schutz wie die Akte. |
| Rechnungen und Tarife | Der Client berechnet Positionen, Hausbesuchszuschläge und PDFs. Für mehrere Geräte muss eine einzige Stelle die jährlich fortlaufenden Rechnungsnummern pro Praxis atomar vergeben. Im Entwurf vergibt der Server die Nummer anhand einer eindeutigen Vorgangs-ID. Ausgestellte Rechnungen, Stornos und Gutschriften bleiben nachvollziehbar. |
| Bank-CSV, Zahlungszuordnung und Dashboard | Der Client liest Buchungstexte, Namen, IBAN, Rechnungen und Sitzungen aus den entschlüsselten Daten und berechnet die Zuordnung und offene Beträge. Der Server kann verschlüsselte Ergebnisse synchronisieren. Doppelte Importe und parallele Abrechnung müssen weiterhin erkannt werden. |
| Kalender und SMS | Vollständige Termin- und Patientendetails können lokal bleiben. Automatische SMS brauchen einen vorbereiteten Auftrag mit Zielnummer, erlaubtem Inhalt und Versandzeit. Kalender-Belegtzeiten und OAuth-Zugangsdaten haben eigene Berechtigungen und Aufbewahrungsregeln. |

Eine sinnvolle API beschränkt offen zugängliche Felder auf die für Berechtigungen, Synchronisierung und konkrete Aufträge benötigten Daten, etwa undurchsichtige Objekt-IDs, Revisionen, Freigabefristen und Zustellstatus. Auch diese Metadaten können Rückschlüsse auf ein Behandlungsverhältnis erlauben.

## 7. Versionswechsel und Migration

Client-Release, API-Version, serverseitiges SQLite-Schema und Format der verschlüsselten Nutzdaten werden unabhängig versioniert. Die **Formatversion** beschreibt, wie der Client einen Datensatz liest. Die **Revision** bezeichnet den aktuellen Änderungsstand dieses konkreten Datensatzes.

```mermaid
flowchart TD
    A["Server erweitern und bestehende Clients unterstützen"] --> B["Signierten Client ausrollen, der alte und neue Formate liest"]
    B --> C["Client entschlüsselt alten Datensatz und wandelt ihn lokal um"]
    C --> D{"Schreibformat erlaubt und Basisrevision aktuell?"}
    D -->|"Ja"| E["Atomar speichern und neue Revision bestätigen"]
    D -->|"Revision veraltet"| F["Aktuellen Stand laden und Konflikt lokal auflösen"]
    F --> D
    D -->|"Format zu alt"| G["Schreibzugriff stoppen, Entwurf sichern und Update anfordern"]
    E --> H["Nach Kompatibilitätsprüfung alte Schreibversion auslaufen lassen"]
```

**Release-Ablauf.** Der Client fragt unterstützte Funktionen, Lese- und Schreibformate sowie die Mindestversion ab. Zuerst wird der Server abwärtskompatibel erweitert. Danach kann der neue Client verteilt werden. Alte Clients dürfen unbekannte Felder oder neuere Formate nicht überschreiben. Änderungen an der Oberfläche benötigen meist keine Datenmigration. Für eine geänderte fachliche Bedeutung, etwa eine neue Darstellung der Sitzungsdauer, braucht es eine explizite Umwandlung.

**Offline, Abbruch und Wiederholung.** Ein Offline-Entwurf enthält seine Basisrevision und eine eindeutige Vorgangs-ID. Der Server akzeptiert eine Änderung nur gegen die erwartete Revision und bestätigt wiederholte Übertragungen desselben Vorgangs konsistent. Die Umwandlung erfolgt pro Objekt atomar und kann in kleinen Chargen fortgesetzt werden. Konflikte werden nach dem Entschlüsseln lokal aufgelöst. Nummernvergabe, Rechnungsstatus, Mailversand und Zahlungen brauchen eigene Regeln gegen doppelte Seiteneffekte.

**Erste Umstellung des heutigen MVP.** Vor dem Wechsel werden Umfang und Anzahl der Datensätze, Anhänge, Dokumente, Mailarchive und Integrationsdaten je Praxis erfasst. Nach gesichertem Backup und Wiederherstellungstest richtet die Praxis ihre Schlüssel ein. Ein autorisierter Client liest die bisherigen Daten über einen geschützten Kanal, verschlüsselt sie und schreibt eine getrennte Zielrepräsentation. Für den Umstieg ist ein kurzes Schreibfenster mit Sperre oder eine geprüfte Übernahme zwischenzeitlicher Änderungen nötig. Erst nach lokalem Entschlüsselungstest, Inhaltsabgleich und bestätigter Übernahme wird je Praxis umgeschaltet. Frühere Klartextbestände in SQLite-Dateien, WAL-Dateien, Exporten und Backups erhalten einen dokumentierten Umgang und Löschfristen unter Beachtung der Aufbewahrungspflichten.

**Rückkehr und Tests.** Ein Rollback darf neue Datenformate nicht durch eine ältere Version überschreiben. Für ein Release sind mindestens ein alter Client am neuen Server, ein neuer Client mit alter Akte, unterbrochene Migration, konkurrierende Offline-Änderungen und die Wiederherstellung eines älteren Backups mit den zugehörigen Schlüsselversionen zu prüfen. Bei einem Fehler kann die Migration pausieren, während die letzte verifizierte Fassung erhalten bleibt.

## 8. Betrieb und Rechtsrahmen in Österreich

Die Praxis ist für die Patientenakte typischerweise datenschutzrechtlich Verantwortliche. Der SaaS-Betreiber ist bei weisungsgebundener Verarbeitung typischerweise Auftragsverarbeiter. Gesundheitsdaten, sichtbare Metadaten, Support, Unterauftragnehmer, Aufbewahrung, Export bei Vertragsende und Wiederherstellung gehören in das Betriebs- und Vertragskonzept. Für die Risikobeurteilung sind die Rechtsgrundlagen und die Erforderlichkeit einer Datenschutz-Folgenabschätzung je Verarbeitung zu prüfen. Für freiberufliche Physiotherapiepraxen sind die berufsrechtliche Dokumentation, die grundsätzlich mindestens zehnjährige Aufbewahrung und die Verschwiegenheit zu berücksichtigen. Elektronische Weitergaben, insbesondere an andere Gesundheitsdiensteanbieter, sind gesondert auf den Anwendungsbereich des GTelG zu prüfen. [DSGVO, insbesondere Art. 9, 28, 32–35](https://eur-lex.europa.eu/eli/reg/2016/679/oj?locale=de) · [MTD-Gesetz 2024](https://www.ris.bka.gv.at/eli/bgbl/I/2024/100) · [Gesundheitstelematikgesetz 2012](https://www.ris.bka.gv.at/eli/bgbl/I/2012/111)

Für einen Vorfall muss der Betreiber ermitteln können, welche Mandanten, Metadaten, Geräte oder Schlüssel betroffen sind. Der Auftragsverarbeiter informiert betroffene Praxen unverzüglich. Die Praxis beurteilt Risiko, Behördenmeldung und gegebenenfalls Patienteninformation. Betriebsprotokolle sollen diese Prüfung ermöglichen und selbst frei von Akteninhalt, Schlüsseln und Zugriffstokens sein. Der Vorfallplan umfasst auch gesperrte Geräte, kompromittierte Release-Schlüssel und die Wiederherstellung aus Backups.

**Vor einer Pilotierung** braucht die Praxis Entscheidungen zur Desktop-Laufzeit, zu unterstützten Endgeräten, zur Freigabe weiterer Geräte, zur Prüfung von Einladungen, zur Schlüsselwiederherstellung, zu Offline-Konflikten und zu den sichtbaren Metadaten der Integrationen. Die Freigabe für echte Patientendaten setzt technische Prüfung des implementierten Verfahrens und eine rechtliche Bewertung der konkreten Betriebs- und Übermittlungswege voraus.
