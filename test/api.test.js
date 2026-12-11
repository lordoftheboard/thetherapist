import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {startServer, client, createPractice, tempDir, cleanup} from './helpers.js';

const png = 'data:image/png;base64,' + Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da6300010000050001a5f645400000000049454e44ae426082', 'hex').toString('base64');
let server, dir;

before(async () => {
  dir = tempDir();
  createPractice(dir, 'praxis-test', 'Praxis Test', 'leitung', 'sehr-geheimes-passwort');
  server = await startServer({dataDir: dir});
});
after(async () => {
  await server?.stop();
  cleanup(dir);
});

test('Anmeldung, Sitzung und Abmeldung einer provisionierten Praxis', async () => {
  const api = client(server.base);
  assert.equal((await api.get('/api/data')).status, 401);
  assert.equal((await api.post('/api/login', {slug: 'praxis-test', user: 'leitung', password: 'falsch-falsch-falsch'})).status, 401);
  assert.equal((await api.post('/api/login', {slug: 'praxis-test', user: 'leitung', password: 'sehr-geheimes-passwort'})).status, 200);
  const session = await api.get('/api/session');
  const {id, created, ...account} = session.data.account;
  assert.deepEqual(account, {name: 'Praxis Test', user: 'leitung', demo: false, username: 'leitung', displayName: 'leitung', role: 'owner',
    active: true, mfa: false, mustChangePassword: false, locked: false, mfaSetupRequired: false, roleLabel: 'Praxisleitung', permissions: ['patients', 'clinical', 'billing', 'settings', 'users']});
  const data = await api.get('/api/data');
  assert.equal(data.status, 200);
  assert.deepEqual(data.data.patients, []);
  assert.equal((await api.post('/api/logout')).status, 200);
  assert.equal((await api.get('/api/data')).status, 401);
});

test('Demo-Praxis enthält Beispieldaten und Starttarife', async () => {
  const api = client(server.base);
  assert.equal((await api.post('/api/demo')).status, 200);
  const data = (await api.get('/api/data')).data;
  assert.equal(data.patients.length, 8);
  assert.equal(data.appointments.length, 12);
  assert.equal(data.invoices.length, 3);
  assert.equal(data.findings.length, 1);
  const rates = (await api.get('/api/billing/rates')).data;
  assert.ok(JSON.stringify(rates).includes('preset-physio-30'));
});

test('Mandanten sind getrennt', async () => {
  const first = client(server.base), second = client(server.base);
  await first.post('/api/demo');
  await second.post('/api/demo');
  const created = await first.post('/api/records/patients', {name: 'Nur in Praxis eins'});
  assert.equal(created.status, 200);
  const names = (await second.get('/api/data')).data.patients.map(patient => patient.name);
  assert.ok(!names.includes('Nur in Praxis eins'));
  assert.equal((await second.get('/api/photo/' + created.data.id)).status, 404);
});

test('Patient, Termin, Fotos und Löschkaskade', async () => {
  const api = client(server.base);
  await api.post('/api/demo');
  const patient = (await api.post('/api/records/patients', {name: 'Erika Muster', iban: 'AT61 1904 3002 3457 3201'})).data;
  assert.equal(patient.iban, 'AT611904300234573201');
  assert.equal((await api.post('/api/records/patients', {name: 'X', iban: 'AT00'})).status, 400);
  const appointment = await api.post('/api/records/appointments', {patient: patient.id, date: '2030-01-02', time: '10:00', title: 'Termin', duration: 50});
  assert.equal(appointment.status, 200);
  assert.equal((await api.post('/api/photo/' + patient.id, {image: png})).status, 200);
  const photo = await api.get('/api/photo/' + patient.id);
  assert.equal(photo.status, 200);
  assert.equal(photo.headers.get('content-type'), 'image/png');
  const sessionPhoto = await api.post('/api/session-photos/appointments/' + appointment.data.id, {image: png});
  assert.equal(sessionPhoto.status, 201);
  let data = (await api.get('/api/data')).data;
  assert.ok(data.patients.find(p => p.id === patient.id).photo);
  assert.ok(data.sessionPhotos.some(p => p.id === sessionPhoto.data.id));
  assert.equal((await api.delete('/api/records/patients/' + patient.id)).status, 200);
  data = (await api.get('/api/data')).data;
  assert.ok(!data.patients.some(p => p.id === patient.id));
  assert.ok(!data.appointments.some(a => a.id === appointment.data.id));
  assert.ok(!data.sessionPhotos.some(p => p.id === sessionPhoto.data.id));
  assert.equal((await api.get('/api/photo/' + patient.id)).status, 404);
});

test('Patient mit Verlauf kann nicht gelöscht werden', async () => {
  const api = client(server.base);
  await api.post('/api/demo');
  assert.equal((await api.delete('/api/records/patients/p0')).status, 409);
});

test('Sitzung dokumentieren und als Rechnungsentwurf abrechnen', async () => {
  const api = client(server.base);
  await api.post('/api/demo');
  const patient = (await api.post('/api/records/patients', {name: 'Rechnung Test'})).data;
  const session = await api.post('/api/records/findings', {patient: patient.id, kind: 'session', date: '2024-05-02', time: '09:00', duration: 30, therapy: 'physio', notes: 'Behandlung'});
  assert.equal(session.status, 200, JSON.stringify(session.data));
  const invoice = await api.post('/api/records/invoices', {patient: patient.id, title: 'Therapie', date: '2024-05-03', status: 'Entwurf', sessionIds: [session.data.id]});
  assert.equal(invoice.status, 200, JSON.stringify(invoice.data));
  assert.equal(invoice.data.amount, 50);
  assert.equal((await api.delete('/api/records/findings/' + session.data.id)).status, 409);
  assert.equal((await api.delete('/api/records/invoices/' + invoice.data.id)).status, 200);
  assert.equal((await api.delete('/api/records/findings/' + session.data.id)).status, 200);
});

test('Fragebogen-Link ist nur mit gültigem Code abrufbar', async () => {
  const api = client(server.base);
  await api.post('/api/demo');
  const invitation = await api.post('/api/patients/p1/questionnaire-invitations');
  assert.equal(invitation.status, 201);
  const anonymous = client(server.base);
  const form = await anonymous.get('/api/public-questionnaire', {'X-Questionnaire-Code': invitation.data.token});
  assert.equal(form.status, 200);
  assert.ok(Array.isArray(form.data.questions));
  assert.equal((await anonymous.get('/api/public-questionnaire', {'X-Questionnaire-Code': 'x'.repeat(43)})).status, 410);
});

test('Einstellungen: SMS und Google-Verbindung', async () => {
  const api = client(server.base);
  await api.post('/api/demo');
  assert.equal((await api.post('/api/sms', {active: true})).status, 400);
  assert.equal((await api.delete('/api/google')).status, 200);
  assert.equal((await api.get('/api/questionnaire-template')).status, 200);
  assert.equal((await api.get('/api/billing/schedule')).status, 200);
  assert.equal((await api.get('/api/banking/outstanding')).status, 200);
  assert.equal((await api.get('/api/mail/sent')).status, 200);
  assert.equal((await api.get('/api/invoice-settings')).status, 200);
});
