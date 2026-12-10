// Migrationen der Praxisdatenbanken (eine SQLite-Datei je Praxis).
import {migrateLegacyQuestionnaires} from '../questionnaires.js';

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
      migrateLegacyQuestionnaires(db);
    }
  }
];
