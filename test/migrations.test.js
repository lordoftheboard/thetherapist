import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {migrate, schemaVersion, SchemaTooNewError} from '../db/migrate.js';
import {tenantPool} from '../db/tenant.js';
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
    assert.deepEqual(tables(registry.db), ['accounts', 'questionnaire_tokens', 'sessions']);
    const db = tenantPool(dir)('praxis');
    assert.equal(schemaVersion(db), tenantMigrations.length);
    for (const name of ['records', 'settings', 'photos', 'session_photos', 'anamnesis_scans', 'shipments', 'questionnaire_responses', 'bank_bookings', 'billing_rates', 'invoice_documents', 'sent_mail']) {
      assert.ok(tables(db).includes(name), name);
    }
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
    const body = (type, id) => JSON.parse(db.prepare('SELECT body FROM records WHERE type=? AND id=?').get(type, id).body);
    assert.deepEqual(body('appointments', 'a1'), {id: 'a1', patient: 'p1', cancelled: true});
    assert.deepEqual(body('appointments', 'a2'), {id: 'a2', patient: 'p1'});
    assert.deepEqual(body('findings', 'f1'), {id: 'f1', patient: 'p1', kind: 'session'});
    assert.equal(db.prepare("SELECT cents FROM billing_rates WHERE id='preset-physio-30'").get().cents, 6100);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM billing_rates').get().n, 4);
    const response = JSON.parse(db.prepare("SELECT body FROM questionnaire_responses WHERE id='q1'").get().body);
    assert.ok(response.entry);
    assert.equal(body('findings', response.entry).kind, 'anamnesis');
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
