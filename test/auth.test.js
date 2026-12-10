import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {join, resolve} from 'node:path';
import {startServer, client, createPractice, tempDir, cleanup} from './helpers.js';
import {codeFor, counterAt} from '../auth/totp.js';
import {openRegistry} from '../db/registry.js';
import {registryMigrations} from '../db/registry-migrations.js';
import {migrate, schemaVersion} from '../db/migrate.js';
import {hashPassword} from '../auth/passwords.js';

const ownerPassword = 'leitung-passwort-123';
let server, dir, owner;

async function login(user, password, extra = {}){
  const api = client(server.base);
  const result = await api.post('/api/login', {slug: 'praxis', user, password, ...extra});
  return {api, result};
}

async function addUser(username, role){
  const created = await owner.post('/api/users', {username, displayName: username, role, password: 'vorlaeufig-123456'});
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const {api, result} = await login(username, 'vorlaeufig-123456');
  assert.equal(result.status, 200);
  assert.equal(result.data.mustChangePassword, true);
  assert.equal((await api.get('/api/data')).data.passwordChange, true);
  assert.equal((await api.post('/api/account/password', {current: 'vorlaeufig-123456', next: username + '-eigenes-pw'})).status, 200);
  assert.equal((await api.get('/api/data')).status, 200);
  return {api, user: created.data};
}

before(async () => {
  dir = tempDir();
  createPractice(dir, 'praxis', 'Praxis', 'leitung', ownerPassword);
  server = await startServer({dataDir: dir});
  ({api: owner} = await login('leitung', ownerPassword));
});
after(async () => { await server?.stop(); cleanup(dir); });

test('Rollen begrenzen den Zugriff auf dem Server', async () => {
  const patient = (await owner.post('/api/records/patients', {name: 'Erika Muster'})).data;
  const session = (await owner.post('/api/records/findings', {patient: patient.id, kind: 'session', date: '2024-05-02', time: '09:00', duration: 45, therapy: 'physio', notes: 'Vertrauliche Notiz'})).data;
  const anamnesis = (await owner.post('/api/records/findings', {patient: patient.id, kind: 'diagnosis', title: 'Befund', date: '2024-05-02', notes: 'Diagnose'})).data;
  const photo = 'data:image/png;base64,' + Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex').toString('base64');
  await owner.post('/api/session-photos/findings/' + session.id, {image: photo});
  const findingPhoto = (await owner.get('/api/data')).data.sessionPhotos.find(item => item.entry === session.id);

  const {api: office} = await addUser('verwaltung', 'office');
  const data = (await office.get('/api/data')).data;
  assert.deepEqual(data.findings.filter(item => item.patient === patient.id).map(item => item.id), [session.id]);
  const visible = data.findings.find(item => item.id === session.id);
  assert.equal(visible.notes, undefined);
  assert.equal(visible.duration, 45);
  assert.ok(!JSON.stringify(data).includes('Vertrauliche Notiz'));
  assert.ok(!data.sessionPhotos.some(item => item.entry === session.id));
  assert.equal((await office.get('/api/session-photos/' + findingPhoto.id)).status, 404);
  assert.equal((await office.post('/api/records/findings', {patient: patient.id, kind: 'diagnosis', title: 'X', date: '2024-05-02', notes: 'X'})).status, 403);
  assert.equal((await office.delete('/api/records/findings/' + anamnesis.id)).status, 403);
  assert.equal((await office.get('/api/patients/' + patient.id + '/questionnaires')).status, 403);
  assert.equal((await office.post('/api/records/patients', {name: 'Neuer Patient'})).status, 200);
  assert.equal((await office.post('/api/records/invoices', {patient: patient.id, title: 'Therapie', date: '2024-05-03', status: 'Entwurf', sessionIds: [session.id]})).status, 200);
  assert.equal((await office.get('/api/billing/rates')).status, 200);
  assert.equal((await office.post('/api/billing/rates', {therapy: 'physio', duration: 30, starts: '2026-01-01', amount: 1})).status, 403);
  assert.equal((await office.get('/api/users')).status, 403);
  assert.equal((await office.get('/api/audit')).status, 403);

  const {api: therapist} = await addUser('therapeutin', 'therapist');
  assert.equal((await therapist.post('/api/records/findings', {patient: patient.id, kind: 'diagnosis', title: 'Y', date: '2024-05-02', notes: 'Y'})).status, 200);
  assert.ok(JSON.stringify((await therapist.get('/api/data')).data).includes('Vertrauliche Notiz'));
  assert.equal((await therapist.post('/api/invoice-settings', {})).status, 403);
  assert.equal((await therapist.post('/api/users', {})).status, 403);

  // Unbekannte Routen sind für alle Rollen gesperrt.
  assert.equal((await owner.get('/api/gibt-es-nicht')).status, 403);
});

test('Benutzerverwaltung schützt die letzte Praxisleitung', async () => {
  const self = (await owner.get('/api/session')).data.account;
  assert.equal((await owner.put('/api/users/' + self.id, {displayName: 'X', role: 'owner', active: false})).status, 409);
  assert.equal((await owner.put('/api/users/' + self.id, {displayName: 'X', role: 'office', active: true})).status, 409);
  const {api: second, user} = await addUser('zweite.leitung', 'owner');
  // Eine zweite Praxisleitung kann die erste herabstufen, solange eine bleibt.
  assert.equal((await second.put('/api/users/' + self.id, {displayName: 'leitung', role: 'therapist', active: true})).status, 200);
  assert.equal((await owner.get('/api/users')).status, 403);
  assert.equal((await second.put('/api/users/' + self.id, {displayName: 'leitung', role: 'owner', active: true})).status, 200);
  assert.equal((await owner.get('/api/users')).status, 200);
  // Deaktivieren beendet die Sitzungen sofort.
  assert.equal((await owner.put('/api/users/' + user.id, {displayName: 'zweite.leitung', role: 'owner', active: false})).status, 200);
  assert.equal((await second.get('/api/data')).status, 401);
  assert.equal((await login('zweite.leitung', 'zweite.leitung-eigenes-pw')).result.status, 401);
  assert.equal((await owner.post('/api/users', {username: 'zweite.leitung', displayName: 'Doppelt', role: 'office', password: 'vorlaeufig-123456'})).status, 409);
  assert.equal((await owner.post('/api/users', {username: 'kurz', displayName: 'Kurz', role: 'office', password: 'zu-kurz'})).status, 400);
});

test('Zwei-Faktor-Anmeldung mit Schutz gegen wiederverwendete Codes', async () => {
  const {api, user} = await addUser('mfa.nutzer', 'therapist');
  const setup = await api.post('/api/account/mfa/setup');
  assert.equal(setup.status, 200);
  assert.match(setup.data.uri, /^otpauth:\/\/totp\/Praxisraum/);
  assert.match(setup.data.qr, /^<svg/);
  assert.equal((await api.post('/api/account/mfa/enable', {code: '000000'})).status, 400);
  assert.equal((await api.post('/api/account/mfa/enable', {code: codeFor(setup.data.secret, counterAt())})).status, 200);
  assert.equal((await api.get('/api/session')).data.account.mfa, true);

  const password = 'mfa.nutzer-eigenes-pw';
  const withoutCode = await login('mfa.nutzer', password);
  assert.equal(withoutCode.result.status, 401);
  assert.equal(withoutCode.result.data.mfaRequired, true);
  // Der Code des aktuellen Zeitschritts wurde bei der Einrichtung schon verwendet.
  assert.equal((await login('mfa.nutzer', password, {code: codeFor(setup.data.secret, counterAt())})).result.status, 401);
  const next = codeFor(setup.data.secret, counterAt() + 1);
  assert.equal((await login('mfa.nutzer', password, {code: next})).result.status, 200);
  assert.equal((await login('mfa.nutzer', password, {code: next})).result.status, 401);
  assert.equal((await login('mfa.nutzer', 'falsches-passwort', {code: codeFor(setup.data.secret, counterAt() + 1)})).result.status, 401);

  // Die Praxisleitung kann die Zwei-Faktor-Anmeldung zurücksetzen.
  assert.equal((await owner.delete('/api/users/' + user.id + '/mfa')).data.mfa, false);
  assert.equal((await login('mfa.nutzer', password)).result.status, 200);
});

test('Zugriffsprotokoll enthält Aufrufe, aber keine Inhalte', async () => {
  const patient = (await owner.post('/api/records/patients', {name: 'Protokoll Geheimname'})).data;
  await owner.get('/api/photo/' + patient.id);
  await login('leitung', 'falsches-passwort-xyz');
  const entries = (await owner.get('/api/audit')).data;
  assert.ok(entries.some(entry => entry.route === '/api/records/patients' && entry.method === 'POST' && entry.userName === 'leitung' && entry.status === 200));
  assert.ok(entries.some(entry => entry.route === '/api/photo/:id' && entry.target === patient.id && entry.status === 404));
  assert.ok(entries.some(entry => entry.route === '/api/login' && entry.status === 401));
  assert.ok(!JSON.stringify(entries).includes('Geheimname'));
  const forPatient = (await owner.get('/api/audit?target=' + patient.id)).data;
  assert.ok(forPatient.length >= 1 && forPatient.every(entry => entry.target === patient.id));
  const older = (await owner.get('/api/audit?before=' + entries.at(-1).id)).data;
  assert.ok(older.every(entry => entry.id < entries.at(-1).id));
});

test('Bestehender Praxis-Login wird zur Praxisleitung, Sitzungen bleiben gültig', () => {
  const legacyDir = tempDir();
  try {
    const db = new DatabaseSync(join(legacyDir, 'accounts.sqlite'));
    migrate(db, registryMigrations.slice(0, 1), 'accounts.sqlite');
    const {salt, hash} = hashPassword('altes-passwort-123');
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('t1', 'alt', 'Alte Praxis', 'chefin', salt, hash);
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run('t2', 'demo-t2', 'Demo', 'Lisa', null, null);
    db.prepare('INSERT INTO sessions VALUES (?,?,?)').run('token1', 't1', Date.now() + 60000);
    db.prepare('INSERT INTO questionnaire_tokens VALUES (?,?,?)').run('q1', 't1', Date.now() + 60000);
    db.close();
    const registry = openRegistry(legacyDir);
    assert.equal(schemaVersion(registry.db), registryMigrations.length);
    const user = registry.users.findLogin('alt', 'chefin');
    assert.equal(user.role, 'owner');
    assert.equal(user.hash, hash);
    const found = registry.sessions.lookup('token1');
    assert.equal(found.account.id, 't1');
    assert.equal(found.user.id, user.id);
    assert.equal(registry.accounts.get('t2').demo, 1);
    assert.equal(registry.users.findLogin('demo-t2', 'Lisa'), undefined);
    assert.equal(registry.questionnaireTokens.tenant('q1'), 't1');
  } finally { cleanup(legacyDir); }
});

test('Notfallbefehle setzen Passwort und Zwei-Faktor-Anmeldung zurück', async () => {
  const cliDir = tempDir();
  try {
    createPractice(cliDir, 'notfall', 'Notfall', 'chef', 'erstes-passwort-123');
    const run = (...args) => execFileSync(process.execPath, ['server.js', ...args], {
      cwd: resolve(import.meta.dirname, '..'), env: {...process.env, DATA_DIR: cliDir, PRACTICE_PASSWORD: 'neues-passwort-1234'}, encoding: 'utf8'
    });
    assert.match(run('reset-password', 'notfall', 'chef'), /Passwort gesetzt/);
    assert.match(run('reset-mfa', 'notfall', 'chef'), /entfernt/);
    assert.throws(() => run('reset-password', 'notfall', 'gibtsnicht'));
    const registry = openRegistry(cliDir);
    const user = registry.users.findLogin('notfall', 'chef');
    assert.equal(user.must_change_password, 1);
  } finally { cleanup(cliDir); }
});
