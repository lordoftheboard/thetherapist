import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {seal,context} from '../crypto/envelope.js';
import {join} from 'node:path';
import {migrate, schemaVersion, SchemaTooNewError} from '../db/migrate.js';
import {tenantPool, records} from '../db/tenant.js';
import {tenantMigrations} from '../db/tenant-migrations.js';
import {openRegistry} from '../db/registry.js';
import {registryMigrations} from '../db/registry-migrations.js';
import {tempDir, cleanup} from './helpers.js';

const tables = db => db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map(row => row.name);

test('Neue Datenbanken erhalten das aktuelle Schema', () => {
  const dir = tempDir();
  try {
    const registry = openRegistry(dir);
    assert.equal(schemaVersion(registry.db), registryMigrations.length);
    assert.deepEqual(tables(registry.db), ['accounts', 'download_tokens', 'questionnaire_tokens', 'sessions', 'users']);
    const db = tenantPool(dir)('praxis');
    assert.equal(schemaVersion(db), tenantMigrations.length);
    for (const name of ['patients', 'appointments', 'findings', 'invoices', 'invoice_sessions', 'invoice_positions', 'settings', 'photos', 'session_photos', 'anamnesis_scans', 'shipments', 'questionnaire_responses', 'bank_bookings', 'billing_rates', 'invoice_documents', 'sent_mail', 'patient_secrets', 'downloads']) {
      assert.ok(tables(db).includes(name), name);
    }
    assert.ok(!tables(db).includes('records'));
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM billing_rates').get().n, 4);
  } finally { cleanup(dir); }
});

test('Bestehende Praxisdatenbank ohne Versionsnummer wird übernommen und korrigiert', () => {
  const dir = tempDir();
  try {
    // Stand einer Installation vor Einführung der Migrationen (user_version 0).
    const legacy = new DatabaseSync(join(dir, 'alt.sqlite'));
    legacy.exec(`
      CREATE TABLE records (type TEXT, id TEXT, body TEXT NOT NULL, PRIMARY KEY (type,id));
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE questionnaire_responses (id TEXT PRIMARY KEY, patient TEXT NOT NULL, created INTEGER NOT NULL, source TEXT NOT NULL, body TEXT NOT NULL);
      CREATE TABLE billing_rates (id TEXT PRIMARY KEY, therapy TEXT NOT NULL, duration INTEGER NOT NULL, starts TEXT NOT NULL, cents INTEGER NOT NULL, UNIQUE(therapy,duration,starts));
    `);
    const put = legacy.prepare('INSERT INTO records VALUES (?,?,?)');
    put.run('patients', 'p1', JSON.stringify({id: 'p1', name: 'Alt'}));
    put.run('appointments', 'a1', JSON.stringify({id: 'a1', patient: 'p1', status: 'Abgesagt'}));
    put.run('appointments', 'a2', JSON.stringify({id: 'a2', patient: 'p1', status: 'Geplant'}));
    put.run('findings', 'f1', JSON.stringify({id: 'f1', patient: 'p1', kind: 'session', appointmentId: 'a1'}));
    // Ein angepasster Starttarif darf nicht überschrieben werden.
    legacy.prepare("INSERT INTO billing_rates VALUES ('preset-physio-30','physio',30,'2024-01-01',6100)").run();
    legacy.prepare('INSERT INTO questionnaire_responses VALUES (?,?,?,?,?)').run('q1', 'p1', Date.UTC(2024, 0, 5), 'patient',
      JSON.stringify({template: {title: 'Anamnese', questions: []}, answers: {}}));
    legacy.close();

    const db = tenantPool(dir)('alt');
    assert.equal(schemaVersion(db), tenantMigrations.length);
    const body = (type, id) => { const {revision, ...rest} = records.get(db, type, id); assert.equal(revision, 1); return rest; };
    assert.deepEqual(body('appointments', 'a1'), {id: 'a1', patient: 'p1', cancelled: true});
    assert.deepEqual(body('appointments', 'a2'), {id: 'a2', patient: 'p1'});
    assert.deepEqual(body('findings', 'f1'), {id: 'f1', patient: 'p1', kind: 'session'});
    assert.equal(db.prepare("SELECT cents FROM billing_rates WHERE id='preset-physio-30'").get().cents, 6100);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM billing_rates').get().n, 4);
    const {finding} = db.prepare("SELECT finding FROM questionnaire_responses WHERE id='q1'").get();
    assert.ok(finding);
    assert.equal(body('findings', finding).kind, 'anamnesis');
    assert.equal(db.prepare("SELECT value FROM settings WHERE key='bank-patient-assignments-v1'").get().value, '1');
  } finally { cleanup(dir); }
});

test('Eine neuere Schemaversion wird nicht geöffnet', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA user_version=99');
  assert.throws(() => migrate(db, registryMigrations, 'test.sqlite'), SchemaTooNewError);
  assert.equal(schemaVersion(db), 99);
});

test('Eine fehlgeschlagene Migration hinterlässt keine Teiländerungen', () => {
  const db = new DatabaseSync(':memory:');
  const migrations = [
    {version: 1, name: 'eins', up: db => db.exec('CREATE TABLE a (x)')},
    {version: 2, name: 'zwei', up: db => { db.exec('CREATE TABLE b (x)'); throw Error('kaputt'); }}
  ];
  assert.throws(() => migrate(db, migrations, 'test.sqlite'), /Migration 2 \(zwei\).*kaputt/);
  assert.equal(schemaVersion(db), 1);
  assert.deepEqual(tables(db), ['a']);
});

test('Migrationen müssen lückenlos nummeriert sein', () => {
  const db = new DatabaseSync(':memory:');
  assert.throws(() => migrate(db, [{version: 2, name: 'falsch', up() {}}], 'test.sqlite'), /erwartet 1/);
});

// Praxisdatenbank auf Stand der Migration 1 (mit Tabelle records).
function versionOne(dir, name){
  const db = new DatabaseSync(join(dir, name + '.sqlite'));
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db, tenantMigrations.slice(0, 1), name);
  return db;
}

test('Migration 2 überführt records verlustfrei in relationale Tabellen', () => {
  const dir = tempDir();
  try {
    const old = versionOne(dir, 'v1');
    const put = (type, body) => old.prepare('INSERT INTO records VALUES (?,?,?)').run(type, body.id, JSON.stringify(body));
    const patient = {id: 'p1', name: 'Erika', email: 'e@example.org', phone: '+431234567', birth: '1980-01-01', sms: true, iban: 'AT611904300234573201',
      street: 'Gasse 1', postcode: '1010', city: 'Wien', country: 'Österreich', date: '2024-01-01', emailConsentAddress: 'e@example.org', emailAlternate: '',
      altesFeld: {notiz: 'aus früherer Version'}};
    const appointment = {id: 'a1', patient: 'p1', date: '2024-02-01', time: '09:00', title: 'Termin', duration: 50, sms: false, notes: '', houseVisit: false};
    const session = {id: 's1', patient: 'p1', kind: 'session', date: '2024-02-01', time: '09:00', duration: 45, therapy: 'physio', houseVisit: true, notes: 'gut', created: 1706774400000};
    const planned = {id: 's2', patient: 'p1', kind: 'session', date: '2030-01-01', time: '10:00', planned: true, created: 1706774400001};
    const invoice = {id: 'i1', patient: 'p1', title: 'Therapie', date: '2024-02-02', amount: 80.5, status: 'Offen', number: 'RE-2024-0001', positionMode: 'grouped',
      sessionIds: ['s1'], positions: [{sessionId: 's1', date: '2024-02-01', duration: 45, therapy: 'physio', priceCents: 5550, houseCents: 2500}]};
    const credit = {id: 'i2', patient: 'p1', title: 'Therapie', date: '2024-02-03', amount: -80.5, status: 'Storniert', number: 'RE-2024-0002', positionMode: 'grouped',
      sessionIds: [], creditFor: 'i1', referenceNumber: 'RE-2024-0001', cancelledOn: '2024-02-04'};
    const seeded = {id: 'i3', patient: 'p1', title: 'Altbestand', amount: 120, status: 'Bezahlt', date: '2023-12-01', number: 'RE-001'};
    for (const [type, body] of [['patients', patient], ['appointments', appointment], ['findings', session], ['findings', planned],
      ['invoices', invoice], ['invoices', credit], ['invoices', seeded]]) put(type, body);
    old.prepare("INSERT INTO photos VALUES ('p1','image/png',x'00')").run();
    old.prepare("INSERT INTO shipments VALUES ('a1','An Anbieter übergeben')").run();
    old.prepare('INSERT INTO questionnaire_responses VALUES (?,?,?,?,?)').run('q1', 'p1', 1706774400000, 'practice',
      JSON.stringify({template: {title: 'Bogen', questions: []}, answers: {'profile-name': 'Erika'}, signature: [[{x: 0, y: 0}]], entry: 's1'}));
    old.prepare("INSERT INTO invoice_documents VALUES ('i1','{\"practice\":\"Praxis\"}')").run();
    old.close();

    const db = tenantPool(dir)('v1');
    assert.equal(schemaVersion(db), tenantMigrations.length);
    const strip = ({revision, ...rest}) => rest;
    // Migration 8 vergibt Patientennummern nach Aufnahmedatum.
    assert.deepEqual(strip(records.get(db, 'patients', 'p1')), {...patient, number: 1});
    assert.deepEqual(strip(records.get(db, 'appointments', 'a1')), appointment);
    assert.deepEqual(strip(records.get(db, 'findings', 's1')), session);
    assert.deepEqual(strip(records.get(db, 'findings', 's2')), planned);
    assert.deepEqual(strip(records.get(db, 'invoices', 'i1')), invoice);
    assert.deepEqual(strip(records.get(db, 'invoices', 'i2')), credit);
    // Altbestand ohne Sitzungen erhält eine leere Sitzungsliste.
    assert.deepEqual(strip(records.get(db, 'invoices', 'i3')), {...seeded, sessionIds: []});
    assert.deepEqual(records.all(db, 'invoices').map(item => item.id), ['i1', 'i2', 'i3']);
    assert.equal(db.prepare('SELECT legacy FROM patients').get().legacy, JSON.stringify({altesFeld: {notiz: 'aus früherer Version'}}));
    const response = db.prepare('SELECT * FROM questionnaire_responses').get();
    assert.equal(response.finding, 's1');
    assert.deepEqual(JSON.parse(response.answers), {'profile-name': 'Erika'});
    assert.ok(tables(db).includes('photos'));
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { cleanup(dir); }
});

test('Migration 2 bricht bei verwaisten Datensätzen ohne Änderungen ab', () => {
  const dir = tempDir();
  try {
    const old = versionOne(dir, 'waise');
    old.prepare('INSERT INTO records VALUES (?,?,?)').run('appointments', 'a1', JSON.stringify({id: 'a1', patient: 'fehlt'}));
    old.close();
    assert.throws(() => tenantPool(dir)('waise'), /1 Termine ohne Patient/);
    const check = new DatabaseSync(join(dir, 'waise.sqlite'));
    assert.equal(schemaVersion(check), 1);
    assert.ok(tables(check).includes('records'));
    assert.ok(!tables(check).includes('patients'));
  } finally { cleanup(dir); }
});

test('Migration 10 übernimmt Fotos aus automatischen Platzhaltern und erhält bearbeitete Notizen', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    migrate(db, tenantMigrations.slice(0, 9));
    db.exec(`
      INSERT INTO patients(id) VALUES ('p1');
      INSERT INTO imports(id,created) VALUES ('i1',1);
      INSERT INTO findings(id,patient,kind,date,revision,notes) VALUES
        ('f1','p1','note','2023-05-01',1,''),
        ('f2','p1','note','2023-05-02',2,'eigene Notiz'),
        ('f3','p1','note','2023-05-03',1,'Dokument');
      INSERT INTO import_findings VALUES ('f1','i1','photos'), ('f2','i1','photos'), ('f3','i1','history');
      INSERT INTO session_photos VALUES
        ('photo1','findings','f1','image/jpeg',X'1234'),
        ('photo2','findings','f2','image/jpeg',X'2345');
      INSERT INTO imported_photos VALUES ('photo1','i1','p1','hash1'), ('photo2','i1','p1','hash2');
    `);
    for (const [id, notes] of [['f4',''], ['f5','Zusatz']]) {
      const encrypted = seal(Buffer.alloc(32), 1, notes, context('test','findings','notes',[id]));
      db.prepare("INSERT INTO findings(id,patient,kind,date,notes) VALUES (?,'p1','note','2023-05-04',?)").run(id, encrypted);
      db.prepare("INSERT INTO import_findings VALUES (?,'i1','photos')").run(id);
    }
    migrate(db, tenantMigrations);
    assert.deepEqual(db.prepare('SELECT id FROM findings ORDER BY id').all().map(row => row.id), ['f2','f3','f5']);
    assert.deepEqual({...db.prepare("SELECT type, entry, date, hex(bytes) AS bytes FROM session_photos WHERE id='photo1'").get()},
      {type:'patients',entry:'p1',date:'2023-05-01',bytes:'1234'});
    assert.equal(db.prepare("SELECT entry FROM session_photos WHERE id='photo2'").get().entry, 'f2');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM imported_photos').get().n, 2);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { db.close(); }
});

test('Speichern erhöht die Revision und erkennt veraltete Stände', () => {
  const dir = tempDir();
  try {
    const db = tenantPool(dir)('praxis');
    const patient = records.save(db, 'patients', {id: 'p1', name: 'Erika', sms: false});
    assert.equal(patient.revision, 1);
    records.save(db, 'patients', {...patient, name: 'Erika M.'}, {expectedRevision: 1});
    assert.equal(records.get(db, 'patients', 'p1').revision, 2);
    assert.throws(() => records.save(db, 'patients', {...patient, name: 'Veraltet'}, {expectedRevision: 1}), /zwischenzeitlich geändert/);
    assert.equal(records.get(db, 'patients', 'p1').name, 'Erika M.');
  } finally { cleanup(dir); }
});
