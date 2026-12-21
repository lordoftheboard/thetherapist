// Migrationen der Praxisdatenbanken (eine SQLite-Datei je Praxis).
import {randomUUID} from 'node:crypto';
import {documentedAnswers} from '../questionnaire-pdf.js';

// Eingefrorene Fassung der früheren Funktion migrateLegacyQuestionnaires aus
// questionnaires.js. Sie arbeitet auf der Tabelle records, die Migration 2 auflöst,
// und darf deshalb nicht auf den aktuellen Code verweisen.
function legacyQuestionnaireEntries(db){
  const rows=db.prepare(`SELECT q.id,q.patient,q.created,q.body FROM questionnaire_responses q
    JOIN records p ON p.type='patients' AND p.id=q.patient
    WHERE COALESCE(json_extract(q.body,'$.entry'),'')=''`).all();
  const update=db.prepare('UPDATE questionnaire_responses SET body=? WHERE id=?');
  const noteSuffix='\n\nWeitere Antworten sind im ausgefüllten Fragebogen einsehbar.';
  for(const row of rows){
    const response=JSON.parse(row.body);
    const entry=randomUUID();
    const text=documentedAnswers(response.template,response.answers).map(({label,text})=>label+'\n'+text).join('\n\n');
    const notes=text.length>20000?text.slice(0,20000-noteSuffix.length)+noteSuffix:text||'Fragebogen ohne eingetragene Antworten.';
    const date=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin'}).format(row.created);
    db.prepare('INSERT INTO records VALUES (?,?,?)').run('findings',entry,JSON.stringify({
      id:entry,patient:row.patient,kind:'anamnesis',title:response.template.title,date,created:row.created,notes
    }));
    update.run(JSON.stringify({...response,entry}),row.id);
  }
}

// Bekannte Felder der früheren JSON-Datensätze je Typ. Alles andere landet in
// der Spalte legacy, damit beim Umbau nichts verloren geht.
const knownFields={
  patients:['id','name','email','phone','birth','sms','iban','street','postcode','city','country','date','emailConsentAddress','emailAlternate'],
  appointments:['id','patient','date','time','title','duration','sms','notes','cancelled','houseVisit'],
  findings:['id','patient','kind','title','date','time','duration','therapy','houseVisit','planned','notes','created'],
  invoices:['id','patient','title','date','amount','status','number','positionMode','creditFor','referenceNumber','cancelledOn','sessionIds','positions']
};
const legacyOf=type=>`NULLIF(json_remove(body,${knownFields[type].map(key=>`'$.${key}'`).join(',')}),'{}')`;
const field=key=>`json_extract(body,'$.${key}')`;

function failOnOrphans(db,checks){
  const found=checks.map(([label,sql])=>[label,db.prepare(`SELECT COUNT(*) AS n FROM (${sql})`).get().n]).filter(([,n])=>n>0);
  if(found.length){
    throw Error('Datensätze ohne zugehörigen Eintrag gefunden ('+found.map(([label,n])=>n+' '+label).join(', ')+'). '+
      'Die Umstellung wurde ohne Änderungen abgebrochen. Bitte Datenbank prüfen lassen.');
  }
}

export const tenantMigrations=[
  {
    version:1,
    name:'Ausgangsschema',
    up(db){
      // Ausgangsstand vor Einführung der Migrationen, zusammengeführt aus
      // server.js, questionnaires.js, banking.js, tariffs.js,
      // invoice-lifecycle.js und fake-mail.js. IF NOT EXISTS, damit bestehende
      // Praxisdatenbanken (user_version 0) ohne Datenverlust übernommen werden.
      db.exec(`
        CREATE TABLE IF NOT EXISTS records (type TEXT, id TEXT, body TEXT NOT NULL, PRIMARY KEY (type,id));
        CREATE TABLE IF NOT EXISTS photos (patient TEXT PRIMARY KEY, mime TEXT, bytes BLOB);
        CREATE TABLE IF NOT EXISTS session_photos (id TEXT PRIMARY KEY, type TEXT NOT NULL, entry TEXT NOT NULL, mime TEXT NOT NULL, bytes BLOB NOT NULL);
        CREATE INDEX IF NOT EXISTS session_photos_entry ON session_photos(type,entry);
        CREATE TABLE IF NOT EXISTS anamnesis_scans (photo TEXT PRIMARY KEY REFERENCES session_photos(id) ON DELETE CASCADE, status TEXT NOT NULL, text TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE IF NOT EXISTS shipments (appointment TEXT PRIMARY KEY, status TEXT);

        CREATE TABLE IF NOT EXISTS questionnaire_templates (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS questionnaire_images (id TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS questionnaire_invitations (id TEXT PRIMARY KEY, patient TEXT NOT NULL, template TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS questionnaire_responses (id TEXT PRIMARY KEY, patient TEXT NOT NULL, created INTEGER NOT NULL, source TEXT NOT NULL, body TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS questionnaire_responses_patient ON questionnaire_responses(patient,created);
        CREATE TABLE IF NOT EXISTS questionnaire_attachments (photo TEXT PRIMARY KEY REFERENCES session_photos(id) ON DELETE CASCADE, label TEXT NOT NULL);

        CREATE TABLE IF NOT EXISTS bank_accounts (id TEXT PRIMARY KEY, label TEXT NOT NULL, bank TEXT NOT NULL, iban TEXT NOT NULL UNIQUE);
        CREATE TABLE IF NOT EXISTS bank_bookings (account TEXT NOT NULL REFERENCES bank_accounts(id), fingerprint TEXT NOT NULL, occurrence INTEGER NOT NULL, date TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(account,fingerprint,occurrence));
        CREATE INDEX IF NOT EXISTS bank_bookings_date ON bank_bookings(date);
        CREATE TABLE IF NOT EXISTS bank_patient_assignments (
          account TEXT NOT NULL, fingerprint TEXT NOT NULL, occurrence INTEGER NOT NULL, patient TEXT,
          PRIMARY KEY(account,fingerprint,occurrence),
          FOREIGN KEY(account,fingerprint,occurrence) REFERENCES bank_bookings(account,fingerprint,occurrence) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS bank_receipt_assignments (
          account TEXT NOT NULL, fingerprint TEXT NOT NULL, occurrence INTEGER NOT NULL, invoice TEXT,
          PRIMARY KEY(account,fingerprint,occurrence),
          FOREIGN KEY(account,fingerprint,occurrence) REFERENCES bank_bookings(account,fingerprint,occurrence) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS bank_session_assignments (
          account TEXT NOT NULL, fingerprint TEXT NOT NULL, occurrence INTEGER NOT NULL, session TEXT,
          PRIMARY KEY(account,fingerprint,occurrence),
          FOREIGN KEY(account,fingerprint,occurrence) REFERENCES bank_bookings(account,fingerprint,occurrence) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS bank_prepayments (
          account TEXT NOT NULL, fingerprint TEXT NOT NULL, occurrence INTEGER NOT NULL, invoice TEXT NOT NULL,
          PRIMARY KEY(account,fingerprint,occurrence),
          FOREIGN KEY(account,fingerprint,occurrence) REFERENCES bank_bookings(account,fingerprint,occurrence) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS billing_rates (
          id TEXT PRIMARY KEY, therapy TEXT NOT NULL, duration INTEGER NOT NULL, starts TEXT NOT NULL, cents INTEGER NOT NULL,
          UNIQUE(therapy,duration,starts)
        );

        CREATE TABLE IF NOT EXISTS invoice_sequences (year TEXT PRIMARY KEY, last INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS invoice_documents (id TEXT PRIMARY KEY, presentation TEXT NOT NULL);

        CREATE TABLE IF NOT EXISTS sent_mail (
          id TEXT PRIMARY KEY, invoice TEXT NOT NULL, number TEXT NOT NULL,
          recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
          sentAt TEXT NOT NULL, filename TEXT NOT NULL, pdf BLOB NOT NULL
        );
        CREATE INDEX IF NOT EXISTS sent_mail_order ON sent_mail(sentAt DESC);
        CREATE TABLE IF NOT EXISTS mail_delivery (
          id TEXT PRIMARY KEY REFERENCES sent_mail(id) ON DELETE CASCADE,
          sender TEXT NOT NULL, mode TEXT NOT NULL, state TEXT NOT NULL
        );
      `);

      // Datenkorrekturen, die bisher bei jedem Öffnen liefen. Die heutige
      // Anwendung erzeugt diese Altformate nicht mehr, daher genügt ein Lauf.
      db.exec(`
        UPDATE records SET body=json_remove(body,'$.appointmentId')
          WHERE type='findings' AND json_extract(body,'$.kind')='session' AND json_type(body,'$.appointmentId') IS NOT NULL;
        UPDATE records
          SET body=json_remove(CASE WHEN json_extract(body,'$.status')='Abgesagt'
            THEN json_set(body,'$.cancelled',json('true')) ELSE body END,'$.status')
          WHERE type='appointments' AND json_type(body,'$.status') IS NOT NULL;
      `);

      // Bankbuchungen einem Patienten zuordnen (bisher migrateBankAssignments).
      if(!db.prepare("SELECT 1 FROM settings WHERE key='bank-patient-assignments-v1'").get()){
        db.exec(`
          INSERT OR IGNORE INTO bank_patient_assignments
            SELECT a.account,a.fingerprint,a.occurrence,json_extract(r.body,'$.patient')
            FROM bank_receipt_assignments a LEFT JOIN records r ON r.type='invoices' AND r.id=a.invoice;
          INSERT OR IGNORE INTO bank_patient_assignments
            SELECT a.account,a.fingerprint,a.occurrence,json_extract(r.body,'$.patient')
            FROM bank_session_assignments a LEFT JOIN records r ON r.type='findings' AND r.id=a.session;
          INSERT OR IGNORE INTO bank_patient_assignments
            SELECT a.account,a.fingerprint,a.occurrence,json_extract(r.body,'$.patient')
            FROM bank_prepayments a JOIN records r ON r.type='invoices' AND r.id=a.invoice;
          INSERT INTO settings (key,value) VALUES ('bank-patient-assignments-v1','1');
        `);
      }

      // Starttarife (bisher seedRates).
      const rate=db.prepare("INSERT OR IGNORE INTO billing_rates VALUES (?,?,?,'2024-01-01',?)");
      for(const values of [
        ['preset-physio-30','physio',30,5000],
        ['preset-physio-45','physio',45,8000],
        ['preset-neuro-60','neuro',60,10000],
        ['preset-house','house',0,2500]
      ])rate.run(...values);

      // Alte Fragebogenantworten ohne Verlaufseintrag nachtragen.
      legacyQuestionnaireEntries(db);
    }
  },
  {
    version:2,
    name:'Relationale Tabellen statt records',
    up(db){
      const patientOf=type=>`SELECT id FROM records WHERE type='${type}' AND (json_extract(body,'$.patient') IS NULL
        OR json_extract(body,'$.patient') NOT IN (SELECT id FROM records WHERE type='patients'))`;
      failOnOrphans(db,[
        ['Termine ohne Patient',patientOf('appointments')],
        ['Verlaufseinträge ohne Patient',patientOf('findings')],
        ['Rechnungen ohne Patient',patientOf('invoices')],
        ['Gutschriften ohne Ausgangsrechnung',`SELECT id FROM records WHERE type='invoices' AND json_extract(body,'$.creditFor') IS NOT NULL
          AND json_extract(body,'$.creditFor') NOT IN (SELECT id FROM records WHERE type='invoices')`],
        ['Patientenfotos ohne Patient',`SELECT patient FROM photos WHERE patient NOT IN (SELECT id FROM records WHERE type='patients')`],
        ['SMS-Status ohne Termin',`SELECT appointment FROM shipments WHERE appointment NOT IN (SELECT id FROM records WHERE type='appointments')`],
        ['Fragebögen ohne Patient',`SELECT id FROM questionnaire_responses WHERE patient NOT IN (SELECT id FROM records WHERE type='patients')`],
        ['Fragebögen ohne Verlaufseintrag',`SELECT id FROM questionnaire_responses WHERE json_extract(body,'$.entry') IS NOT NULL
          AND json_extract(body,'$.entry') NOT IN (SELECT id FROM records WHERE type='findings')`],
        ['Fragebogeneinladungen ohne Patient',`SELECT id FROM questionnaire_invitations WHERE patient NOT IN (SELECT id FROM records WHERE type='patients')`],
        ['Rechnungsdokumente ohne Rechnung',`SELECT id FROM invoice_documents WHERE id NOT IN (SELECT id FROM records WHERE type='invoices')`],
        ['doppelte Rechnungsnummern',`SELECT json_extract(body,'$.number') FROM records WHERE type='invoices' AND json_extract(body,'$.number') IS NOT NULL
          GROUP BY 1 HAVING COUNT(*)>1`]
      ]);

      db.exec(`
        CREATE TABLE patients (
          id TEXT PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 1,
          name TEXT, email TEXT, phone TEXT, birth TEXT, sms INTEGER, iban TEXT,
          street TEXT, postcode TEXT, city TEXT, country TEXT,
          email_consent_address TEXT, email_alternate TEXT, date TEXT, legacy TEXT
        );
        CREATE TABLE appointments (
          id TEXT PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 1,
          patient TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
          date TEXT, time TEXT, title TEXT, duration INTEGER, sms INTEGER, notes TEXT,
          cancelled INTEGER, house_visit INTEGER, legacy TEXT
        );
        CREATE INDEX appointments_patient ON appointments(patient);
        CREATE INDEX appointments_date ON appointments(date);
        CREATE TABLE findings (
          id TEXT PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 1,
          patient TEXT NOT NULL REFERENCES patients(id),
          kind TEXT, title TEXT, date TEXT, time TEXT, duration INTEGER, therapy TEXT,
          house_visit INTEGER, planned INTEGER, notes TEXT, created INTEGER, legacy TEXT
        );
        CREATE INDEX findings_patient ON findings(patient);
        CREATE TABLE invoices (
          id TEXT PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 1,
          patient TEXT NOT NULL REFERENCES patients(id),
          title TEXT, date TEXT, amount_cents INTEGER, status TEXT, number TEXT UNIQUE,
          position_mode TEXT, credit_for TEXT REFERENCES invoices(id), reference_number TEXT,
          cancelled_on TEXT, legacy TEXT
        );
        CREATE INDEX invoices_patient ON invoices(patient);
        -- Sitzungen bleiben auch nach dem Löschen eines Verlaufseintrags in alten,
        -- stornierten Rechnungen sichtbar; daher kein Fremdschlüssel auf findings.
        CREATE TABLE invoice_sessions (
          invoice TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
          position INTEGER NOT NULL, session TEXT NOT NULL,
          PRIMARY KEY(invoice,position)
        );
        CREATE INDEX invoice_sessions_session ON invoice_sessions(session);
        CREATE TABLE invoice_positions (
          invoice TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
          position INTEGER NOT NULL, session TEXT, date TEXT, duration INTEGER, therapy TEXT,
          price_cents INTEGER, house_cents INTEGER,
          PRIMARY KEY(invoice,position)
        );
      `);

      db.exec(`
        INSERT INTO patients (id,name,email,phone,birth,sms,iban,street,postcode,city,country,email_consent_address,email_alternate,date,legacy)
          SELECT id,${['name','email','phone','birth','sms','iban','street','postcode','city','country','emailConsentAddress','emailAlternate','date'].map(field).join(',')},${legacyOf('patients')}
          FROM records WHERE type='patients';
        INSERT INTO appointments (id,patient,date,time,title,duration,sms,notes,cancelled,house_visit,legacy)
          SELECT id,${['patient','date','time','title','duration','sms','notes','cancelled','houseVisit'].map(field).join(',')},${legacyOf('appointments')}
          FROM records WHERE type='appointments';
        INSERT INTO findings (id,patient,kind,title,date,time,duration,therapy,house_visit,planned,notes,created,legacy)
          SELECT id,${['patient','kind','title','date','time','duration','therapy','houseVisit','planned','notes','created'].map(field).join(',')},${legacyOf('findings')}
          FROM records WHERE type='findings';
        INSERT INTO invoices (id,patient,title,date,amount_cents,status,number,position_mode,credit_for,reference_number,cancelled_on,legacy)
          SELECT id,${field('patient')},${field('title')},${field('date')},CAST(ROUND(${field('amount')}*100) AS INTEGER),
            ${['status','number','positionMode','creditFor','referenceNumber','cancelledOn'].map(field).join(',')},${legacyOf('invoices')}
          FROM records WHERE type='invoices';
        INSERT INTO invoice_sessions (invoice,position,session)
          SELECT r.id,CAST(s.key AS INTEGER),s.value FROM records r, json_each(r.body,'$.sessionIds') s
          WHERE r.type='invoices' AND json_type(r.body,'$.sessionIds')='array';
        INSERT INTO invoice_positions (invoice,position,session,date,duration,therapy,price_cents,house_cents)
          SELECT r.id,CAST(p.key AS INTEGER),json_extract(p.value,'$.sessionId'),json_extract(p.value,'$.date'),json_extract(p.value,'$.duration'),
            json_extract(p.value,'$.therapy'),json_extract(p.value,'$.priceCents'),json_extract(p.value,'$.houseCents')
          FROM records r, json_each(r.body,'$.positions') p
          WHERE r.type='invoices' AND json_type(r.body,'$.positions')='array';
      `);

      // Abhängige Tabellen mit Fremdschlüsseln neu aufbauen (SQLite kann
      // Fremdschlüssel nicht nachträglich hinzufügen).
      db.exec(`
        CREATE TABLE photos_new (patient TEXT PRIMARY KEY REFERENCES patients(id) ON DELETE CASCADE, mime TEXT NOT NULL, bytes BLOB NOT NULL);
        INSERT INTO photos_new SELECT patient,mime,bytes FROM photos;
        DROP TABLE photos;
        ALTER TABLE photos_new RENAME TO photos;

        CREATE TABLE shipments_new (appointment TEXT PRIMARY KEY REFERENCES appointments(id) ON DELETE CASCADE, status TEXT);
        INSERT INTO shipments_new SELECT appointment,status FROM shipments;
        DROP TABLE shipments;
        ALTER TABLE shipments_new RENAME TO shipments;

        CREATE TABLE questionnaire_responses_new (
          id TEXT PRIMARY KEY,
          patient TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
          finding TEXT REFERENCES findings(id) ON DELETE CASCADE,
          created INTEGER NOT NULL, source TEXT NOT NULL,
          template TEXT NOT NULL, answers TEXT NOT NULL, signature TEXT
        );
        INSERT INTO questionnaire_responses_new
          SELECT id,patient,json_extract(body,'$.entry'),created,source,
            json_extract(body,'$.template'),COALESCE(json_extract(body,'$.answers'),'{}'),json_extract(body,'$.signature')
          FROM questionnaire_responses ORDER BY rowid;
        DROP TABLE questionnaire_responses;
        ALTER TABLE questionnaire_responses_new RENAME TO questionnaire_responses;
        CREATE INDEX questionnaire_responses_patient ON questionnaire_responses(patient,created);
        CREATE INDEX questionnaire_responses_finding ON questionnaire_responses(finding);

        CREATE TABLE questionnaire_invitations_new (
          id TEXT PRIMARY KEY, patient TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
          template TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0
        );
        INSERT INTO questionnaire_invitations_new SELECT id,patient,template,expires,used FROM questionnaire_invitations;
        DROP TABLE questionnaire_invitations;
        ALTER TABLE questionnaire_invitations_new RENAME TO questionnaire_invitations;

        CREATE TABLE invoice_documents_new (id TEXT PRIMARY KEY REFERENCES invoices(id) ON DELETE CASCADE, presentation TEXT NOT NULL);
        INSERT INTO invoice_documents_new SELECT id,presentation FROM invoice_documents;
        DROP TABLE invoice_documents;
        ALTER TABLE invoice_documents_new RENAME TO invoice_documents;

        DROP TABLE records;
      `);
      const broken=db.prepare('PRAGMA foreign_key_check').all();
      if(broken.length)throw Error('Fremdschlüsselprüfung fehlgeschlagen: '+broken.length+' Verweise.');
    }
  },
  {
    version:3,
    name:'Zugriffsprotokoll',
    up(db){
      // Wer hat wann welche Funktion für welchen Datensatz aufgerufen.
      // Enthält bewusst keine Inhalte, nur IDs.
      db.exec(`
        CREATE TABLE audit_log (
          id INTEGER PRIMARY KEY,
          at INTEGER NOT NULL,
          user TEXT, user_name TEXT, role TEXT,
          method TEXT NOT NULL, route TEXT NOT NULL, target TEXT,
          status INTEGER NOT NULL
        );
        CREATE INDEX audit_log_at ON audit_log(at);
        CREATE INDEX audit_log_target ON audit_log(target);
      `);
    }
  },
  {
    version:4,
    name:'Vorbereitung der Feldverschlüsselung',
    up(db){
      db.exec(`
        -- Geheimnisse wie OAuth-Tokens getrennt von den allgemeinen Einstellungen.
        CREATE TABLE secrets (name TEXT PRIMARY KEY, value);
        INSERT INTO secrets SELECT 'google',value FROM settings WHERE key='google';
        DELETE FROM settings WHERE key='google';

        -- Betrag als Strukturspalte, damit nicht im sensiblen body gefiltert wird.
        ALTER TABLE bank_bookings ADD COLUMN cents INTEGER;
        UPDATE bank_bookings SET cents=CAST(json_extract(body,'$.cents') AS INTEGER);

        -- Versandaufträge: Zielnummer für SMS-Erinnerungen bewusst im Klartext,
        -- damit der Versand ohne entsperrten Praxisschlüssel läuft.
        CREATE TABLE sms_jobs (
          appointment TEXT PRIMARY KEY REFERENCES appointments(id) ON DELETE CASCADE,
          phone TEXT NOT NULL
        );

        -- Kopien des Praxisschlüssels, je Benutzer mit dessen Passwort oder
        -- mit dem Wiederherstellungsschlüssel verpackt.
        CREATE TABLE key_wraps (
          holder TEXT PRIMARY KEY,
          kind TEXT NOT NULL CHECK(kind IN ('password','recovery')),
          salt BLOB, params TEXT,
          wrapped BLOB NOT NULL,
          created INTEGER NOT NULL
        );
        -- Mit dem Praxisschlüssel verpackte Schlüssel: Datenschlüssel und das
        -- Schlüsselpaar für Eingänge, die ohne entsperrte Praxis ankommen.
        CREATE TABLE practice_keys (
          id INTEGER PRIMARY KEY,
          purpose TEXT NOT NULL CHECK(purpose IN ('data','index','inbox')),
          public BLOB,
          wrapped BLOB NOT NULL,
          created INTEGER NOT NULL
        );
        -- Eingänge (z. B. öffentliche Fragebögen), die erst nach dem
        -- Entsperren verarbeitet werden.
        CREATE TABLE inbox (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          created INTEGER NOT NULL,
          body BLOB NOT NULL
        );
      `);
      // Versandaufträge für künftige Termine. Bis hierher ist alles Klartext.
      const valid=/^\+[1-9]\d{6,14}$/;
      const insert=db.prepare('INSERT INTO sms_jobs VALUES (?,?)');
      for(const row of db.prepare(`SELECT a.id,p.phone FROM appointments a JOIN patients p ON p.id=a.patient
        WHERE a.sms=1 AND COALESCE(a.cancelled,0)=0 AND p.sms=1 AND a.date>=date('now','-1 day')
        AND a.id NOT IN (SELECT appointment FROM shipments)`).all()){
        if(valid.test(row.phone||''))insert.run(row.id,row.phone);
      }
    }
  },
  {
    version:5,
    name:'Geschützter Rechnungsversand',
    up(db){
      db.exec(`
        -- Öffnungskennwort für Rechnungs-PDFs je Patient, damit Folgerechnungen
        -- dasselbe Kennwort verwenden.
        CREATE TABLE patient_secrets (
          patient TEXT PRIMARY KEY REFERENCES patients(id) ON DELETE CASCADE,
          pdf_password
        );
        -- Rechnungen zum Herunterladen. id ist der SHA-256 des Tokens, pdf ist
        -- mit einem aus dem Token abgeleiteten Schlüssel verschlüsselt. Ohne den
        -- Link ist die Datei daher auch für den Server nicht lesbar.
        CREATE TABLE downloads (
          id TEXT PRIMARY KEY,
          invoice TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
          mail TEXT,
          filename TEXT NOT NULL,
          pdf BLOB NOT NULL,
          protected INTEGER NOT NULL,
          created INTEGER NOT NULL,
          expires INTEGER NOT NULL,
          max_downloads INTEGER NOT NULL,
          downloads INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX downloads_expires ON downloads(expires);
        -- Versandart einer Rechnungsmail: Anhang oder Link, mit oder ohne Kennwort.
        ALTER TABLE sent_mail ADD COLUMN delivery TEXT;
        ALTER TABLE sent_mail ADD COLUMN protected INTEGER;
      `);
    }
  },
  {
    version:6,
    name:'Kartenzahlungen am Terminal',
    up(db){
      db.exec(`
        -- Zahlungen am Kartenterminal (Stripe, Viva, SumUp). external ist die
        -- Kennung beim Anbieter, details weitere Kennungen als JSON. Keine
        -- Kartendaten: die verarbeitet nur das Terminal.
        CREATE TABLE card_payments (
          id TEXT PRIMARY KEY,
          invoice TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
          provider TEXT NOT NULL,
          external TEXT,
          details TEXT NOT NULL DEFAULT '{}',
          cents INTEGER NOT NULL CHECK(cents>0),
          status TEXT NOT NULL CHECK(status IN ('starting','pending','succeeded','failed','cancelled')),
          message TEXT,
          created INTEGER NOT NULL,
          finished INTEGER,
          user TEXT
        );
        CREATE INDEX card_payments_invoice ON card_payments(invoice);
        -- Je Rechnung höchstens eine laufende Zahlung.
        CREATE UNIQUE INDEX card_payments_running ON card_payments(invoice) WHERE status IN ('starting','pending');
      `);
    }
  },
  {
    version:7,
    name:'Dokumente in der Patientenakte und Import aus Ordnern',
    up(db){
      db.exec(`
        -- Importläufe aus einem Ordner, damit sich ein Lauf rückgängig machen lässt.
        CREATE TABLE imports (
          id TEXT PRIMARY KEY,
          created INTEGER NOT NULL,
          user TEXT,
          user_name TEXT,
          undone INTEGER
        );
        -- Beliebige Dateien zu einem Patienten. name, bytes und sha256 sind
        -- sensibel; sha256 erkennt beim erneuten Import doppelte Dateien.
        CREATE TABLE patient_documents (
          id TEXT PRIMARY KEY,
          patient TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          mime TEXT NOT NULL,
          size INTEGER NOT NULL,
          modified TEXT,
          created INTEGER NOT NULL,
          import TEXT REFERENCES imports(id) ON DELETE SET NULL,
          sha256 TEXT NOT NULL,
          bytes BLOB NOT NULL
        );
        CREATE INDEX patient_documents_patient ON patient_documents(patient);
        CREATE INDEX patient_documents_import ON patient_documents(import);
        -- Vom Import neu angelegte Patienten.
        CREATE TABLE import_patients (
          import TEXT NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
          patient TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
          PRIMARY KEY(import,patient)
        );
      `);
    }
  },
  {
    version:8,
    name:'Patientennummern',
    up(db){
      db.exec(`
        -- Fortlaufende Patientennummer, z. B. für die Zahlungsreferenz auf
        -- Rechnungen. Bestehende Patienten werden nach Aufnahmedatum nummeriert.
        ALTER TABLE patients ADD COLUMN number INTEGER;
        WITH ordered AS (SELECT id,ROW_NUMBER() OVER (ORDER BY date,rowid) AS n FROM patients)
          UPDATE patients SET number=(SELECT n FROM ordered WHERE ordered.id=patients.id);
        CREATE UNIQUE INDEX patients_number ON patients(number);
      `);
    }
  },
  {
    version:9,
    name:'Import: Verlauf und Sitzungsfotos',
    up(db){
      db.exec(`
        -- Verlaufseinträge, die ein Import angelegt hat (aus Textdokumenten
        -- oder für importierte Fotos). Rückgängig löscht sie wieder.
        CREATE TABLE import_findings (
          finding TEXT PRIMARY KEY REFERENCES findings(id) ON DELETE CASCADE,
          import TEXT NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
          role TEXT NOT NULL -- history (Datumsblock), preamble (Vorgeschichte) oder photos (nur für Fotos)
        );
        CREATE INDEX import_findings_import ON import_findings(import);
        -- Importierte Fotos unter den Sitzungsfotos. sha256 (sensibel) erkennt
        -- beim erneuten Import doppelte Fotos.
        CREATE TABLE imported_photos (
          photo TEXT PRIMARY KEY REFERENCES session_photos(id) ON DELETE CASCADE,
          import TEXT REFERENCES imports(id) ON DELETE SET NULL,
          patient TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
          sha256 TEXT NOT NULL
        );
        CREATE INDEX imported_photos_patient ON imported_photos(patient);
      `);
    }
  },
  {
    version:10,
    name:'Sitzungsfotos direkt in der Patientenakte',
    up(db){
      db.exec(`
        ALTER TABLE session_photos ADD COLUMN date TEXT;

        -- Nur automatisch erzeugte, unberührte Fotoeinträge umstellen.
        -- Leerer verschlüsselter Text im Format v1 hat nur den 11-Byte-Kopf,
        -- die 12-Byte-Nonce und den 16-Byte-Tag. Längere Notizen erhalten.
        CREATE TEMP TABLE photo_placeholders AS
          SELECT f.id,f.patient,f.date FROM findings f JOIN import_findings i ON i.finding=f.id
          WHERE i.role='photos' AND f.kind='note' AND f.revision=1
            AND (f.notes IS NULL OR f.notes='' OR
                 (length(f.notes)=39 AND substr(f.notes,1,7)=X'00505258010100'))
            AND NOT EXISTS (SELECT 1 FROM questionnaire_responses q WHERE q.finding=f.id);

        UPDATE session_photos AS p SET type='patients',entry=f.patient,date=f.date
          FROM photo_placeholders f WHERE p.type='findings' AND p.entry=f.id;
        DELETE FROM findings WHERE id IN (SELECT id FROM photo_placeholders);
        DROP TABLE photo_placeholders;
      `);
    }
  },
  {
    version:11,
    name:'Gratisbehandlungen',
    up(db){
      db.exec('ALTER TABLE findings ADD COLUMN free_of_charge INTEGER');
    }
  },
  {
    version:12,
    name:'Versandfassung von Rechnungs-PDFs archivieren',
    up(db){
      db.exec('ALTER TABLE sent_mail ADD COLUMN sent_pdf BLOB');
    }
  },
  {
    version:13,
    name:'Rechnungslinks im Mail-Ausgang',
    up(db){
      db.exec('ALTER TABLE sent_mail ADD COLUMN download_url TEXT');
    }
  },
  {
    version:14,
    name:'Verordnungen und zugeordnete Behandlungen',
    up(db){
      db.exec(`
        CREATE TABLE prescriptions (
          id TEXT PRIMARY KEY, patient TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
          document TEXT REFERENCES patient_documents(id) ON DELETE SET NULL,
          therapy TEXT NOT NULL, units TEXT NOT NULL, duration TEXT NOT NULL,
          house_visit TEXT NOT NULL, created INTEGER NOT NULL
        );
        CREATE INDEX prescriptions_patient ON prescriptions(patient);
        ALTER TABLE findings ADD COLUMN prescription TEXT REFERENCES prescriptions(id) ON DELETE SET NULL;
      `);
    }
  },
  {
    version:15,
    name:'Verordnungsdatum',
    up(db){
      db.exec('ALTER TABLE prescriptions ADD COLUMN date TEXT');
    }
  },
  {
    version:16,
    name:'Rechnungen nach Verordnung',
    up(db){
      db.exec(`
        ALTER TABLE invoices ADD COLUMN prescription TEXT;
        ALTER TABLE invoice_positions ADD COLUMN quantity INTEGER;
        ALTER TABLE invoice_positions ADD COLUMN treatment_dates TEXT;
      `);
    }
  },
  {
    version:17,
    name:'Mehrere Leistungen und Arztname auf Verordnungen',
    up(db){
      db.exec(`
        ALTER TABLE prescriptions ADD COLUMN doctor TEXT;
        CREATE TABLE prescription_services (
          prescription TEXT NOT NULL REFERENCES prescriptions(id) ON DELETE CASCADE,
          position INTEGER NOT NULL,
          therapy TEXT NOT NULL, units TEXT NOT NULL, duration TEXT NOT NULL, house_visit TEXT NOT NULL,
          PRIMARY KEY(prescription,position)
        );
      `);
    }
  },
  {
    version:18,
    name:'Verordnungsposition je Behandlung',
    up(db){
      db.exec('ALTER TABLE findings ADD COLUMN prescription_service TEXT');
    }
  },
  {
    version:19,
    name:'Bearbeitbare Rechnungsentwürfe',
    up(db){
      db.exec(`
        ALTER TABLE invoices ADD COLUMN edited_rows TEXT;
        ALTER TABLE invoices ADD COLUMN footer_text TEXT;
      `);
    }
  },
  {
    version:20,
    name:'Zahlungsangaben je Rechnung',
    up(db){
      db.exec(`
        ALTER TABLE invoices ADD COLUMN payment_terms TEXT;
        ALTER TABLE invoices ADD COLUMN payment_iban TEXT;
        ALTER TABLE invoices ADD COLUMN payment_reference TEXT;
      `);
    }
  },
  {
    version:21,
    name:'Standard-Zahlungsangaben für Rechnungsentwürfe',
    up(db){
      db.exec(`UPDATE invoices SET payment_terms=NULL,payment_iban=NULL,payment_reference=NULL
        WHERE status='Entwurf' AND (payment_terms IS NOT NULL OR payment_iban IS NOT NULL OR payment_reference IS NOT NULL)`);
    }
  },
  {
    version:22,
    name:'Bearbeitbarer Überweisungstext',
    up(db){
      db.exec('ALTER TABLE invoices ADD COLUMN custom_payment_text INTEGER');
    }
  }
];
