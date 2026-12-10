import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync, execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {join, resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {request as httpsRequest} from 'node:https';
import {get as httpGet} from 'node:http';
import {loadProfile, ProfileError, hostName} from '../config/profile.js';
import {codeFor, counterAt} from '../auth/totp.js';
import {startServer, createPractice, client, tempDir, cleanup, serverKeyFile} from './helpers.js';

const root = resolve(import.meta.dirname, '..');
const password = 'sehr-geheimes-passwort';
const dataDir = '/srv/praxis/data';
const key = {SERVER_KEY_FILE: '/etc/praxisraum/server.key', DATA_DIR: dataDir};

test('Profile: sichere Vorgaben und verständliche Fehler', () => {
  const local = loadProfile({...key});
  assert.equal(local.name, 'local');
  assert.equal(local.bind, '127.0.0.1');
  assert.equal(local.demo, false);
  assert.equal(local.publicUrl, null);
  assert.ok(local.allowedHosts.has('localhost'));
  assert.throws(() => loadProfile({...key, PRACTICE_BIND_ADDRESS: '0.0.0.0'}), ProfileError);
  assert.throws(() => loadProfile({...key, PRAXIS_PROFILE: 'cloud'}), /local, lan oder saas/);
  assert.equal(loadProfile({...key, DEMO: '1'}).demo, true);

  assert.throws(() => loadProfile({...key, PRAXIS_PROFILE: 'lan'}), /PUBLIC_URL mit https/);
  const lan = loadProfile({...key, PRAXIS_PROFILE: 'lan', PUBLIC_URL: 'https://praxis.lan/'});
  assert.equal(lan.bind, '127.0.0.1', 'ohne eigenes Zertifikat nur hinter einem Proxy');
  assert.equal(lan.publicUrl, 'https://praxis.lan');
  assert.equal(lan.allowedHosts, null);
  assert.throws(() => loadProfile({...key, PRAXIS_PROFILE: 'lan', PUBLIC_URL: 'https://praxis.lan', PRACTICE_BIND_ADDRESS: '0.0.0.0'}), /TLS-Proxy/);
  assert.equal(loadProfile({...key, PRAXIS_PROFILE: 'lan', PUBLIC_URL: 'https://praxis.lan', TLS_CERT_FILE: 'c.pem', TLS_KEY_FILE: 'k.pem'}).bind, '0.0.0.0');
  assert.throws(() => loadProfile({...key, PRAXIS_PROFILE: 'lan', PUBLIC_URL: 'https://praxis.lan', TLS_CERT_FILE: 'c.pem'}), /TLS_KEY_FILE/);
  assert.throws(() => loadProfile({...key, PRAXIS_PROFILE: 'lan', PUBLIC_URL: 'https://praxis.lan', DEMO: '1'}), /Demo/);

  assert.throws(() => loadProfile({DATA_DIR: dataDir, PRAXIS_PROFILE: 'saas', PUBLIC_URL: 'https://app.example'}), /SERVER_KEY_FILE/);
  const saas = loadProfile({...key, PRAXIS_PROFILE: 'saas', PUBLIC_URL: 'https://app.example'});
  assert.equal(saas.singlePractice, false);
  assert.equal(saas.encryptionRequired, true);
  assert.equal(saas.mfaRequired, true);
  assert.equal(saas.createServerKey, false);
  assert.throws(() => loadProfile({DATA_DIR: dataDir, SERVER_KEY_FILE: dataDir + '/server.key'}), /nicht in DATA_DIR/);
  assert.throws(() => loadProfile({...key, AUDIT_RETENTION_DAYS: '7'}), /AUDIT_RETENTION_DAYS/);

  assert.equal(hostName('LOCALHOST:3000'), 'localhost');
  assert.equal(hostName('[::1]:3000'), '[::1]');
});

test('local: Einrichtung über die Oberfläche, Login ohne Praxiskennung, nur localhost', async () => {
  const dir = tempDir();
  const server = await startServer({dataDir: dir, env: {DEMO: ''}});
  try {
    const api = client(server.base);
    const before = (await api.get('/api/session')).data;
    assert.deepEqual([before.profile, before.setup, before.practice, before.demoAvailable], ['local', {code: false}, null, false]);
    assert.equal((await api.post('/api/demo')).status, 404);
    assert.equal((await api.post('/api/setup', {practiceName: 'Praxis Süd', username: 'lisa', password: 'kurz'})).status, 400);
    const setup = await api.post('/api/setup', {practiceName: 'Praxis Süd', username: 'lisa', displayName: 'Lisa Wagner', password, encrypt: true});
    assert.equal(setup.status, 201, JSON.stringify(setup.data));
    assert.match(setup.data.recoveryKey, /^([0-9A-Z]{4}-){12}[0-9A-Z]{4}$/);
    assert.equal((await api.get('/api/encryption')).data.mode, 'aead');
    assert.equal((await api.get('/api/session')).data.account.displayName, 'Lisa Wagner');
    assert.equal((await client(server.base).post('/api/setup', {practiceName: 'Zweite', username: 'x1', password})).status, 409);

    const other = client(server.base);
    const after = (await other.get('/api/session')).data;
    assert.deepEqual([after.setup, after.practice], [null, {name: 'Praxis Süd'}]);
    assert.equal((await other.post('/api/login', {user: 'lisa', password})).status, 200);
    assert.equal((await other.get('/api/data')).status, 200);

    // Fremder Hostname (DNS-Rebinding) wird abgewiesen.
    const rebinding = await new Promise((done, reject) => httpGet(server.base + '/api/session', {headers: {Host: 'evil.example:3000'}}, response => { response.resume(); done(response.statusCode); }).on('error', reject));
    assert.equal(rebinding, 421);

    // Eine zweite Praxis gibt es im Profil local nicht.
    assert.throws(() => createPractice(dir, 'zweite', 'Zweite', 'chef', password), /genau eine Praxis/);
  } finally { await server.stop(); cleanup(dir); }
});

// Selbstsigniertes Zertifikat für den TLS-Test.
function certificate(dir){
  const cert = join(dir + '.cert.pem'), keyFile = join(dir + '.key.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1',
    '-subj', '/CN=localhost', '-keyout', keyFile, '-out', cert], {stdio: 'ignore'});
  return {TLS_CERT_FILE: cert, TLS_KEY_FILE: keyFile};
}
function httpsJson(url, method = 'GET', body){
  return new Promise((resolveRequest, reject) => {
    const request = httpsRequest(url, {method, rejectUnauthorized: false, headers: body ? {'Content-Type': 'application/json'} : {}}, response => {
      let text = '';
      response.on('data', chunk => { text += chunk; });
      response.on('end', () => resolveRequest({status: response.statusCode, data: JSON.parse(text || '{}')}));
    });
    request.on('error', reject);
    request.end(body ? JSON.stringify(body) : undefined);
  });
}

test('lan: eigenes TLS-Zertifikat und Einrichtungscode aus der Konsole', async () => {
  const dir = tempDir();
  const tls = certificate(dir);
  const server = await startServer({dataDir: dir, env: {DEMO: '', PRAXIS_PROFILE: 'lan', PUBLIC_URL: 'https://localhost', PRACTICE_BIND_ADDRESS: '127.0.0.1', ...tls}});
  const base = server.base.replace('http:', 'https:');
  try {
    assert.match(server.output(), /Profil lan, https:/);
    const code = server.output().match(/Einrichtungscode für die erste Anmeldung: (\d{6}-\d{6}-\d{6})/)?.[1];
    assert.ok(code, server.output());
    assert.deepEqual((await httpsJson(base + '/api/session')).data.setup, {code: true});
    const body = {practiceName: 'Gruppenpraxis', username: 'leitung', password};
    assert.equal((await httpsJson(base + '/api/setup', 'POST', {...body, code: '000000-000000-000000'})).status, 403);
    assert.equal((await httpsJson(base + '/api/setup', 'POST', {...body, code})).status, 201);
    assert.equal((await httpsJson(base + '/api/setup', 'POST', {...body, code})).status, 409);
    await assert.rejects(fetch(server.base + '/api/session'), 'kein unverschlüsseltes HTTP');
  } finally { await server.stop(); cleanup(dir); cleanup(tls.TLS_CERT_FILE); cleanup(tls.TLS_KEY_FILE); }
});

const saasEnv = {DEMO: '', PRAXIS_PROFILE: 'saas', PUBLIC_URL: 'https://app.example'};
const run = (dir, args, env = {}) => spawnSync(process.execPath, ['server.js', ...args], {cwd: root, encoding: 'utf8',
  env: {...process.env, DATA_DIR: dir, SERVER_KEY_FILE: serverKeyFile(dir), ...env}});

test('saas: Verschlüsselung und Zwei-Faktor-Anmeldung sind Pflicht', async () => {
  const dir = tempDir();
  // Eine unverschlüsselte Praxis aus dem Profil local verhindert den Start.
  createPractice(dir, 'alt', 'Alte Praxis', 'chef', password);
  const refused = run(dir, [], {...saasEnv, PORT: '39999'});
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Nicht verschlüsselt: alt/);
  const enabled = run(dir, ['enable-encryption', 'alt', 'chef'], {...saasEnv, PRACTICE_PASSWORD: password});
  assert.equal(enabled.status, 0, enabled.stderr);
  assert.match(enabled.stdout, /Wiederherstellungsschlüssel/);

  const created = run(dir, ['create', 'neu', 'Neue Praxis', 'leitung'], {...saasEnv, PRACTICE_PASSWORD: password});
  assert.equal(created.status, 0, created.stderr);
  assert.match(created.stdout, /Verschlüsselung eingeschaltet/);

  let server = await startServer({dataDir: dir, env: saasEnv});
  try {
    const api = client(server.base);
    assert.equal((await api.post('/api/setup', {practiceName: 'X', username: 'x1', password})).status, 409);
    assert.equal((await api.post('/api/login', {user: 'leitung', password})).status, 401, 'ohne Praxiskennung');
    assert.equal((await api.post('/api/login', {slug: 'neu', user: 'leitung', password})).status, 200);
    assert.equal((await api.get('/api/session')).data.account.mfaSetupRequired, true);
    const blocked = await api.get('/api/data');
    assert.equal(blocked.status, 403);
    assert.equal(blocked.data.mfaSetup, true);
    const setup = await api.post('/api/account/mfa/setup');
    assert.equal((await api.post('/api/account/mfa/enable', {code: codeFor(setup.data.secret, counterAt())})).status, 200);
    assert.equal((await api.get('/api/data')).status, 200);

    // Das TOTP-Geheimnis liegt verschlüsselt in der Registry.
    const registry = new DatabaseSync(join(dir, 'accounts.sqlite'), {readOnly: true});
    assert.equal(registry.prepare("SELECT typeof(totp_secret) AS type FROM users WHERE username='leitung'").get().type, 'blob');
    registry.close();

    assert.equal((await api.post('/api/encryption', {mode: 'none', password})).status, 409);
    const security = await api.get('/api/security');
    assert.deepEqual([security.data.mfaRequired, security.data.mfaForced], [true, true]);
    assert.equal((await api.put('/api/security', {mfaRequired: false})).status, 409);

    // Anmeldung mit Code, auch nach dem Neustart (Schlüssel aus SERVER_KEY_FILE).
    const second = client(server.base);
    const first = await second.post('/api/login', {slug: 'neu', user: 'leitung', password});
    assert.equal(first.data.mfaRequired, true);
    // Den aktuellen Zeitschritt hat die Einrichtung verbraucht, daher der nächste.
    const login = await second.post('/api/login', {slug: 'neu', user: 'leitung', password, code: codeFor(setup.data.secret, counterAt() + 1)});
    assert.equal(login.status, 200, JSON.stringify(login.data));

    const csv = await api.get('/api/audit/export.csv');
    assert.equal(csv.status, 200);
    const text = Buffer.from(csv.data).toString('utf8');
    assert.match(text, /^﻿Zeit \(UTC\);Benutzer;Rolle;Methode;Route;Datensatz;Status/);
    assert.match(text, /;POST;\/api\/account\/mfa\/enable;;200/);

    // Download-Link: auch nach einem Neustart bei gesperrter Praxis abrufbar.
    await api.post('/api/invoice-settings', {name: 'Lisa', practiceName: 'Neue Praxis', greeting: '', iban: '', email: 'praxis@example.org', therapistAddress: '', practiceAddress: ''});
    const patient = (await api.post('/api/records/patients', {name: 'Erika Muster', email: 'erika@example.org', emailConsent: true})).data;
    const visit = (await api.post('/api/records/findings', {patient: patient.id, kind: 'session', date: '2026-01-02', time: '09:00', duration: 45, therapy: 'physio', notes: 'Rücken'})).data;
    const draft = (await api.post('/api/records/invoices', {patient: patient.id, title: 'Therapie', date: '2026-01-03', status: 'Entwurf', sessionIds: [visit.id]})).data;
    assert.equal((await api.post('/api/invoices/' + draft.id + '/issue')).status, 200);
    const linked = await api.post('/api/invoices/' + draft.id + '/email', {id: randomUUID(), recipient: 'erika@example.org', subject: 'Rechnung', body: 'Guten Tag', mode: 'test', delivery: 'link', protect: true});
    assert.equal(linked.status, 200, JSON.stringify(linked.data));
    const downloadCode = {'X-Download-Code': new URL(linked.data.downloadUrl).hash.slice(1)};
    await server.stop();
    server = await startServer({dataDir: dir, env: saasEnv});
    assert.equal((await client(server.base, api.cookie()).get('/api/data')).status, 423);
    const download = await client(server.base).post('/api/public-download', {}, downloadCode);
    assert.equal(download.status, 200);
    assert.equal(Buffer.from(download.data).subarray(0, 5).toString(), '%PDF-');
  } finally { await server.stop(); cleanup(dir); }
});

test('Zwei-Faktor-Pflicht je Praxis und Übernahme alter TOTP-Geheimnisse', async () => {
  const dir = tempDir();
  createPractice(dir, 'praxis', 'Praxis', 'leitung', password);
  // Stand vor Phase 6: Geheimnis im Klartext.
  const raw = new DatabaseSync(join(dir, 'accounts.sqlite'));
  raw.prepare("UPDATE users SET totp_secret='JBSWY3DPEHPK3PXP' WHERE username='leitung'").run();
  raw.close();
  let server = await startServer({dataDir: dir, env: {DEMO: ''}});
  try {
    const check = new DatabaseSync(join(dir, 'accounts.sqlite'), {readOnly: true});
    assert.equal(check.prepare("SELECT typeof(totp_secret) AS type FROM users").get().type, 'blob');
    check.close();
    const api = client(server.base);
    assert.equal((await api.post('/api/login', {user: 'leitung', password, code: codeFor('JBSWY3DPEHPK3PXP', counterAt())})).status, 200);
    const office = await api.post('/api/users', {username: 'eva', displayName: 'Eva', role: 'office', password: 'vorlaeufig-12345'});
    assert.equal(office.status, 201);
    const security = await api.put('/api/security', {mfaRequired: true});
    assert.deepEqual([security.data.mfaRequired, security.data.withoutMfa], [true, ['Eva']]);

    const eva = client(server.base);
    assert.equal((await eva.post('/api/login', {user: 'eva', password: 'vorlaeufig-12345'})).status, 200);
    assert.equal((await eva.post('/api/account/password', {current: 'vorlaeufig-12345', next: 'evas-eigenes-passwort'})).status, 200);
    const evaData = await eva.get('/api/data');
    assert.equal(evaData.data.mfaSetup, true, JSON.stringify(evaData));

    // Mit einem anderen Serverschlüssel ist das Geheimnis nicht lesbar.
    await server.stop();
    cleanup(serverKeyFile(dir));
    server = await startServer({dataDir: dir, env: {DEMO: ''}});
    const login = await client(server.base).post('/api/login', {user: 'leitung', password, code: codeFor('JBSWY3DPEHPK3PXP', counterAt())});
    assert.equal(login.status, 500);
    assert.match(login.data.error, /reset-mfa/);
  } finally { await server.stop(); cleanup(dir); }
});
