import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {startServer, client, createPractice, tempDir, cleanup} from './helpers.js';

const password = 'sehr-geheimes-passwort';
const year = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Europe/Berlin'}).format(new Date()).slice(0, 4);
let dir, server;

before(async () => {
  dir = tempDir();
  createPractice(dir, 'praxis-test', 'Praxis Test', 'leitung', password);
  server = await startServer({dataDir: dir});
});
after(async () => {
  await server?.stop();
  cleanup(dir);
});

async function login(){
  const api = client(server.base);
  assert.equal((await api.post('/api/login', {slug: 'praxis-test', user: 'leitung', password})).status, 200);
  return api;
}

let counter = 0;
async function issueInvoice(api){
  const patient = (await api.post('/api/records/patients', {name: 'Nummer Patient ' + (++counter)})).data;
  const session = (await api.post('/api/records/findings', {patient: patient.id, kind: 'session', date: '2026-01-05', time: '09:00', duration: 45, therapy: 'physio', notes: 'Behandlung'})).data;
  const draft = await api.post('/api/records/invoices', {patient: patient.id, title: 'Therapie', date: '2026-01-06', status: 'Entwurf', sessionIds: [session.id]});
  assert.equal(draft.status, 200, JSON.stringify(draft.data));
  const issued = await api.post('/api/invoices/' + draft.data.id + '/issue');
  assert.equal(issued.status, 200, JSON.stringify(issued.data));
  return issued.data.number;
}

test('Startnummer: Rechnungen beginnen mit der eingestellten oder der nächsten freien Nummer', async () => {
  const api = await login();
  assert.deepEqual((await api.get('/api/invoice-numbering')).data, {year, next: 1, nextNumber: 'RE-' + year + '-0001', lastIssued: null, adjusted: false});

  assert.equal((await api.put('/api/invoice-numbering', {next: 0})).status, 400);
  assert.equal((await api.put('/api/invoice-numbering', {next: 'abc'})).status, 400);
  assert.equal((await api.put('/api/invoice-numbering', {next: 1.5})).status, 400);

  const set = await api.put('/api/invoice-numbering', {next: 120});
  assert.equal(set.status, 200, JSON.stringify(set.data));
  assert.equal(set.data.nextNumber, 'RE-' + year + '-0120');
  assert.equal(await issueInvoice(api), 'RE-' + year + '-0120');
  assert.equal(await issueInvoice(api), 'RE-' + year + '-0121');

  // Schon vergebene Nummer: es geht mit der nächsten freien weiter.
  const lower = await api.put('/api/invoice-numbering', {next: 50});
  assert.equal(lower.data.adjusted, true);
  assert.equal(lower.data.next, 122);
  assert.equal(lower.data.lastIssued, 'RE-' + year + '-0121');

  // Ein Tippfehler lässt sich korrigieren, solange die Nummern noch frei sind.
  assert.equal((await api.put('/api/invoice-numbering', {next: 5000})).data.next, 5000);
  const corrected = await api.put('/api/invoice-numbering', {next: 130});
  assert.equal(corrected.data.next, 130);
  assert.equal(corrected.data.adjusted, false);
  assert.equal(await issueInvoice(api), 'RE-' + year + '-0130');
  assert.equal((await api.get('/api/invoice-numbering')).data.next, 131);
});
