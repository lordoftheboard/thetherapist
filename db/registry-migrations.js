// Migrationen der zentralen Registry (accounts.sqlite).
// Die Registry enthält keine Patientendaten: nur Praxen, Anmeldedaten,
// Sitzungen und die Zuordnung öffentlicher Links zu einer Praxis.

export const registryMigrations=[
  {
    version:1,
    name:'Ausgangsschema',
    up(db){
      // Ausgangsstand vor Einführung der Migrationen. IF NOT EXISTS, damit
      // bestehende Installationen (user_version 0) unverändert übernommen werden.
      db.exec(`
        CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, slug TEXT UNIQUE, name TEXT, user TEXT, salt TEXT, hash TEXT);
        CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, tenant TEXT, expires INTEGER);
        CREATE TABLE IF NOT EXISTS questionnaire_tokens (id TEXT PRIMARY KEY, tenant TEXT NOT NULL, expires INTEGER NOT NULL);
      `);
    }
  },
  {
    version:2,
    name:'Mehrere Benutzer je Praxis',
    up(db){
      // Bisher hatte jede Praxis genau einen Login in accounts. Er wird zum
      // ersten Benutzer mit der Rolle Praxisleitung. Bestehende Sitzungen
      // bleiben gültig und gehören diesem Benutzer.
      db.exec(`
        CREATE TABLE accounts_new (id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, demo INTEGER NOT NULL DEFAULT 0);
        INSERT INTO accounts_new SELECT id,slug,COALESCE(name,slug),hash IS NULL FROM accounts;

        CREATE TABLE users (
          id TEXT PRIMARY KEY,
          tenant TEXT NOT NULL REFERENCES accounts_new(id) ON DELETE CASCADE,
          username TEXT NOT NULL,
          display_name TEXT NOT NULL,
          role TEXT NOT NULL CHECK(role IN ('owner','therapist','office')),
          salt TEXT, hash TEXT,
          must_change_password INTEGER NOT NULL DEFAULT 0,
          totp_secret TEXT, totp_pending TEXT, totp_last INTEGER,
          active INTEGER NOT NULL DEFAULT 1,
          created INTEGER NOT NULL,
          UNIQUE(tenant,username)
        );
        INSERT INTO users (id,tenant,username,display_name,role,salt,hash,created)
          SELECT lower(hex(randomblob(16))),id,COALESCE(user,'praxisleitung'),COALESCE(user,'Praxisleitung'),'owner',salt,hash,
            CAST(unixepoch('subsec')*1000 AS INTEGER)
          FROM accounts;

        CREATE TABLE sessions_new (
          token TEXT PRIMARY KEY,
          user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          expires INTEGER NOT NULL
        );
        INSERT INTO sessions_new SELECT s.token,u.id,s.expires FROM sessions s JOIN users u ON u.tenant=s.tenant;

        CREATE TABLE questionnaire_tokens_new (id TEXT PRIMARY KEY, tenant TEXT NOT NULL REFERENCES accounts_new(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
        INSERT INTO questionnaire_tokens_new SELECT q.id,q.tenant,q.expires FROM questionnaire_tokens q JOIN accounts a ON a.id=q.tenant;

        DROP TABLE sessions;
        DROP TABLE questionnaire_tokens;
        DROP TABLE accounts;
        ALTER TABLE accounts_new RENAME TO accounts;
        ALTER TABLE sessions_new RENAME TO sessions;
        ALTER TABLE questionnaire_tokens_new RENAME TO questionnaire_tokens;
        CREATE INDEX sessions_user ON sessions(user);
      `);
    }
  },
  {
    version:3,
    name:'Download-Links für Rechnungen',
    up(db){
      // Wie questionnaire_tokens: nur der SHA-256 des Tokens und die Praxis.
      db.exec(`
        CREATE TABLE download_tokens (id TEXT PRIMARY KEY, tenant TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
        CREATE INDEX download_tokens_expires ON download_tokens(expires);
      `);
    }
  },
  {
    version:4,
    name:'Zwei-Faktor-Pflicht je Praxis',
    up(db){
      db.exec('ALTER TABLE accounts ADD COLUMN mfa_required INTEGER NOT NULL DEFAULT 0');
    }
  }
];
