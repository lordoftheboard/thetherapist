import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {startServer, client, createPractice, tempDir, cleanup} from './helpers.js';
import {paymentDetails} from '../invoice-pdf.js';
import {epcPayload, paymentReference, patientNumberLabel, patientNumbersIn} from '../payment-qr.js';

const password = 'sehr-geheimes-passwort';
const today = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Europe/Berlin'}).format();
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

async function pdfText(bytes){
  const {getDocument} = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({data: new Uint8Array(bytes), verbosity: 0});
  try {
    const page = await (await task.promise).getPage(1);
    const text = (await page.getTextContent()).items.map(item => item.str).join(' ');
    const {OPS} = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const images = (await page.getOperatorList()).fnArray.filter(fn => fn === OPS.paintImageXObject).length;
    return {text, images};
  } finally { await task.destroy(); }
}

test('EPC-QR-Inhalt, Zahlungsreferenz und Patientennummern im Text', () => {
  assert.equal(patientNumberLabel(42), 'P0042');
  assert.equal(patientNumberLabel(undefined), '');
  assert.equal(paymentReference({number: 42}, {number: 'RE-2026-0120'}), 'P0042 RE-2026-0120');
  assert.equal(paymentReference({}, {number: 'RE-2026-0120'}), 'RE-2026-0120');
  assert.equal(epcPayload({name: 'Lisa Wagner', iban: 'AT61 1904 3002 3457 3201', cents: 8050, reference: 'P0042 RE-2026-0120'}),
    'BCD\n002\n1\nSCT\n\nLisa Wagner\nAT611904300234573201\nEUR80.50\n\nP0042 RE-2026-0120');
  assert.equal(epcPayload({name: 'Lisa Wagner', iban: 'AT611904300234573201', cents: 100, reference: ''}),
    'BCD\n002\n1\nSCT\n\nLisa Wagner\nAT611904300234573201\nEUR1.00');
  assert.equal(epcPayload({name: '', iban: 'AT611904300234573201', cents: 100}), null);
  assert.equal(epcPayload({name: 'X', iban: 'keine', cents: 100}), null);
  assert.equal(epcPayload({name: 'X', iban: 'AT611904300234573201', cents: 0}), null);
  assert.deepEqual(patientNumbersIn('Zahlung P0042 RE-2026-0120, alt: P12 XP0099 P00431'), [42, 431]);
});

test('Patientennummern werden fortlaufend vergeben und bleiben beim Bearbeiten', async () => {
  const api = await login();
  const first = (await api.post('/api/records/patients', {name: 'Erste Person'})).data;
  const second = (await api.post('/api/records/patients', {name: 'Zweite Person'})).data;
  assert.equal(second.number, first.number + 1);
  const edited = await api.post('/api/records/patients', {...first, name: 'Erste Person geändert', number: 999});
  assert.equal(edited.status, 200, JSON.stringify(edited.data));
  assert.equal((await api.get('/api/data')).data.patients.find(item => item.id === first.id).number, first.number);
});

test('Rechnung enthält QR-Code und Zahlungsreferenz; Bankabgleich erkennt die Referenz', async () => {
  const api = await login();
  const saved = await api.post('/api/invoice-settings', {name: 'Lisa Wagner', practiceName: 'Praxis am Park', greeting: '', iban: 'AT61 1904 3002 3457 3201',
    accountHolder: 'Lisa Wagner-Huber', paymentDueDays: 21, email: '', therapistAddress: '', practiceAddress: ''});
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.accountHolder, 'Lisa Wagner-Huber');
  const patient = (await api.post('/api/records/patients', {name: 'Quirin Referenz'})).data;
  const session = (await api.post('/api/records/findings', {patient: patient.id, kind: 'session', date: '2026-01-05', time: '09:00', duration: 45, therapy: 'physio', notes: 'Behandlung'})).data;
  const draft = (await api.post('/api/records/invoices', {patient: patient.id, title: 'Therapie', date: today, status: 'Entwurf', sessionIds: [session.id]})).data;

  const unbilledBeforeIssue = (await api.get('/api/billing/unbilled')).data.rows.find(item => item.id === patient.id);
  assert.deepEqual(unbilledBeforeIssue?.sessionIds, [session.id]);

  const draftPdf = await pdfText((await api.get('/api/invoices/' + draft.id + '/pdf')).data);
  const draftReference = patientNumberLabel(patient.number);
  assert.match(draftPdf.text, new RegExp('Zahlungsreferenz:\\s+' + draftReference));
  assert.equal(paymentDetails(draft, patient, saved.data).payload.split('\n')[9], draftReference);
  const expectedDueDate=new Date(Date.parse(today+'T00:00:00Z')+21*86400000).toISOString().slice(0,10).split('-').reverse().join('.');
  assert.ok(draftPdf.text.replace(/\s+/g,' ').includes('Bitte um Überweisung auf Konto AT61 1904 3002 3457 3201 bis spätestens '+expectedDueDate));
  assert.match(draftPdf.text, /Mit der Banking-App scannen/);
  assert.equal(draftPdf.images, 1, 'Entwurf mit QR-Code');

  const {default: sharp} = await import('sharp');
  const signature = await sharp({create: {width: 100, height: 30, channels: 3, background: '#25245a'}}).png().toBuffer();
  const signedSettings = await api.post('/api/invoice-settings', {...saved.data, signature: 'data:image/png;base64,' + signature.toString('base64')});
  assert.equal(signedSettings.status, 200);
  const signedDraft = await pdfText((await api.get('/api/invoices/' + draft.id + '/pdf')).data);
  assert.equal(signedDraft.images, 2, 'Entwurf mit QR-Code und Unterschrift');

  const layout='/api/invoices/'+draft.id+'/draft-layout';
  const defaults=(await api.get(layout)).data.paymentText;
  assert.ok(defaults.includes('bis spätestens '+expectedDueDate));
  assert.ok(defaults.endsWith(draftReference));
  const rows=[{label:'Physiotherapie',duration:45,quantity:1,priceCents:8000,dates:[session.date]}];
  const customized=await api.post(layout,{revision:draft.revision,rows,footerText:'Individueller Überweisungstext',customPaymentText:true});
  assert.equal(customized.status,200);
  const updatedPdf=await pdfText((await api.get('/api/invoices/'+draft.id+'/pdf')).data);
  assert.match(updatedPdf.text,/Individueller Überweisungstext/);
  assert.doesNotMatch(updatedPdf.text,/Zahlungsreferenz:/);
  assert.match(updatedPdf.text,/Mit der Banking-App scannen/);
  assert.equal((await api.post(layout,{revision:customized.data.revision,rows,footerText:'',customPaymentText:false})).status,200);

  const issued = (await api.post('/api/invoices/' + draft.id + '/issue')).data;
  const unbilledAfterIssue = (await api.get('/api/billing/unbilled')).data.rows;
  assert.ok(!unbilledAfterIssue.some(item => item.id === patient.id));
  const reference = patientNumberLabel(patient.number) + ' ' + issued.number;
  const pdf = await pdfText((await api.get('/api/invoices/' + issued.id + '/pdf')).data);
  assert.match(pdf.text, new RegExp('Zahlungsreferenz:\\s+' + reference));
  assert.ok(pdf.text.replace(/\s+/g,' ').includes('bis spätestens '+expectedDueDate));
  assert.match(pdf.text, /Kontoinhaber: Lisa Wagner-Huber/);
  assert.match(pdf.text, /Mit der Banking-App scannen/);
  assert.equal(pdf.images, 2);

  // Überweisung von einem unbekannten Konto, nur mit der Referenz aus dem QR-Code.
  const account = await api.post('/api/banking/accounts', {label: 'Giro', bank: 'other', iban: 'AT61 1904 3002 3457 3201'});
  assert.equal(account.status, 200, JSON.stringify(account.data));
  const csv = 'Buchungsdatum;Betrag;Partner IBAN;Zahlungspartner;Verwendungszweck\n' +
    today + ';' + String(issued.amount.toFixed(2)).replace('.', ',') + ';DE89370400440532013000;Jemand Anderes;' + reference + '\n';
  const imported = await fetch(server.base + '/api/banking/accounts/' + account.data.id + '/import', {
    method: 'POST', body: csv, headers: {'Content-Type': 'text/csv', Cookie: api.cookie()}
  }).then(response => response.json());
  assert.equal(imported.assigned, 1, JSON.stringify(imported));
  const report = (await api.get('/api/banking/patients/' + patient.id)).data;
  assert.equal(report.bookings.length, 1);
  assert.equal(report.openCents, 0);
});
