import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdirSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {startServer, createPractice, client, tempDir, cleanup} from './helpers.js';
import {seal, open, isSealed, context, inboxKeyPair, inboxPrivateKey, sealForInbox} from '../crypto/envelope.js';
import {newKey, newRecoveryKey, parseRecoveryKey, wrap, unwrap, UnwrapError} from '../crypto/keys.js';

const password = 'sehr-geheimes-passwort';

test('Feldformat: Kontext, Typen, Manipulation und Inbox', () => {
  const key = newKey();
  const aad = context('praxis', 'patients', 'name', ['p1']);
  const text = seal(key, 7, 'Anna Muster', aad);
  assert.ok(isSealed(text));
  assert.equal(text.readUInt32BE(7), 7);
  const keys = id => { assert.equal(id, 7); return key; };
  assert.equal(open(text, aad, keys), 'Anna Muster');
  assert.throws(() => open(text, context('praxis', 'patients', 'name', ['p2']), keys), /gehört nicht an diese Stelle/);
  assert.throws(() => open(text, context('andere', 'patients', 'name', ['p1']), keys));
  const tampered = Buffer.from(text); tampered[tampered.length - 20] ^= 1;
  assert.throws(() => open(tampered, aad, keys));
  const bytes = new Uint8Array([137, 80, 78, 71, 0, 1]);
  assert.deepEqual(Buffer.from(open(seal(key, 7, bytes, aad), aad, keys)), Buffer.from(bytes));
  assert.equal(open('Klartext', aad, keys), 'Klartext');
  assert.equal(isSealed(Buffer.from('%PDF-1.7 ...............................................')), false);

  const pair = inboxKeyPair();
  const inbound = sealForInbox(pair.publicKey, 3, '{"a":1}', aad);
  assert.equal(open(inbound, aad, (id, purpose) => { assert.equal(purpose, 'inbox'); return inboxPrivateKey(pair.privateKey); }), '{"a":1}');

  const recovery = newRecoveryKey();
  assert.match(recovery, /^([0-9A-Z]{4}-){12}[0-9A-Z]{4}$/);
  assert.deepEqual(parseRecoveryKey(recovery.toLowerCase().replaceAll('-', ' ')), parseRecoveryKey(recovery));
  assert.equal(parseRecoveryKey('zu kurz'), null);
  const wrapped = wrap(key, newKey(), 'kontext');
  assert.throws(() => unwrap(newKey(), wrapped, 'kontext'), UnwrapError);
  assert.throws(() => unwrap(key, wrapped, 'anderer kontext'), UnwrapError);
});

const tenantFile = dataDir => join(dataDir, readdirSync(dataDir).find(name => name.endsWith('.sqlite') && name !== 'accounts.sqlite'));
function rawPatients(dataDir){
  const db = new DatabaseSync(tenantFile(dataDir), {readOnly: true});
  try { return db.prepare('SELECT name, typeof(name) AS type FROM patients').all(); } finally { db.close(); }
}

async function waitForSwitch(api){
  for (let i = 0; i < 100; i++) {
    const state = (await api.get('/api/encryption')).data;
    if (!state.switching) return state;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw Error('Umschreiben wird nicht fertig.');
}

test('Verschlüsselung einschalten, sperren, entsperren, wiederherstellen und ausschalten', async () => {
  const dataDir = tempDir();
  createPractice(dataDir, 'praxis-test', 'Praxis Test', 'leitung', password);
  let server = await startServer({dataDir});
  try {
    let api = client(server.base);
    assert.equal((await api.post('/api/login', {slug: 'praxis-test', user: 'leitung', password})).status, 200);
    const patient = (await api.post('/api/records/patients', {name: 'Anna Muster', phone: '+436641234567', sms: true})).data;
    await api.post('/api/records/findings', {patient: patient.id, kind: 'session', date: '2026-01-02', time: '09:00', duration: 45, therapy: 'physio', notes: 'Knie schmerzt'});
    const {token} = (await api.post('/api/patients/' + patient.id + '/questionnaire-invitations')).data;

    assert.equal((await api.post('/api/encryption', {mode: 'aead', password: 'falsch-falsch-falsch'})).status, 403);
    const enabled = await api.post('/api/encryption', {mode: 'aead', password});
    assert.equal(enabled.status, 200, JSON.stringify(enabled.data));
    const recoveryKey = enabled.data.recoveryKey;
    assert.ok(parseRecoveryKey(recoveryKey));
    assert.equal((await waitForSwitch(api)).mode, 'aead');
    assert.deepEqual(rawPatients(dataDir).map(row => row.type), ['blob']);
    assert.equal((await api.get('/api/data')).data.patients[0].name, 'Anna Muster');

    // Ein neuer Benutzer bekommt sofort eine Schlüsselkopie.
    const office = await api.post('/api/users', {username: 'eva', displayName: 'Eva', role: 'office', password: 'vorlaeufig-12345'});
    assert.equal(office.status, 201);
    assert.ok((await api.get('/api/encryption')).data.users.find(user => user.id === office.data.id).hasKey);

    // Rechnung per Download-Link: funktioniert auch bei gesperrter Praxis.
    await api.post('/api/invoice-settings', {name: 'Lisa Wagner', practiceName: 'Praxis am Park', greeting: '', iban: '', email: 'praxis@example.org', therapistAddress: '', practiceAddress: ''});
    const billed = (await api.post('/api/records/patients', {name: 'Erika Muster', email: 'erika@example.org', emailConsent: true})).data;
    const visit = (await api.post('/api/records/findings', {patient: billed.id, kind: 'session', date: '2026-01-02', time: '09:00', duration: 45, therapy: 'physio', notes: 'Rücken'})).data;
    const draft = (await api.post('/api/records/invoices', {patient: billed.id, title: 'Therapie', date: '2026-01-03', status: 'Entwurf', sessionIds: [visit.id]})).data;
    assert.equal((await api.post('/api/invoices/' + draft.id + '/issue')).status, 200);
    const linked = await api.post('/api/invoices/' + draft.id + '/email', {id: randomUUID(), recipient: 'erika@example.org', subject: 'Rechnung', body: 'Guten Tag', mode: 'test', delivery: 'link', protect: true});
    assert.equal(linked.status, 200, JSON.stringify(linked.data));
    const downloadCode = {'X-Download-Code': new URL(linked.data.downloadUrl).hash.slice(1)};
    const rawSecret = new DatabaseSync(tenantFile(dataDir), {readOnly: true});
    assert.equal(rawSecret.prepare('SELECT typeof(pdf_password) AS type FROM patient_secrets').get().type, 'blob');
    rawSecret.close();

    // Neustart: Sitzung gilt weiter, die Praxis ist aber gesperrt.
    const cookie = api.cookie();
    await server.stop();
    server = await startServer({dataDir});
    api = client(server.base, cookie);
    assert.equal((await api.get('/api/session')).data.account.locked, true);
    const locked = await api.get('/api/data');
    assert.equal(locked.status, 423);
    assert.equal(locked.data.locked, true);

    // Öffentlicher Fragebogen bei gesperrter Praxis landet im Eingang.
    const anonymous = client(server.base);
    const headers = {'X-Questionnaire-Code': token};
    const form = await anonymous.get('/api/public-questionnaire', headers);
    assert.equal(form.status, 200);
    const profile = {'profile-name': 'Anna Neu', 'profile-phone': '+436641234567', 'profile-email': 'anna@example.org', 'profile-street': 'Gasse 1',
      'profile-postcode': '1010', 'profile-city': 'Wien', 'profile-country': 'Österreich', 'profile-birth': '1980-01-01'};
    const submitted = await anonymous.post('/api/public-questionnaire', {version: form.data.version, answers: profile, signature: [[{x: 0.1, y: 0.1}, {x: 0.5, y: 0.4}]]}, headers);
    assert.equal(submitted.status, 201, JSON.stringify(submitted.data));
    assert.equal((await api.get('/api/encryption')).data.inbox, 1);
    const download = await anonymous.post('/api/public-download', {}, downloadCode);
    assert.equal(download.status, 200);
    assert.equal(Buffer.from(download.data).subarray(0, 5).toString(), '%PDF-');

    assert.equal((await api.post('/api/unlock', {password: 'falsch-falsch-falsch'})).status, 403);
    assert.equal((await api.post('/api/unlock', {password})).status, 200);
    const data = (await api.get('/api/data')).data;
    assert.equal(data.patients.find(entry => entry.id === patient.id).name, 'Anna Neu');
    assert.equal((await api.get('/api/encryption')).data.inbox, 0);
    assert.equal((await api.get('/api/patients/' + patient.id + '/questionnaires')).data[0].source, 'patient');

    // Abmelden der letzten Sitzung sperrt die Praxis.
    assert.equal((await api.post('/api/logout')).status, 200);
    assert.equal((await api.post('/api/login', {slug: 'praxis-test', user: 'eva', password: 'vorlaeufig-12345'})).data.locked, false);
    await api.post('/api/logout');

    // Wiederherstellung: Passwort per Kommandozeile zurückgesetzt, Kopie passt nicht mehr.
    await server.stop();
    createPracticeReset(dataDir, 'leitung', 'neues-passwort-12345');
    server = await startServer({dataDir});
    api = client(server.base);
    const login = await api.post('/api/login', {slug: 'praxis-test', user: 'leitung', password: 'neues-passwort-12345'});
    assert.equal(login.data.locked, true);
    await api.post('/api/account/password', {current: 'neues-passwort-12345', next: 'eigenes-passwort-12345'});
    const noKey = await api.post('/api/unlock', {password: 'eigenes-passwort-12345'});
    assert.equal(noKey.status, 409);
    assert.equal(noKey.data.recoveryNeeded, true);
    assert.equal((await api.post('/api/unlock', {password: 'eigenes-passwort-12345', recoveryKey: 'AAAA-' + recoveryKey.slice(5)})).status, 400);
    assert.equal((await api.post('/api/unlock', {password: 'eigenes-passwort-12345', recoveryKey})).status, 200);
    assert.equal((await api.get('/api/data')).data.patients.find(entry => entry.id === patient.id).name, 'Anna Neu');

    // Ausschalten schreibt alles wieder in Klartext.
    const disabled = await api.post('/api/encryption', {mode: 'none', password: 'eigenes-passwort-12345'});
    assert.equal(disabled.status, 200, JSON.stringify(disabled.data));
    assert.equal((await waitForSwitch(api)).mode, 'none');
    assert.deepEqual(rawPatients(dataDir).map(row => row.type), ['text', 'text']);
    assert.equal((await api.get('/api/data')).data.findings.find(item => item.kind === 'session' && item.patient === patient.id).notes, 'Knie schmerzt');
  } finally {
    await server.stop();
    cleanup(dataDir);
  }
});

function createPracticeReset(dataDir, user, newPassword){
  execFileSync(process.execPath, ['server.js', 'reset-password', 'praxis-test', user], {
    cwd: resolve(import.meta.dirname, '..'), env: {...process.env, DATA_DIR: dataDir, PRACTICE_PASSWORD: newPassword}, stdio: 'pipe'
  });
}

test('Bankimport erkennt Duplikate über den Moduswechsel hinweg, SMS-Aufträge bleiben lesbar', async () => {
  const dataDir = tempDir();
  createPractice(dataDir, 'praxis-test', 'Praxis Test', 'leitung', password);
  const server = await startServer({dataDir});
  try {
    const api = client(server.base);
    await api.post('/api/login', {slug: 'praxis-test', user: 'leitung', password});
    const account = (await api.post('/api/banking/accounts', {label: 'Giro', bank: 'other', iban: 'DE89 3704 0044 0532 0130 00'})).data;
    const csv = 'Buchungsdatum;Betrag;Zahlungspartner;Verwendungszweck\n2026-01-05;80,00;Anna Muster;Therapie\n2026-01-05;80,00;Anna Muster;Therapie\n';
    const upload = () => fetch(server.base + '/api/banking/accounts/' + account.id + '/import', {
      method: 'POST', body: csv, headers: {'Content-Type': 'text/csv', Cookie: api.cookie()}
    }).then(response => response.json());
    assert.equal((await upload()).imported, 2);
    await api.post('/api/encryption', {mode: 'aead', password});
    await waitForSwitch(api);
    const again = await upload();
    assert.equal(again.imported, 0, JSON.stringify(again));
    assert.equal(again.duplicates, 2);
    const receipts = await api.get('/api/banking/receipts');
    assert.equal(receipts.status, 200);

    const patient = (await api.post('/api/records/patients', {name: 'Anna', phone: '+436641234567', sms: true})).data;
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const appointment = (await api.post('/api/records/appointments', {patient: patient.id, date: tomorrow, time: '10:00', title: 'Termin', duration: 30, sms: true})).data;
    const file = readdirSync(dataDir).find(name => name.endsWith('.sqlite') && name !== 'accounts.sqlite');
    const db = new DatabaseSync(join(dataDir, file), {readOnly: true});
    try {
      assert.deepEqual({...db.prepare('SELECT appointment, phone FROM sms_jobs').get()}, {appointment: appointment.id, phone: '+436641234567'});
      assert.equal(db.prepare('SELECT typeof(phone) AS type FROM patients').get().type, 'blob');
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM bank_bookings WHERE typeof(body)=\'blob\'').get().count, 2);
    } finally { db.close(); }
    await api.post('/api/records/patients', {...patient, sms: false, revision: undefined});
    const db2 = new DatabaseSync(join(dataDir, file), {readOnly: true});
    try { assert.equal(db2.prepare('SELECT COUNT(*) AS count FROM sms_jobs').get().count, 0); } finally { db2.close(); }
  } finally {
    await server.stop();
    cleanup(dataDir);
  }
});
