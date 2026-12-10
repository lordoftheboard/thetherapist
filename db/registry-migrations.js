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
  }
];
