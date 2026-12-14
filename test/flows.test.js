import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {startServer, client, cleanup} from './helpers.js';

let server;
// test/flows-encrypted.test.js führt dieselben Abläufe mit Verschlüsselung aus.
const encrypted = process.env.ENCRYPTED_FLOWS === '1';
before(async () => { server = await startServer({env: encrypted ? {DEMO_ENCRYPTED: '1'} : {}}); });
after(async () => { await server?.stop(); cleanup(server.dataDir); });

async function demo(){
  const api = client(server.base);
  assert.equal((await api.post('/api/demo')).status, 200);
  return api;
}

async function billedPatient(api, extra = {}){
  const patient = (await api.post('/api/records/patients', {name: 'Erika Muster', ...extra})).data;
  const session = (await api.post('/api/records/findings', {patient: patient.id, kind: 'session', date: '2024-05-02', time: '09:00', duration: 45, therapy: 'physio', notes: 'Behandlung'})).data;
  const draft = await api.post('/api/records/invoices', {patient: patient.id, title: 'Therapie', date: '2024-05-03', status: 'Entwurf', sessionIds: [session.id]});
  assert.equal(draft.status, 200, JSON.stringify(draft.data));
  return {patient, session, draft: draft.data};
}

test('Gratisbehandlungen bleiben dokumentiert und sind von der Abrechnung ausgenommen', async () => {
  const api = await demo();
  const {patient, session, draft} = await billedPatient(api);
  const mark = () => api.post('/api/records/findings', {...session, freeOfCharge: true});
  assert.equal((await mark()).status, 409);
  assert.equal((await api.delete('/api/records/invoices/' + draft.id)).status, 200);
  const free = await mark();
  assert.equal(free.status, 200, JSON.stringify(free.data));
  const findings = (await api.get('/api/data')).data.findings;
  assert.equal(findings.find(item => item.id === session.id).freeOfCharge, true);
  const sessions = {patient: patient.id, sessionIds: [session.id]};
  assert.equal((await api.post('/api/billing/quote', sessions)).status, 400);
  assert.equal((await api.post('/api/records/invoices', {...sessions, date: draft.date, title: draft.title, status: 'Entwurf'})).status, 400);
  const unbilled = () => api.get('/api/billing/unbilled');
  assert.ok(!(await unbilled()).data.rows.some(item => item.id === patient.id));
  assert.equal((await api.post('/api/records/findings', {...free.data, freeOfCharge: false})).status, 200);
  assert.deepEqual((await unbilled()).data.rows.find(item => item.id === patient.id).sessionIds, [session.id]);
});

test('Revisionen verhindern das Überschreiben fremder Änderungen', async () => {
  const api = await demo();
  const created = (await api.post('/api/records/patients', {name: 'Original'})).data;
  assert.equal(created.revision, 1);
  const first = await api.post('/api/records/patients', {...created, name: 'Erste Änderung'});
  assert.equal(first.status, 200);
  assert.equal(first.data.revision, 2);
  const stale = await api.post('/api/records/patients', {...created, name: 'Veraltete Änderung'});
  assert.equal(stale.status, 409);
  assert.match(stale.data.error, /zwischenzeitlich geändert/);
  const patients = (await api.get('/api/data')).data.patients;
  assert.equal(patients.find(p => p.id === created.id).name, 'Erste Änderung');
  // Ohne Revision bleibt das bisherige Verhalten erhalten.
  assert.equal((await api.post('/api/records/patients', {id: created.id, name: 'Ohne Revision'})).status, 200);
});

test('Rechnung ausstellen, gutschreiben und Gutschrift stornieren', async () => {
  const api = await demo();
  const {draft} = await billedPatient(api);
  assert.deepEqual(draft.positions.map(unit => unit.priceCents), [8000]);
  const issued = await api.post('/api/invoices/' + draft.id + '/issue');
  assert.equal(issued.status, 200, JSON.stringify(issued.data));
  const year = issued.data.date.slice(0, 4);
  assert.equal(issued.data.number, 'RE-' + year + '-0001');
  assert.equal(issued.data.status, 'Offen');
  assert.equal((await api.get('/api/invoices/' + draft.id + '/pdf')).status, 200);
  assert.equal((await api.delete('/api/records/invoices/' + draft.id)).status, 409);
  const credit = await api.post('/api/invoices/' + draft.id + '/credit');
  assert.equal(credit.status, 200, JSON.stringify(credit.data));
  assert.equal(credit.data.number, 'RE-' + year + '-0002');
  assert.equal(credit.data.amount, -80);
  assert.equal(credit.data.creditFor, draft.id);
  assert.equal(credit.data.referenceNumber, issued.data.number);
  assert.deepEqual(credit.data.positions.map(unit => unit.priceCents), [-8000]);
  assert.equal((await api.post('/api/invoices/' + draft.id + '/credit')).status, 409);
  const cancelled = await api.post('/api/invoices/' + credit.data.id + '/cancel');
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.status, 'Storniert');
  const stored = (await api.get('/api/data')).data.invoices.find(item => item.id === credit.data.id);
  assert.equal(stored.cancelledOn, cancelled.data.cancelledOn);
  assert.deepEqual(stored.sessionIds, []);
});

const profile = {
  'profile-name': 'Erika Neu', 'profile-phone': '+43 1 234567', 'profile-email': 'erika@example.org', 'profile-street': 'Gasse 1',
  'profile-postcode': '1010', 'profile-city': 'Wien', 'profile-country': 'Österreich', 'profile-birth': '1980-01-01'
};
const signature = [[{x: 0.1, y: 0.1}, {x: 0.5, y: 0.4}, {x: 0.9, y: 0.2}]];

test('Fragebogen in der Praxis ausfüllen aktualisiert Akte und Verlauf', async () => {
  const api = await demo();
  const patient = (await api.post('/api/records/patients', {name: 'Erika'})).data;
  const form = (await api.get('/api/patients/' + patient.id + '/questionnaire-form')).data;
  const saved = await api.post('/api/patients/' + patient.id + '/questionnaires', {version: form.version, answers: profile, signature});
  assert.equal(saved.status, 201, JSON.stringify(saved.data));
  const data = (await api.get('/api/data')).data;
  const updated = data.patients.find(p => p.id === patient.id);
  assert.equal(updated.name, 'Erika Neu');
  assert.equal(updated.phone, '+431234567');
  assert.equal(updated.revision, 2);
  const entry = data.findings.find(f => f.id === saved.data.entry);
  assert.equal(entry.kind, 'anamnesis');
  assert.ok(data.sessionPhotos.filter(photo => photo.entry === entry.id).some(photo => photo.mime === 'application/pdf'));
  const responses = (await api.get('/api/patients/' + patient.id + '/questionnaires')).data;
  assert.equal(responses.length, 1);
  assert.equal(responses[0].entry, entry.id);
  assert.equal(responses[0].answers['profile-name'], 'Erika Neu');
  assert.ok(Array.isArray(responses[0].signature));
  // Erneutes Öffnen schlägt die letzten Antworten vor.
  const again = (await api.get('/api/patients/' + patient.id + '/questionnaire-form')).data;
  assert.equal(again.initialAnswers['profile-city'], 'Wien');
  // Löschen des Verlaufseintrags entfernt den Fragebogen.
  assert.equal((await api.delete('/api/records/findings/' + entry.id)).status, 200);
  assert.deepEqual((await api.get('/api/patients/' + patient.id + '/questionnaires')).data, []);
});

test('Patientenlink kann genau einmal abgegeben werden', async () => {
  const api = await demo();
  const patient = (await api.post('/api/records/patients', {name: 'Erika'})).data;
  const {token} = (await api.post('/api/patients/' + patient.id + '/questionnaire-invitations')).data;
  const anonymous = client(server.base);
  const headers = {'X-Questionnaire-Code': token};
  const form = await anonymous.get('/api/public-questionnaire', headers);
  assert.equal(form.status, 200);
  const submit = () => anonymous.post('/api/public-questionnaire', {version: form.data.version, answers: profile, signature}, headers);
  assert.equal((await submit()).status, 201);
  assert.equal((await submit()).status, 410);
  assert.equal((await api.get('/api/patients/' + patient.id + '/questionnaires')).data[0].source, 'patient');
});

test('Bankimport ordnet Zahlungen zu und erkennt Duplikate', async () => {
  const api = await demo();
  const account = await api.post('/api/banking/accounts', {label: 'Giro', bank: 'other', iban: 'DE89 3704 0044 0532 0130 00'});
  assert.equal(account.status, 200, JSON.stringify(account.data));
  const {patient, draft} = await billedPatient(api, {name: 'Erika Muster', iban: 'AT611904300234573201'});
  await api.post('/api/invoices/' + draft.id + '/issue');
  const csv = 'Buchungsdatum;Betrag;Partner IBAN;Zahlungspartner;Verwendungszweck\n' +
    new Intl.DateTimeFormat('sv-SE', {timeZone: 'Europe/Berlin'}).format() + ';80,00;AT611904300234573201;Erika Muster;Therapie\n';
  const upload = body => fetch(server.base + '/api/banking/accounts/' + account.data.id + '/import', {
    method: 'POST', body, headers: {'Content-Type': 'text/csv', Cookie: api.cookie()}
  }).then(response => response.json());
  const first = await upload(csv);
  assert.equal(first.imported, 1, JSON.stringify(first));
  assert.equal(first.assigned, 1);
  assert.equal((await upload(csv)).duplicates, 1);
  let report = (await api.get('/api/banking/patients/' + patient.id)).data;
  assert.equal(report.bookings.length, 1);
  assert.equal(report.openCents, 0);
  const booking = report.bookings[0];
  const unlink = await api.put('/api/banking/receipts/assignment', {account: account.data.id, booking: booking.id, action: 'unlink'});
  assert.equal(unlink.status, 200);
  report = (await api.get('/api/banking/patients/' + patient.id)).data;
  assert.equal(report.bookings.length, 0);
  assert.equal(report.openCents, 8000);
  assert.equal((await api.put('/api/banking/receipts/assignment', {account: account.data.id, booking: booking.id, action: 'assign', patient: 'fehlt'})).status, 400);
  assert.equal((await api.put('/api/banking/receipts/assignment', {account: account.data.id, booking: booking.id, action: 'automatic'})).status, 200);
  assert.equal((await api.get('/api/banking/patients/' + patient.id)).data.bookings.length, 1);
  const removed = await fetch(server.base + '/api/banking/receipts', {
    method: 'DELETE', body: JSON.stringify({bookings: [{account: account.data.id, booking: booking.id}]}),
    headers: {'Content-Type': 'application/json', Cookie: api.cookie()}
  }).then(response => response.json());
  assert.equal(removed.deleted, 1);
});

test('Bankimport ordnet einen Patienten auch ohne Rechnung zu', async () => {
  const api = await demo();
  const iban = 'AT611904300234573201';
  const {patient, draft} = await billedPatient(api, {name:'Hans Gruber', iban});
  const account = (await api.post('/api/banking/accounts', {label:'Praxis', bank:'bawag', iban:'AT483200000012345864'})).data;
  const response = await fetch(server.base + '/api/banking/accounts/' + account.id + '/import', {
    method:'POST', headers:{'Content-Type':'text/csv', Cookie:api.cookie()},
    body:account.iban + ';Überweisung ' + iban + ' Hans Gruber;08.12.2020;08.12.2020;300;EUR'
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).assigned, 1);
  const [receipt] = (await api.get('/api/banking/receipts')).data.rows;
  assert.equal(receipt.patientId, patient.id);
  assert.equal(receipt.unallocatedCents, 30000);
  assert.deepEqual(receipt.allocations, []);
  const summary = (await api.get('/api/banking/patients/' + patient.id + '?summary=1')).data;
  assert.equal(summary.receipts.length, 1);
  assert.deepEqual([summary.receipts[0].id, summary.receipts[0].unallocatedCents], [receipt.id, 30000]);
  assert.equal((await api.post('/api/invoices/' + draft.id + '/issue')).status, 200);
  const report = async () => (await api.get('/api/banking/patients/' + patient.id)).data;
  assert.equal((await report()).openCents, 0);
  assert.equal((await report()).bookings[0].allocations[0].cents, 8000);
  const change = action => api.put('/api/banking/receipts/assignment', {account:account.id,booking:receipt.id,action});
  assert.equal((await change('unlink')).status, 200);
  assert.equal((await api.post('/api/banking/receipts/automatic', {})).data.protected, 1);
  assert.equal((await report()).openCents, 8000);
  assert.equal((await report()).bookings.length, 0);
  assert.equal((await api.get('/api/banking/receipts')).data.rows[0].override, 'unassigned');
  assert.equal((await change('automatic')).status, 200);
  assert.equal((await report()).openCents, 0);
});

test('BAWAG P.S.K. liest die erste Buchung ohne Kopfzeile und erkennt erneute Importe', async () => {
  const api = await demo();
  const own = 'AT483200000012345864';
  const partner = 'AT611904300234573201';
  const account = (await api.post('/api/banking/accounts', {label:'Praxis', bank:'bawag', iban:own})).data;
  const {patient,draft} = await billedPatient(api, {iban:partner});
  const issued = (await api.post('/api/invoices/' + draft.id + '/issue')).data;
  const date = issued.date.split('-').reverse().join('.');
  const credit = own + ';Überweisung    ' + partner + ' Erika Muster;' + date + ';01.01.2020;80;EUR';
  const debit = own + ';"Karte; Terminal";' + date + ';' + date + ';-15,20;EUR';
  const upload = async body => {
    const response = await fetch(server.base + '/api/banking/accounts/' + account.id + '/import', {
      method:'POST', body, headers:{'Content-Type':'text/csv', Cookie:api.cookie()}
    });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return result;
  };
  assert.equal((await upload(credit)).imported, 1);
  const csv = credit + '\r\n' + debit + '\r\n';
  const again = await upload('\uFEFF' + csv);
  assert.deepEqual([again.imported, again.duplicates, again.invalid], [1,1,0]);
  const incoming = (await api.get('/api/banking/receipts')).data;
  assert.equal(incoming.total, 1);
  const [receipt] = incoming.rows;
  assert.deepEqual([receipt.date, receipt.cents, receipt.patientId], [issued.date,8000,patient.id]);
  assert.deepEqual(receipt.ibans, [partner]);
  const all = (await api.get('/api/banking/receipts?all=1')).data;
  assert.equal(all.total, 2);
  assert.equal(all.rows.find(row => row.purpose === 'Karte; Terminal').cents, -1520);
  const header = 'Praxiskonto;Buchungstext;Buchungsdatum;Wertstellung;Betrag;Währung\r\n';
  assert.equal((await upload(header + csv)).duplicates, 2);
});

test('Rechnung per Mail in den Testausgang senden', async () => {
  const api = await demo();
  const settings = await api.post('/api/invoice-settings', {name: 'Lisa Wagner', practiceName: 'Praxis am Park', greeting: '', iban: '',
    email: 'praxis@example.org', therapistAddress: '', practiceAddress: ''});
  assert.equal(settings.status, 200, JSON.stringify(settings.data));
  const {draft} = await billedPatient(api, {email: 'erika@example.org', emailConsent: true});
  assert.equal((await api.post('/api/invoices/' + draft.id + '/issue')).status, 200);
  const info = (await api.get('/api/invoices/' + draft.id + '/email')).data;
  assert.deepEqual(info.recipients, ['erika@example.org']);
  const message = {id: randomUUID(), recipient: 'erika@example.org', subject: 'Ihre Rechnung', body: 'Guten Tag', mode: info.mode};
  const sent = await api.post('/api/invoices/' + draft.id + '/email', message);
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  assert.equal((await api.post('/api/invoices/' + draft.id + '/email', message)).status, 200);
  const outbox = (await api.get('/api/mail/sent')).data;
  assert.equal(outbox.length, 1);
  assert.equal((await api.get('/api/mail/sent/' + message.id)).data.body, 'Guten Tag');
  assert.equal((await api.get('/api/mail/sent/' + message.id + '/pdf')).status, 200);
});

// Öffnet ein PDF mit pdf.js, wie es ein Browser täte.
async function pdfText(bytes, password){
  const {getDocument} = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({data: new Uint8Array(bytes), password, verbosity: 0});
  try {
    const page = await (await task.promise).getPage(1);
    return (await page.getTextContent()).items.map(item => item.str).join(' ');
  } finally { await task.destroy(); }
}

async function mailablePatient(api){
  await api.post('/api/invoice-settings', {name: 'Lisa Wagner', practiceName: 'Praxis am Park', greeting: '', iban: '',
    email: 'praxis@example.org', therapistAddress: '', practiceAddress: ''});
  const billed = await billedPatient(api, {email: 'erika@example.org', emailConsent: true});
  assert.equal((await api.post('/api/invoices/' + billed.draft.id + '/issue')).status, 200);
  return billed;
}

test('Lokal und im Praxisnetz: immer geschütztes PDF im Anhang, keine Links', async () => {
  const api = await demo();
  const {patient, draft} = await mailablePatient(api);
  const info = (await api.get('/api/invoices/' + draft.id + '/email')).data;
  assert.deepEqual([info.linksAllowed, info.linkAvailable, info.hasPassword], [false, false, false]);
  assert.equal(info.linkBase, undefined);

  // Auch ohne ausdrücklichen Wunsch wird das PDF geschützt.
  const attachment = {id: randomUUID(), recipient: 'erika@example.org', subject: 'Ihre Rechnung', body: 'Guten Tag', mode: info.mode, protect: false};
  const sent = await api.post('/api/invoices/' + draft.id + '/email', attachment);
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  assert.match(sent.data.password, /^[a-km-z2-9]{4}(?:-[a-km-z2-9]{4}){3}$/);
  assert.equal(sent.data.passwordCreated, true);
  assert.equal(sent.data.protected, 1);
  assert.equal(sent.data.delivery, 'attachment');
  const password = sent.data.password;
  // Das Archiv enthält die ungeschützte Fassung.
  assert.match(await pdfText((await api.get('/api/mail/sent/' + attachment.id + '/pdf')).data), /Rechnung/);
  const download = await api.get('/api/mail/sent/' + attachment.id + '/pdf?download=1');
  assert.equal(download.status, 200);
  await assert.rejects(pdfText(download.data.slice(0)), {name: 'PasswordException'});
  assert.match(await pdfText(download.data, password), /Rechnung/);
  assert.deepEqual((await api.get('/api/patients/' + patient.id + '/pdf-password')).data, {password});

  const link = await api.post('/api/invoices/' + draft.id + '/email', {...attachment, id: randomUUID(), delivery: 'link'});
  assert.equal(link.status, 409);
  assert.match(link.data.error, /nur im SaaS/);
  assert.equal((await client(server.base).post('/api/public-download')).status, 401, 'Route gibt es nicht ohne Anmeldung');

  const renewed = await api.post('/api/patients/' + patient.id + '/pdf-password', {renew: true});
  assert.equal(renewed.data.created, true);
  assert.notEqual(renewed.data.password, password);
});

test('SaaS: Rechnung per Download-Link', async () => {
  const saas = await startServer({env: {PRAXIS_PROFILE: 'saas', PUBLIC_URL: 'https://app.example', ...(encrypted ? {DEMO_ENCRYPTED: '1'} : {})}});
  try {
    const api = client(saas.base);
    assert.equal((await api.post('/api/demo')).status, 200);
    const {draft} = await mailablePatient(api);
    const info = (await api.get('/api/invoices/' + draft.id + '/email')).data;
    assert.deepEqual([info.linksAllowed, info.linkAvailable], [true, true]);

    // Auch im SaaS ist ein Anhang immer geschützt.
    const attached = await api.post('/api/invoices/' + draft.id + '/email', {id: randomUUID(), recipient: 'erika@example.org', subject: 'Rechnung', body: 'Guten Tag', mode: info.mode, protect: false});
    assert.equal(attached.data.protected, 1);
    assert.equal(attached.data.passwordCreated, true);
    const password = attached.data.password;

    // Beim Link ist das Kennwort wählbar: ohne ...
    const open = await api.post('/api/invoices/' + draft.id + '/email', {id: randomUUID(), recipient: 'erika@example.org', subject: 'Rechnung', body: 'Guten Tag', mode: info.mode, delivery: 'link'});
    assert.equal(open.status, 200, JSON.stringify(open.data));
    assert.deepEqual([open.data.protected, open.data.password], [0, undefined]);
    const openFile = await client(saas.base).post('/api/public-download', {}, {'X-Download-Code': new URL(open.data.downloadUrl).hash.slice(1)});
    assert.match(await pdfText(openFile.data), /Rechnung/);

    const link = {id: randomUUID(), recipient: 'erika@example.org', subject: 'Ihre Rechnung', body: 'Guten Tag', mode: info.mode, protect: true, delivery: 'link'};
    const linked = await api.post('/api/invoices/' + draft.id + '/email', link);
    assert.equal(linked.status, 200, JSON.stringify(linked.data));
    // ... und mit Kennwort, dem bestehenden der Patientenakte.
    assert.equal(linked.data.passwordCreated, false);
    assert.equal(linked.data.password, password);
    assert.equal(linked.data.delivery, 'link');
    const url = new URL(linked.data.downloadUrl);
    assert.equal(url.origin + url.pathname, 'https://app.example/rechnung');
    const token = url.hash.slice(1);
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    const archived = (await api.get('/api/mail/sent/' + link.id)).data;
    assert.equal(archived.body, link.body);
    assert.equal(archived.downloadUrl, linked.data.downloadUrl);
    assert.ok(!(await api.get('/api/mail/sent')).data.some(message => message.downloadUrl));

    const anonymous = client(saas.base);
    const code = {'X-Download-Code': token};
    const meta = await anonymous.get('/api/public-download', code);
    assert.equal(meta.status, 200, JSON.stringify(meta.data));
    assert.equal(meta.data.remaining, 5);
    assert.equal(meta.data.protected, true);
    assert.equal(meta.data.invoice, undefined);
    const file = await anonymous.post('/api/public-download', {}, code);
    assert.equal(file.status, 200);
    assert.equal(file.headers.get('content-type'), 'application/pdf');
    const bytes = Buffer.from(file.data);
    assert.match(bytes.toString('latin1'), /\/Filter \/Standard[^]*?\/R 6/);
    await assert.rejects(pdfText(bytes, 'falsch'), {name: 'PasswordException'});
    assert.match(await pdfText(bytes, password), /Rechnung/);
    for (let i = 0; i < 4; i++) assert.equal((await anonymous.post('/api/public-download', {}, code)).status, 200);
    assert.equal((await anonymous.post('/api/public-download', {}, code)).status, 410);
    assert.equal((await anonymous.get('/api/public-download', code)).status, 410);
    const wrong = {'X-Download-Code': token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A')};
    assert.equal((await anonymous.post('/api/public-download', {}, wrong)).status, 410);
    assert.equal((await anonymous.post('/api/public-download')).status, 410);
    const outbox = (await api.get('/api/mail/sent')).data;
    assert.deepEqual(outbox.map(message => [message.delivery, message.protected]).sort(), [['attachment', 1], ['link', 0], ['link', 1]]);
  } finally { await saas.stop(); cleanup(saas.dataDir); }
});

test('Rechnungsliste als CSV exportieren', async () => {
  const api = await demo();
  const {draft} = await billedPatient(api, {name: '=Formel Patientin'});
  const issued = (await api.post('/api/invoices/' + draft.id + '/issue')).data;
  const response = await api.get('/api/invoices/export.csv?year=' + issued.date.slice(0, 4));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/csv/);
  const lines = Buffer.from(response.data).toString('utf8').replace(/^\ufeff/, '').trim().split('\r\n');
  assert.equal(lines[0], 'Rechnungsnummer;Rechnungsdatum;Patient;Titel;Betrag (EUR);Status;Bezug;Storniert am');
  const row = lines.find(line => line.startsWith(issued.number + ';'));
  assert.ok(row, lines.join('\n'));
  assert.match(row, /;'=Formel Patientin;Therapie;80,00;Offen;;$/);
  assert.ok(!lines.some(line => line.includes('Entwurf')));
});

test('Tarife anlegen und Konflikte erkennen', async () => {
  const api = await demo();
  const rate = await api.post('/api/billing/rates', {therapy: 'physio', duration: 30, starts: '2025-01-01', amount: 55});
  assert.equal(rate.status, 200);
  assert.equal(rate.data.cents, 5500);
  assert.equal((await api.post('/api/billing/rates', {therapy: 'physio', duration: 30, starts: '2025-01-01', amount: 60})).status, 409);
  assert.equal((await api.post('/api/billing/rates', {id: rate.data.id, therapy: 'physio', duration: 30, starts: '2025-01-01', amount: 60})).data.cents, 6000);
});
