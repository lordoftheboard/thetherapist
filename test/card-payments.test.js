import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdirSync} from 'node:fs';
import {join} from 'node:path';
import {startServer, client, createPractice, tempDir, cleanup} from './helpers.js';
import {startPaymentMock} from './payment-mock.js';

const password = 'sehr-geheimes-passwort';
let dir, server, mock;

before(async () => {
  mock = await startPaymentMock();
  dir = tempDir();
  createPractice(dir, 'praxis-test', 'Praxis Test', 'leitung', password);
  server = await startServer({dataDir: dir, env: mock.env});
});
after(async () => {
  await server?.stop();
  await mock?.stop();
  cleanup(dir);
});

async function login(){
  const api = client(server.base);
  assert.equal((await api.post('/api/login', {slug: 'praxis-test', user: 'leitung', password})).status, 200);
  return api;
}

let invoiceCounter = 0;
// Ausgestellte Rechnung über eine dokumentierte Sitzung (Tarif aus den Vorgaben).
async function openInvoice(api){
  const patient = (await api.post('/api/records/patients', {name: 'Karten Patient ' + (++invoiceCounter)})).data;
  const session = (await api.post('/api/records/findings', {patient: patient.id, kind: 'session', date: '2026-01-05', time: '09:00', duration: 45, therapy: 'physio', notes: 'Behandlung'})).data;
  const draft = await api.post('/api/records/invoices', {patient: patient.id, title: 'Therapie', date: '2026-01-06', status: 'Entwurf', sessionIds: [session.id]});
  assert.equal(draft.status, 200, JSON.stringify(draft.data));
  const issued = await api.post('/api/invoices/' + draft.data.id + '/issue');
  assert.equal(issued.status, 200, JSON.stringify(issued.data));
  return {patient, invoice: issued.data};
}

const paymentSummary = async (api, patient, invoice) =>
  (await api.get('/api/banking/patients/' + patient.id + '?summary=1')).data.invoices.find(item => item.id === invoice.id);

test('Stripe: Einrichtung, Kassieren, doppelter Start, Erfolg und Anrechnung', async () => {
  const api = await login();
  const settings = await api.get('/api/card-payments/settings');
  assert.deepEqual(settings.data.providers.map(item => item.id), ['stripe', 'viva', 'sumup']);
  assert.equal(settings.data.provider, '');

  assert.equal((await api.post('/api/card-payments/readers', {provider: 'stripe', config: {secretKey: 'sk_falsch'}})).status, 502);
  const readers = await api.post('/api/card-payments/readers', {provider: 'stripe', config: {secretKey: 'sk_test_mock'}});
  assert.equal(readers.status, 200, JSON.stringify(readers.data));
  assert.deepEqual(readers.data, [{id: 'tmr_empfang', label: 'Empfang · WSC1', online: true}]);

  assert.equal((await api.put('/api/card-payments/settings', {provider: 'stripe', config: {reader: 'tmr_empfang'}})).status, 400);
  const saved = await api.put('/api/card-payments/settings', {provider: 'stripe', config: {secretKey: 'sk_test_mock', reader: 'tmr_empfang'}});
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.hasSecret, true);
  assert.ok(!JSON.stringify(saved.data).includes('sk_test_mock'), 'Der Schlüssel darf nicht zurückkommen.');
  // Ohne neuen Schlüssel bleibt der gespeicherte erhalten.
  assert.equal((await api.put('/api/card-payments/settings', {provider: 'stripe', config: {reader: 'tmr_empfang'}})).status, 200);
  assert.deepEqual((await api.get('/api/data')).data.settings.cardPayment, {provider: 'stripe', label: 'Stripe'});

  const {patient, invoice} = await openInvoice(api);
  const started = await api.post('/api/invoices/' + invoice.id + '/card-payment');
  assert.equal(started.status, 201, JSON.stringify(started.data));
  assert.equal(started.data.status, 'pending');
  const cents = Math.round(invoice.amount * 100);
  assert.ok(cents > 0);
  assert.equal(started.data.cents, cents);
  const intent = mock.requests.find(request => request.path === '/v1/payment_intents');
  assert.equal(intent.body.amount, String(cents));
  assert.equal(intent.body.currency, 'eur');
  assert.equal(intent.body['payment_method_types[]'], 'card_present');
  assert.equal(intent.body.description, 'Rechnung ' + invoice.number);
  assert.ok(intent.idempotency, 'Stripe-Anfragen tragen einen Idempotency-Key.');
  assert.ok(mock.requests.some(request => request.path === '/v1/terminal/readers/tmr_empfang/process_payment_intent'));

  const twice = await api.post('/api/invoices/' + invoice.id + '/card-payment');
  assert.equal(twice.status, 409);
  assert.equal(twice.data.payment.id, started.data.id);

  assert.equal((await api.get('/api/card-payments/' + started.data.id)).data.status, 'pending');
  mock.outcome('stripe', 'succeeded');
  const done = await api.get('/api/card-payments/' + started.data.id);
  assert.equal(done.data.status, 'succeeded');
  mock.outcome('stripe', 'pending');

  const summary = await paymentSummary(api, patient, invoice);
  assert.equal(summary.openCents, 0);
  assert.equal(summary.allocatedCents, cents);
  const again = await api.post('/api/invoices/' + invoice.id + '/card-payment');
  assert.equal(again.status, 409);
  assert.match(again.data.error, /nichts mehr offen/);
  const history = (await api.get('/api/invoices/' + invoice.id + '/card-payments')).data;
  assert.deepEqual(history.map(item => item.status), ['succeeded']);

  // Der Schlüssel liegt nur bei den Geheimnissen, nicht in den Einstellungen.
  const file = readdirSync(dir).find(name => name.endsWith('.sqlite') && name !== 'accounts.sqlite');
  const db = new DatabaseSync(join(dir, file), {readOnly: true});
  try {
    assert.ok(!db.prepare("SELECT value FROM settings WHERE key='card-payments'").get().value.includes('sk_test_mock'));
    assert.ok(db.prepare("SELECT 1 FROM secrets WHERE name='card-payments'").get());
  } finally { db.close(); }
});

test('Stripe: abgelehnte Karte und Abbruch am Terminal', async () => {
  const api = await login();
  await api.put('/api/card-payments/settings', {provider: 'stripe', config: {secretKey: 'sk_test_mock', reader: 'tmr_empfang'}});
  const {patient, invoice} = await openInvoice(api);
  const first = (await api.post('/api/invoices/' + invoice.id + '/card-payment')).data;
  mock.outcome('stripe', 'failed');
  const failed = (await api.get('/api/card-payments/' + first.id)).data;
  mock.outcome('stripe', 'pending');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.message, 'Karte abgelehnt');
  const cents = Math.round(invoice.amount * 100);
  assert.equal((await paymentSummary(api, patient, invoice)).openCents, cents);

  const second = (await api.post('/api/invoices/' + invoice.id + '/card-payment')).data;
  assert.equal(second.status, 'pending');
  const cancelled = await api.delete('/api/card-payments/' + second.id);
  assert.equal(cancelled.data.status, 'cancelled');
  assert.ok(mock.requests.some(request => request.path === '/v1/terminal/readers/tmr_empfang/cancel_action'));
  assert.equal((await paymentSummary(api, patient, invoice)).openCents, cents);
});

test('SumUp: Betrag in Cent, Fehlschlag und erfolgreiche Zahlung', async () => {
  const api = await login();
  const readers = await api.post('/api/card-payments/readers', {provider: 'sumup', config: {apiKey: 'sup_sk_mock', merchantCode: 'MC12345'}});
  assert.equal(readers.status, 200, JSON.stringify(readers.data));
  assert.equal(readers.data[0].id, 'rdr_solo');
  // Anbieterwechsel: der Schlüssel des bisherigen Anbieters gilt nicht.
  assert.equal((await api.put('/api/card-payments/settings', {provider: 'sumup', config: {merchantCode: 'MC12345', reader: 'rdr_solo'}})).status, 400);
  assert.equal((await api.put('/api/card-payments/settings', {provider: 'sumup', config: {apiKey: 'sup_sk_mock', merchantCode: 'MC 12', reader: 'rdr_solo'}})).status, 400);
  assert.equal((await api.put('/api/card-payments/settings', {provider: 'sumup', config: {apiKey: 'sup_sk_mock', merchantCode: 'MC12345', reader: 'rdr_solo'}})).status, 200);

  const {patient, invoice} = await openInvoice(api);
  const first = (await api.post('/api/invoices/' + invoice.id + '/card-payment')).data;
  const checkout = mock.requests.findLast(request => request.path === '/v0.1/merchants/MC12345/readers/rdr_solo/checkout');
  assert.deepEqual(checkout.body.total_amount, {currency: 'EUR', value: Math.round(invoice.amount * 100)});
  mock.outcome('sumup', 'failed');
  const failed = (await api.get('/api/card-payments/' + first.id)).data;
  assert.equal(failed.status, 'failed');
  assert.equal(failed.message, 'card_declined');

  mock.outcome('sumup', 'successful');
  const second = (await api.post('/api/invoices/' + invoice.id + '/card-payment')).data;
  assert.equal((await api.get('/api/card-payments/' + second.id)).data.status, 'succeeded');
  mock.outcome('sumup', 'pending');
  assert.equal((await paymentSummary(api, patient, invoice)).openCents, 0);
});

test('Viva: Anmeldung, Verkauf, Abbruch und erfolgreiche Zahlung', async () => {
  const api = await login();
  const config = {environment: 'demo', clientId: 'viva-client', clientSecret: 'viva-secret', cashRegisterId: 'PRAXIS1'};
  const readers = await api.post('/api/card-payments/readers', {provider: 'viva', config});
  assert.equal(readers.status, 200, JSON.stringify(readers.data));
  assert.equal(readers.data[0].id, '16009999');
  assert.equal((await api.put('/api/card-payments/settings', {provider: 'viva', config: {...config, reader: '16009999'}})).status, 200);

  const {patient, invoice} = await openInvoice(api);
  const first = (await api.post('/api/invoices/' + invoice.id + '/card-payment')).data;
  const sale = mock.requests.findLast(request => request.path === '/ecr/v1/transactions:sale');
  assert.equal(sale.body.amount, Math.round(invoice.amount * 100));
  assert.equal(sale.body.currencyCode, '978');
  assert.equal(sale.body.terminalId, '16009999');
  assert.equal(sale.body.cashRegisterId, 'PRAXIS1');
  assert.equal((await api.get('/api/card-payments/' + first.id)).data.status, 'pending');
  const cancelled = (await api.delete('/api/card-payments/' + first.id)).data;
  assert.equal(cancelled.status, 'cancelled');
  const abort = mock.requests.findLast(request => request.method === 'DELETE');
  assert.equal(abort.query.cashRegisterId, 'PRAXIS1');

  const second = (await api.post('/api/invoices/' + invoice.id + '/card-payment')).data;
  mock.outcome('viva', 'succeeded');
  assert.equal((await api.get('/api/card-payments/' + second.id)).data.status, 'succeeded');
  mock.outcome('viva', 'pending');
  assert.equal((await paymentSummary(api, patient, invoice)).openCents, 0);
});

test('Kartenzahlung nur für offene, ausgestellte Rechnungen; ausschalten', async () => {
  const api = await login();
  await api.put('/api/card-payments/settings', {provider: 'stripe', config: {secretKey: 'sk_test_mock', reader: 'tmr_empfang'}});
  const patient = (await api.post('/api/records/patients', {name: 'Entwurf Patient'})).data;
  const session = (await api.post('/api/records/findings', {patient: patient.id, kind: 'session', date: '2026-01-05', time: '09:00', duration: 45, therapy: 'physio', notes: 'Behandlung'})).data;
  const draft = (await api.post('/api/records/invoices', {patient: patient.id, title: 'Therapie', date: '2026-01-06', status: 'Entwurf', sessionIds: [session.id]})).data;
  assert.equal((await api.post('/api/invoices/' + draft.id + '/card-payment')).status, 409);

  const off = await api.put('/api/card-payments/settings', {provider: ''});
  assert.equal(off.data.provider, '');
  assert.equal((await api.get('/api/data')).data.settings.cardPayment, null);
  const {invoice} = await openInvoice(api);
  const refused = await api.post('/api/invoices/' + invoice.id + '/card-payment');
  assert.equal(refused.status, 409);
  assert.match(refused.data.error, /kein Kartenterminal eingerichtet/);
});

test('Demo-Praxis: nur Demo-Terminal, bezahlt nach wenigen Sekunden', async () => {
  const api = client(server.base);
  assert.equal((await api.post('/api/demo')).status, 200);
  assert.deepEqual((await api.get('/api/card-payments/settings')).data.providers.map(item => item.id), ['demo']);
  assert.equal((await api.put('/api/card-payments/settings', {provider: 'stripe', config: {secretKey: 'sk_test_mock', reader: 'x'}})).status, 400);
  assert.equal((await api.put('/api/card-payments/settings', {provider: 'demo', config: {}})).status, 200);
  const {invoice} = await openInvoice(api);
  const payment = (await api.post('/api/invoices/' + invoice.id + '/card-payment')).data;
  assert.equal(payment.status, 'pending');
  await new Promise(done => setTimeout(done, 4200));
  assert.equal((await api.get('/api/card-payments/' + payment.id)).data.status, 'succeeded');
});

test('Bank und Karte: Kartenzahlung kassiert nur den offenen Rest', async () => {
  const api = await login();
  await api.put('/api/card-payments/settings', {provider: 'stripe', config: {secretKey: 'sk_test_mock', reader: 'tmr_empfang'}});
  const iban = 'AT611904300234573201';
  const account = await api.post('/api/banking/accounts', {label: 'Giro', bank: 'other', iban: 'DE89 3704 0044 0532 0130 00'});
  assert.equal(account.status, 200, JSON.stringify(account.data));
  const patient = (await api.post('/api/records/patients', {name: 'Bank Karte', iban})).data;
  const session = (await api.post('/api/records/findings', {patient: patient.id, kind: 'session', date: '2026-01-05', time: '09:00', duration: 45, therapy: 'physio', notes: 'Behandlung'})).data;
  const draft = (await api.post('/api/records/invoices', {patient: patient.id, title: 'Therapie', date: '2026-01-06', status: 'Entwurf', sessionIds: [session.id]})).data;
  const invoice = (await api.post('/api/invoices/' + draft.id + '/issue')).data;
  const total = Math.round(invoice.amount * 100);
  const bank = 1000;
  const csv = 'Buchungsdatum;Betrag;Partner IBAN;Zahlungspartner;Verwendungszweck\n' +
    invoice.date + ';' + (bank / 100).toFixed(2).replace('.', ',') + ';' + iban + ';Bank Karte;Anzahlung\n';
  const imported = await fetch(server.base + '/api/banking/accounts/' + account.data.id + '/import', {
    method: 'POST', body: csv, headers: {'Content-Type': 'text/csv', Cookie: api.cookie()}
  }).then(response => response.json());
  assert.equal(imported.assigned, 1, JSON.stringify(imported));
  assert.equal((await paymentSummary(api, patient, invoice)).openCents, total - bank);

  const payment = (await api.post('/api/invoices/' + invoice.id + '/card-payment')).data;
  assert.equal(payment.cents, total - bank);
  mock.outcome('stripe', 'succeeded');
  assert.equal((await api.get('/api/card-payments/' + payment.id)).data.status, 'succeeded');
  mock.outcome('stripe', 'pending');
  const summary = await paymentSummary(api, patient, invoice);
  assert.equal(summary.openCents, 0);
  assert.equal(summary.allocatedCents, total);
  // Die Bankbuchung bleibt vollständig angerechnet.
  const report = (await api.get('/api/banking/patients/' + patient.id)).data;
  assert.equal(report.bookings[0].unallocatedCents, 0);
});

test('Verwaltung darf kassieren, aber nicht einrichten', async () => {
  const owner = await login();
  await owner.put('/api/card-payments/settings', {provider: 'stripe', config: {secretKey: 'sk_test_mock', reader: 'tmr_empfang'}});
  const created = await owner.post('/api/users', {username: 'kasse', displayName: 'Kasse', role: 'office', password: 'vorlaeufig-123456'});
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const office = client(server.base);
  assert.equal((await office.post('/api/login', {slug: 'praxis-test', user: 'kasse', password: 'vorlaeufig-123456'})).status, 200);
  assert.equal((await office.post('/api/account/password', {current: 'vorlaeufig-123456', next: 'eigenes-passwort-123'})).status, 200);
  assert.equal((await office.get('/api/card-payments/settings')).status, 403);
  assert.equal((await office.put('/api/card-payments/settings', {provider: ''})).status, 403);
  assert.equal((await office.post('/api/card-payments/readers', {provider: 'stripe', config: {}})).status, 403);
  const {invoice} = await openInvoice(owner);
  const payment = await office.post('/api/invoices/' + invoice.id + '/card-payment');
  assert.equal(payment.status, 201, JSON.stringify(payment.data));
  assert.equal((await office.delete('/api/card-payments/' + payment.data.id)).data.status, 'cancelled');
});
