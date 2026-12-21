import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdirSync} from 'node:fs';
import {join} from 'node:path';
import {startServer, client, createPractice, tempDir, cleanup} from './helpers.js';
import sharp from 'sharp';
import {parseFolderName, matchPatients, nameKey, skipReason} from '../patient-import.js';
import {makePreview, looksLikeText} from '../document-preview.js';
import {zipSync, strToU8} from 'fflate';
import {historyBlocks, historyEntries, splitText, leadingDate} from '../history-blocks.js';
import {extractText} from '../document-text.js';

const password = 'sehr-geheimes-passwort';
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

async function login(user = 'leitung', secret = password){
  const api = client(server.base);
  assert.equal((await api.post('/api/login', {slug: 'praxis-test', user, password: secret})).status, 200);
  return api;
}

// Lädt Bytes als Datei hoch, wie die Oberfläche es tut.
async function upload(api, path, bytes){
  const response = await fetch(server.base + path, {method: 'POST', headers: {Cookie: api.cookie(), 'Content-Type': 'application/octet-stream'}, body: bytes});
  const type = response.headers.get('content-type') || '';
  return {status: response.status, data: type.includes('json') ? await response.json() : await response.text()};
}
const query = params => '?' + new URLSearchParams(params);
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

function sqlite(){
  const file = readdirSync(dir).find(name => name.endsWith('.sqlite') && name !== 'accounts.sqlite');
  return new DatabaseSync(join(dir, file));
}

test('Verordnung mit Original speichern und einer Behandlung derselben Akte zuordnen', async () => {
  const api = await login();
  const patient = (await api.post('/api/records/patients', {name:'Patient mit Verordnung'})).data;
  const other = (await api.post('/api/records/patients', {name:'Andere Akte'})).data;
  const path = '/api/patients/' + patient.id + '/prescriptions';
  const params = {name:'Verordnung.pdf',therapy:'physio',units:10,duration:60,houseVisit:true,date:'2026-01-03'};
  assert.equal((await upload(api,path+query({...params,units:0}),pdf)).status,400);
  const created = await upload(api,path+query(params),pdf);
  assert.equal(created.status,201,JSON.stringify(created.data));
  const entry = created.data;
  const data = (await api.get('/api/data')).data;
  const {created: timestamp,...stored}=data.prescriptions.find(item=>item.id===entry.id);
  assert.ok(timestamp>0);
  assert.deepEqual(stored,entry);
  assert.equal((await api.get('/api/documents/'+entry.document)).status,200);

  const treatment = {kind:'session',date:'2026-01-05',time:'09:00',duration:45,therapy:'physio',prescription:entry.id};
  assert.equal((await api.post('/api/records/findings',{...treatment,patient:other.id})).status,400);
  const saved = await api.post('/api/records/findings',{...treatment,patient:patient.id});
  assert.equal(saved.status,200,JSON.stringify(saved.data));
  assert.equal((await api.get('/api/data')).data.findings.find(item=>item.id===saved.data.id).prescription,entry.id);
  assert.equal((await api.post('/api/records/findings',{...treatment,date:'2026-01-02',patient:patient.id})).status,400);
  const editPath=path+'/'+entry.id;
  assert.equal((await api.post(editPath+query({...params,date:'2026-01-06'}))).status,409);
  const edited=await api.post(editPath+query({...params,name:'',units:12}));
  assert.equal(edited.status,200);
  assert.equal(edited.data.units,12);
  assert.equal(edited.data.document,entry.document);
  assert.equal((await api.post('/api/records/findings',{...saved.data,prescription:''})).status,200);
  assert.equal((await api.get('/api/data')).data.findings.find(item=>item.id===saved.data.id).prescription,undefined);
  assert.equal((await api.post('/api/records/findings',{...treatment,patient:patient.id})).status,200);
  assert.equal((await api.delete(editPath)).status,200);
  const remaining=(await api.get('/api/data')).data;
  assert.ok(!remaining.prescriptions.some(item=>item.id===entry.id));
  assert.ok(remaining.findings.filter(item=>item.patient===patient.id).every(item=>!item.prescription));
  assert.equal((await api.get('/api/documents/'+entry.document)).status,200);
});

test('Ganze Verordnung berechnen und ausstellen mit verordneter Menge und tatsächlichen Behandlungstagen', async () => {
  const api = await login();
  const patient = (await api.post('/api/records/patients', {name:'Patient mit Verordnungsrechnung'})).data;
  const path = '/api/patients/' + patient.id + '/prescriptions';
  const services=[
    {therapy:'physio',units:3,duration:30,houseVisit:false},
    {therapy:'neuropsychology',units:2,duration:60,houseVisit:false}
  ];
  const params={name:'Verordnung.pdf',doctor:'Dr. Eva Muster',services:JSON.stringify(services),date:'2026-01-03'};
  const created = await upload(api,path+query(params),pdf);
  assert.equal(created.status,201,JSON.stringify(created.data));
  const prescription = created.data.id;
  const stored=(await api.get('/api/data')).data.prescriptions.find(item=>item.id===prescription);
  assert.equal(stored.doctor,params.doctor);
  assert.deepEqual(stored.services,services);
  assert.equal((await api.post('/api/billing/rates',{therapy:'neuropsychology',duration:60,starts:'2026-01-01',amount:100})).status,200);
  const sessionIds = [];
  for(const date of ['2026-01-05','2026-01-07']){
    const treatment=await api.post('/api/records/findings',{patient:patient.id,kind:'session',date,time:'09:00',duration:45,therapy:'physio',prescription});
    assert.equal(treatment.status,200);
    sessionIds.push(treatment.data.id);
  }

  const neuro=await api.post('/api/records/findings',{patient:patient.id,kind:'session',date:'2026-01-08',time:'09:00',duration:60,therapy:'physio',prescription,prescriptionService:'neuropsychology'});
  assert.equal(neuro.status,200,JSON.stringify(neuro.data));
  assert.equal(neuro.data.prescriptionService,'neuropsychology');
  sessionIds.push(neuro.data.id);
  const editPath=path+'/'+prescription;
  assert.equal((await api.post(editPath+query({...params,name:'',services:JSON.stringify(services.slice(0,1))}))).status,409);

  const details={patient:patient.id,prescription};
  const quote=await api.post('/api/billing/quote',details);
  assert.equal(quote.status,200,JSON.stringify(quote.data));
  assert.equal(quote.data.totalCents,35000);
  assert.deepEqual(quote.data.positions.map(item=>item.quantity),[3,2]);
  assert.deepEqual(JSON.parse(quote.data.positions[1].treatmentDates),['2026-01-08']);
  assert.equal(quote.data.positions[0].quantity,3);
  assert.deepEqual(JSON.parse(quote.data.positions[0].treatmentDates),['2026-01-05','2026-01-07']);
  const invoice={...details,date:'2026-01-07',title:'Physiotherapie',status:'Entwurf',sessionIds:[]};
  const draft=await api.post('/api/records/invoices',invoice);
  assert.equal(draft.status,200,JSON.stringify(draft.data));
  assert.deepEqual(new Set(draft.data.sessionIds),new Set(sessionIds));
  assert.equal((await api.post('/api/records/invoices',invoice)).status,422);
  const issued=await api.post('/api/invoices/'+draft.data.id+'/issue');
  assert.equal(issued.status,200,JSON.stringify(issued.data));
  assert.equal(issued.data.amount,350);
  const response=await api.get('/api/invoices/'+issued.data.id+'/pdf');
  assert.equal(response.status,200);
  const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task=getDocument({data:new Uint8Array(response.data),verbosity:0});
  try{
    const page=await (await task.promise).getPage(1);
    const text=(await page.getTextContent()).items.map(item=>item.str).join(' ');
    assert.match(text,/Verordnete Leistung/);
    assert.match(text,/Neuropsychologische Behandlung/);
    assert.match(text,/Behandlungen am 05\.01\.2026, 07\.01\.2026 und 08\.01\.2026/);
    assert.match(text,/Überweisung vom 03\.01\.2026 · Dr\. Eva Muster/);
  }finally{await task.destroy();}
  const report=await api.get('/api/billing/unbilled');
  assert.ok(!report.data.rows.some(row=>row.id===patient.id));
  assert.equal((await api.post('/api/invoices/'+issued.data.id+'/credit')).status,200);
  const actualDraft=await api.post('/api/records/invoices',{...invoice,prescription:'',sessionIds:sessionIds.slice(0,2)});
  assert.equal(actualDraft.status,200);
  const previewChanges={
    revision:actualDraft.data.revision,
    rows:[{label:'Physiotherapie',quantity:2,duration:40,priceCents:6500,dates:['2026-01-05','2026-01-06'],addedDates:['2026-01-06']}],
    footerText:'Individueller Zusatztext'
  };
  const editor='/api/invoices/'+actualDraft.data.id+'/draft-layout';
  const invalid=await api.post(editor,{...previewChanges,rows:[{...previewChanges.rows[0],dates:['2026-01-06'],addedDates:[]}]});
  assert.equal(invalid.status,422);
  const updated=await api.post(editor,previewChanges);
  assert.equal(updated.status,200,JSON.stringify(updated.data));
  assert.equal(updated.data.amount,130);
  const actual=await api.post('/api/invoices/'+actualDraft.data.id+'/issue');
  assert.equal(actual.status,200);
  assert.equal(actual.data.amount,130);
  assert.equal((await api.post(editor,previewChanges)).status,409);
  const actualPdf=await api.get('/api/invoices/'+actual.data.id+'/pdf');
  const actualTask=getDocument({data:new Uint8Array(actualPdf.data),verbosity:0});
  try{
    const page=await (await actualTask.promise).getPage(1);
    const text=(await page.getTextContent()).items.map(item=>item.str).join(' ');
    assert.equal((text.match(/Überweisung vom 03\.01\.2026 · Dr\. Eva Muster/g)||[]).length,1);
    assert.doesNotMatch(text,/Verordnete Leistung|07\.01\.2026/);
    assert.match(text,/06\.01\.2026/);
    assert.match(text,/Individueller Zusatztext/);
    assert.match(text,/40 min/);
  }finally{await actualTask.destroy();}
  assert.equal((await api.post('/api/invoices/'+actual.data.id+'/cancel')).status,200);
  assert.equal((await api.post('/api/records/invoices',invoice)).status,200);
});

test('Ordnernamen: Vorname Nachname und andere Schreibweisen', () => {
  const name = folder => parseFolderName(folder).name;
  assert.equal(name('Anna Huber'), 'Anna Huber');
  assert.equal(name('Huber Anna'), 'Anna Huber');
  assert.equal(name('Huber, Anna'), 'Anna Huber');
  assert.equal(name('HUBER Anna'), 'Anna Huber');
  assert.equal(name('anna huber'), 'Anna Huber');
  assert.equal(name('Huber Anna Maria'), 'Anna Maria Huber');
  assert.equal(name('Huber Anna-Lena'), 'Anna-Lena Huber');
  assert.equal(name('Anna-Lena Huber-Berger'), 'Anna-Lena Huber-Berger');
  assert.equal(name('Fr. Dr. Gerda Müller'), 'Gerda Müller');
  assert.equal(name('Müller_Josef'), 'Josef Müller');
  assert.deepEqual(parseFolderName('Anna Huber 17.2.1943'), {folder: 'Anna Huber 17.2.1943', name: 'Anna Huber', birth: '1943-02-17', birthYear: 1943, swapped: false, uncertain: false});
  assert.equal(parseFolderName('Hr. Wolfgang Pöschl (12.03.58)', new Date('2026-12-11')).birth, '1958-03-12');
  assert.equal(parseFolderName('Huber Anna (1943)').birthYear, 1943);
  assert.equal(parseFolderName('Huber Anna').swapped, true);
  assert.equal(parseFolderName('Strobl').uncertain, true);
  assert.equal(parseFolderName('Xaver Zoltan').uncertain, false);
});

test('Ordnernamen: Abgleich mit vorhandenen Akten', () => {
  const patients = [{id: 'a', name: 'Anna Huber', birth: '1943-02-17'}, {id: 'b', name: 'Anna Huber', birth: '1980-01-01'}, {id: 'c', name: 'José Müller'}];
  assert.equal(nameKey('Müller, José'), nameKey('jose MÜLLER'));
  // Akzente und Umlaute zählen beim Vergleich nicht.
  assert.deepEqual(matchPatients(parseFolderName('Muller Jose'), patients).map(p => p.id), ['c']);
  assert.deepEqual(matchPatients(parseFolderName('Müller José'), patients).map(p => p.id), ['c']);
  assert.deepEqual(matchPatients(parseFolderName('Mueller, Jose'), patients).map(p => p.id), ['c']);
  assert.deepEqual(matchPatients(parseFolderName('Huber Anna'), patients).map(p => p.id), ['a', 'b']);
  assert.deepEqual(matchPatients(parseFolderName('Huber Anna 1943'), patients).map(p => p.id), ['a']);
  assert.equal(skipReason('Anna Huber/.DS_Store', 10), 'Systemdatei');
  assert.equal(skipReason('Anna Huber/.Verlauf.docx.icloud', 10), 'Nur in iCloud, nicht heruntergeladen');
  assert.equal(skipReason('Anna Huber/Verlauf.gdoc', 10), 'Verknüpfung zu Google Docs ohne Inhalt');
  assert.equal(skipReason('Anna Huber/~$rlauf.docx', 10), 'Temporäre Datei');
  assert.equal(skipReason('Anna Huber/Verlauf.docx', 10), null);
});

test('Dokumente in der Akte: hochladen, ansehen, herunterladen, löschen', async () => {
  const api = await login();
  const patient = (await api.post('/api/records/patients', {name: 'Dora Dokument'})).data;
  const added = await upload(api, '/api/patients/' + patient.id + '/documents' + query({name: 'Befund März.pdf', modified: '2025-03-04'}), pdf);
  assert.equal(added.status, 201, JSON.stringify(added.data));
  assert.equal(added.data.mime, 'application/pdf');
  assert.equal(added.data.inline, true);
  assert.equal((await upload(api, '/api/patients/' + patient.id + '/documents' + query({name: 'Kopie.pdf'}), pdf)).data.skipped, true);

  // Eine HTML-Datei wird nie als Seite ausgeliefert.
  const html = await upload(api, '/api/patients/' + patient.id + '/documents' + query({name: 'notiz.html'}), Buffer.from('<script>alert(1)</script>'));
  assert.equal(html.data.inline, false);
  const fake = await upload(api, '/api/patients/' + patient.id + '/documents' + query({name: 'falsch.png'}), Buffer.from('kein Bild'));
  assert.equal(fake.data.mime, 'application/octet-stream');

  const list = (await api.get('/api/patients/' + patient.id + '/documents')).data;
  assert.deepEqual(list.map(item => item.name).sort(), ['Befund März.pdf', 'falsch.png', 'notiz.html']);

  const shown = await api.get('/api/documents/' + added.data.id);
  assert.equal(shown.headers.get('content-type'), 'application/pdf');
  assert.match(shown.headers.get('content-disposition'), /^inline; .*filename\*=UTF-8''Befund%20M%C3%A4rz\.pdf/);
  assert.deepEqual(Buffer.from(shown.data), pdf);
  const script = await api.get('/api/documents/' + html.data.id);
  assert.equal(script.headers.get('content-type'), 'application/octet-stream');
  assert.match(script.headers.get('content-disposition'), /^attachment;/);

  assert.equal((await upload(api, '/api/patients/' + patient.id + '/documents' + query({name: '../x.pdf'}), pdf)).status, 400);
  assert.equal((await upload(api, '/api/patients/unbekannt/documents' + query({name: 'x.pdf'}), pdf)).status, 404);

  // Mit Dokumenten lässt sich die Akte nicht löschen.
  assert.equal((await api.delete('/api/records/patients/' + patient.id)).status, 409);
  for (const item of list) assert.equal((await api.delete('/api/documents/' + item.id)).status, 200);
  assert.equal((await api.get('/api/patients/' + patient.id + '/documents')).data.length, 0);
  assert.equal((await api.delete('/api/records/patients/' + patient.id)).status, 200);
});

test('Import: Patienten anlegen, Dateien zuordnen, doppelte überspringen, rückgängig', async () => {
  const api = await login();
  const existing = (await api.post('/api/records/patients', {name: 'Berta Bestand'})).data;

  const run = await api.post('/api/imports', {});
  assert.equal(run.status, 201);
  const created = await api.post('/api/imports/' + run.data.id + '/patients', {name: 'Neue Person', birth: '1943-02-17'});
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal(created.data.birth, '1943-02-17');
  for (const [patient, name, bytes] of [[created.data.id, 'Verlauf.docx', Buffer.from('PK word')], [created.data.id, 'Fotos/Knie.png', png], [existing.id, 'Röntgen.pdf', pdf]]) {
    const result = await upload(api, '/api/imports/' + run.data.id + '/documents' + query({patient, name, modified: '2024-11-26'}), bytes);
    assert.equal(result.status, 201, JSON.stringify(result.data));
  }
  // Zweiter Lauf mit denselben Dateien legt nichts doppelt an.
  const again = await api.post('/api/imports', {});
  assert.equal((await upload(api, '/api/imports/' + again.data.id + '/documents' + query({patient: existing.id, name: 'Röntgen.pdf'}), pdf)).data.skipped, true);

  const listed = (await api.get('/api/imports')).data.find(item => item.id === run.data.id);
  assert.equal(listed.documents, 3);
  assert.equal(listed.patients, 1);

  // Rückgängig: Dateien weg, neu angelegter Patient weg, vorhandener bleibt.
  const undone = await api.delete('/api/imports/' + run.data.id);
  assert.equal(undone.status, 200, JSON.stringify(undone.data));
  assert.deepEqual(undone.data, {documents: 3, entries: 0, photos: 0, patients: 1, kept: []});
  assert.equal((await api.get('/api/records/patients/' + created.data.id)).status, 404);
  assert.equal((await api.get('/api/patients/' + existing.id + '/documents')).data.length, 0);
  assert.equal((await api.delete('/api/imports/' + run.data.id)).status, 409);
  assert.equal((await api.post('/api/imports/' + run.data.id + '/patients', {name: 'Noch Jemand'})).status, 409);
});

test('Import: Patient mit inzwischen erfassten Daten bleibt beim Rückgängigmachen', async () => {
  const api = await login();
  const run = await api.post('/api/imports', {});
  const created = (await api.post('/api/imports/' + run.data.id + '/patients', {name: 'Clara Weiter'})).data;
  await upload(api, '/api/imports/' + run.data.id + '/documents' + query({patient: created.id, name: 'a.pdf'}), pdf);
  await api.post('/api/records/findings', {patient: created.id, kind: 'anamnesis', title: 'Anamnese', date: '2026-12-01', notes: 'neu erfasst'});
  const undone = await api.delete('/api/imports/' + run.data.id);
  assert.deepEqual(undone.data, {documents: 1, entries: 0, photos: 0, patients: 0, kept: ['Clara Weiter']});
});

// Minimale Word-Datei (.docx) mit einem Absatz je Zeile.
function docx(lines){
  const escape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const body = lines.map(line => '<w:p><w:r><w:t xml:space="preserve">' + escape(line) + '</w:t></w:r></w:p>').join('');
  return Buffer.from(zipSync({
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/document.xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + body + '</w:body></w:document>')
  }));
}
const verlauf = ['Therapieverlauf Erika Muster', 'Seit 2019 Rückenschmerzen. Schein vom 7.12.2022', '07. 12. 2022', '',
  '22. 02. 2023', 'WTT Nacken, Atemtherapie', '08.03.23', 'Nackenbehandlung w. o.', 'Kräftigung', '1.12.26\t\t60`HB', 'Erstbefundung Hüfte'];

test('Verlauf: Datumsblöcke erkennen', () => {
  const today = '2026-12-13';
  const {preamble, blocks} = historyBlocks(verlauf.join('\n'), today);
  assert.equal(preamble, 'Therapieverlauf Erika Muster\nSeit 2019 Rückenschmerzen. Schein vom 7.12.2022');
  assert.deepEqual(blocks, [
    {date: '2023-02-22', text: 'WTT Nacken, Atemtherapie'},
    {date: '2023-03-08', text: 'Nackenbehandlung w. o.\nKräftigung'},
    {date: '2026-12-01', text: '60`HB\nErstbefundung Hüfte'}
  ]);
  assert.equal(leadingDate('8. März 2023: Kontrolle', today).date, '2023-03-08');
  assert.equal(leadingDate('8. Jänner 2024', today).date, '2024-01-08');
  assert.equal(leadingDate('2024-05-02 Befund', today).rest, 'Befund');
  assert.equal(leadingDate('  - 3.4.2024 – Übungen', today).rest, 'Übungen');
  assert.equal(leadingDate('17.2.98', today).date, '1998-02-17');
  assert.equal(leadingDate('17.2.43', today), null);
  assert.equal(leadingDate('31.02.2024', today), null);
  assert.equal(leadingDate('1.1.2027 geplant', today), null);
  assert.equal(leadingDate('1.2.3 Gliederung', today), null);
  assert.equal(leadingDate('10x 45 Minuten', today), null);
  assert.equal(leadingDate('Schein vom 7.12.2022', today), null);

  const entries = historyEntries(verlauf.join('\n'), {name: 'Patient/Therapieverlauf.docx', modified: '2026-12-10', today});
  assert.deepEqual(entries.map(entry => [entry.date, entry.title]), [
    ['2023-02-22', 'Vorgeschichte aus „Therapieverlauf“'], ['2023-02-22', 'Verlauf aus „Therapieverlauf“'],
    ['2023-03-08', 'Verlauf aus „Therapieverlauf“'], ['2026-12-01', 'Verlauf aus „Therapieverlauf“']]);
  assert.deepEqual(historyEntries('Nur Text\nohne Datum', {name: 'Notiz.txt', modified: '2025-05-05', today}),
    [{date: '2025-05-05', title: 'Verlauf aus „Notiz“', notes: 'Nur Text\nohne Datum'}]);
  assert.deepEqual(historyEntries('   ', {name: 'Leer.txt', today}), []);
  const long = Array.from({length: 30}, (_, index) => 'Absatz ' + index + ' ' + 'x'.repeat(990)).join('\n');
  const parts = splitText(long);
  assert.equal(parts.length, 2);
  assert.ok(parts.every(part => part.length <= 20000));
  assert.equal(parts.join('\n'), long);
});

test('Verlauf: Text aus Word, OpenDocument, RTF und Textdateien', async () => {
  assert.match(await extractText('a.docx', docx(['Erste Zeile', '22.02.2023', 'Zweite'])), /Erste Zeile\s+22\.02\.2023\s+Zweite/);
  const odt = Buffer.from(zipSync({'content.xml': strToU8('<office:document-content xmlns:office="o" xmlns:text="t"><office:body><office:text><text:h>Verlauf</text:h><text:p>3.4.2024<text:tab/>Übungen &amp; Dehnung</text:p></office:text></office:body></office:document-content>')}));
  assert.equal(await extractText('b.odt', odt), 'Verlauf\n3.4.2024\tÜbungen & Dehnung');
  assert.equal(await extractText('c.rtf', Buffer.from('{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}\\f0 5.5.2024\\par Kr\\\'e4ftigung}')), '5.5.2024\nKräftigung');
  assert.equal(await extractText('d.txt', Buffer.from('M\xfcde', 'latin1')), 'Müde');
  assert.equal(await extractText('e.pdf', pdf), null);
});

test('Import: Fotos zu den Sitzungsfotos, Verlauf aus Textdokumenten, rückgängig', async () => {
  const api = await login();
  const run = (await api.post('/api/imports', {})).data;
  const patient = (await api.post('/api/imports/' + run.id + '/patients', {name: 'Erika Muster'})).data;
  const send = (name, bytes, extra = {}) => upload(api, '/api/imports/' + run.id + '/documents' + query({patient: patient.id, name, modified: '2026-12-10', ...extra}), bytes);

  const text = await send('Therapieverlauf.docx', docx(verlauf), {history: '1'});
  assert.equal(text.status, 201, JSON.stringify(text.data));
  assert.deepEqual([text.data.kind, text.data.entries, text.data.history], ['document', 4, 'read']);
  // Ohne die Option wird nichts gelesen.
  const plain = await send('Notiz.txt', Buffer.from('12.12.2026 nur abgelegt'));
  assert.deepEqual([plain.data.kind, plain.data.entries, plain.data.history], ['document', 0, undefined]);

  const photo = await sharp({create: {width: 60, height: 40, channels: 3, background: '#c84'}}).withExif({IFD0: {DateTime: '2023:03:08 10:11:12'}}).jpeg().toBuffer();
  const stored = await send('Fotos/Knie.jpg', photo);
  assert.deepEqual([stored.status, stored.data.kind, stored.data.date], [201, 'photo', '2023-03-08']);
  assert.equal((await send('Fotos/Knie-Kopie.jpg', photo)).data.skipped, true);
  const undated = await send('Schulter.png', await sharp({create: {width: 20, height: 20, channels: 4, background: '#00000000'}}).png().toBuffer());
  assert.equal(undated.data.date, '2026-12-10');
  // Kein lesbares Bild: bleibt ein Dokument.
  assert.equal((await send('kaputt.jpg', Buffer.from('kein Bild'))).data.kind, 'document');

  const data = (await api.get('/api/data')).data;
  const notes = data.findings.filter(item => item.patient === patient.id);
  assert.ok(notes.every(item => item.kind === 'note'));
  assert.deepEqual(notes.map(item => item.date).sort(), ['2023-02-22', '2023-02-22', '2023-03-08', '2026-12-01']);
  const march = notes.find(item => item.date === '2023-03-08');
  assert.equal(march.notes, 'Nackenbehandlung w. o.\nKräftigung');
  const photos = data.sessionPhotos.filter(item => [stored.data.id, undated.data.id].includes(item.id));
  assert.equal(photos.length, 2);
  assert.ok(photos.every(item => item.mime === 'image/jpeg'));
  assert.equal(photos.find(item => item.id === stored.data.id).entry, march.id);
  const standalone = photos.find(item => item.id === undated.data.id);
  assert.deepEqual([standalone.type, standalone.entry, standalone.date], ['patients', patient.id, '2026-12-10']);
  // Gespeichert ohne Metadaten (keine EXIF-Daten, also auch kein Standort).
  const image = await fetch(server.base + '/api/session-photos/' + stored.data.id, {headers: {Cookie: api.cookie()}});
  assert.equal((await sharp(Buffer.from(await image.arrayBuffer())).metadata()).exif, undefined);
  // Verlaufsnotizen sind keine Sitzungen und tauchen nicht in der Abrechnung auf.
  const unbilled = (await api.get('/api/billing/unbilled')).data;
  assert.ok(!JSON.stringify(unbilled).includes(patient.id));
  // Eine Verlaufsnotiz lässt sich bearbeiten und bleibt eine.
  const edited = await api.post('/api/records/findings', {...march, notes: 'korrigiert'});
  assert.equal(edited.status, 200, JSON.stringify(edited.data));
  assert.equal(edited.data.kind, 'note');

  const listed = (await api.get('/api/imports')).data.find(item => item.id === run.id);
  assert.deepEqual([listed.documents, listed.photos, listed.entries], [3, 2, 4]);
  const undone = await api.delete('/api/imports/' + run.id);
  assert.deepEqual(undone.data, {documents: 3, entries: 4, photos: 2, patients: 1, kept: []});
  const after = (await api.get('/api/data')).data;
  assert.ok(!after.findings.some(item => item.patient === patient.id));
  assert.ok(!after.sessionPhotos.some(item => photos.some(photo => photo.id === item.id)));
});

test('Reiner Fotoimport erzeugt auch mit Verlaufsextraktion keine Notiz und lässt sich getrennt rückgängig machen', async () => {
  const api = await login();
  const first = (await api.post('/api/imports')).data.id;
  const patient = (await api.post('/api/imports/' + first + '/patients', {name:'Anna Foto'})).data.id;
  const second = (await api.post('/api/imports')).data.id;
  const photo = async (run, background) => {
    const bytes = await sharp({create:{width:12,height:12,channels:3,background}}).png().toBuffer();
    const path = '/api/imports/' + run + '/documents' + query({patient, name:'Bild.png', history:'1', modified:'2024-07-12'});
    const result = await upload(api, path, bytes);
    assert.equal(result.status, 201);
    return result.data.id;
  };
  const one = await photo(first, '#fff');
  const two = await photo(second, '#333');
  const data = (await api.get('/api/data')).data;
  assert.ok(!data.findings.some(item => item.patient === patient));
  assert.equal(data.sessionPhotos.filter(item => item.entry === patient && item.date === '2024-07-12').length, 2);
  assert.equal((await api.delete('/api/records/patients/' + patient)).status, 409);

  const undo = await api.delete('/api/imports/' + first);
  assert.deepEqual(undo.data, {documents:0, entries:0, photos:1, patients:0, kept:['Anna Foto']});
  assert.equal((await api.get('/api/session-photos/' + one)).status, 404);
  assert.equal((await api.get('/api/session-photos/' + two)).status, 200);
  assert.equal((await api.delete('/api/session-photos/' + two)).status, 200);
  assert.equal((await api.delete('/api/records/patients/' + patient)).status, 200);
});

test('Vorschau: Server wandelt um, was der Browser nicht kann', async () => {
  const api = await login();
  const patient = (await api.post('/api/records/patients', {name: 'Vera Vorschau'})).data;
  const add = async (name, bytes) => (await upload(api, '/api/patients/' + patient.id + '/documents' + query({name}), bytes)).data;
  const preview = id => fetch(server.base + '/api/documents/' + id + '/preview', {headers: {Cookie: api.cookie()}});

  const tiff = await add('Scan.tiff', await sharp({create: {width: 40, height: 30, channels: 3, background: '#7a5'}}).tiff().toBuffer());
  let response = await preview(tiff.id);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.match(response.headers.get('content-disposition'), /^attachment/);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(await sharp(Buffer.from(await response.arrayBuffer())).metadata().then(({width, height}) => ({width, height})), {width: 40, height: 30});

  const unknown = await add('Messung.xyz', Buffer.from([0, 1, 2, 3, 255, 0, 7]));
  response = await preview(unknown.id);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {preview: false, reason: 'Für diesen Dateityp gibt es keine Vorschau.'});

  const log = await add('Protokoll.log', Buffer.from('Gerät: Laufband\nDauer: 20 min\n'));
  response = await preview(log.id);
  assert.match(response.headers.get('content-type'), /^text\/plain/);
  assert.equal(await response.text(), 'Gerät: Laufband\nDauer: 20 min\n');

  assert.equal((await api.delete('/api/documents/' + log.id)).status, 200);
  assert.equal((await preview(log.id)).status, 404);
});

test('Vorschau ohne LibreOffice: alte Word-Dateien als Text, Office-Formate nicht als Rohtext', async () => {
  const none = {office: async () => null, mac: false};
  assert.equal(await makePreview('Brief.rtf', Buffer.from('{\\rtf1 Hallo}'), none), null);
  assert.equal(await makePreview('Kaputt.doc', Buffer.from('kein Word'), none), null);
  assert.equal((await makePreview('Notiz.md', Buffer.from('# Hallo'), none)).type, 'text/plain');
  assert.equal(looksLikeText(Buffer.from('Grüße\r\n\tTab')), true);
  assert.equal(looksLikeText(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0])), false);
});

test('Berechtigungen: Dokumente klinisch, Import nur Praxisleitung', async () => {
  const owner = await login();
  const patient = (await owner.post('/api/records/patients', {name: 'Rolf Rechte'})).data;
  const doc = (await upload(owner, '/api/patients/' + patient.id + '/documents' + query({name: 'r.pdf'}), pdf)).data;
  for (const [username, role] of [['therapie', 'therapist'], ['buero', 'office']]) {
    const created = await owner.post('/api/users', {username, displayName: username, role, password: 'vorlaeufig-123456'});
    assert.equal(created.status, 201, JSON.stringify(created.data));
  }
  const signIn = async username => {
    const api = await login(username, 'vorlaeufig-123456');
    assert.equal((await api.post('/api/account/password', {current: 'vorlaeufig-123456', next: 'eigenes-passwort-' + username})).status, 200);
    return api;
  };
  const therapist = await signIn('therapie');
  const office = await signIn('buero');
  assert.equal((await therapist.get('/api/documents/' + doc.id)).status, 200);
  assert.equal((await therapist.get('/api/patients/' + patient.id + '/documents')).status, 200);
  assert.equal((await therapist.post('/api/imports', {})).status, 403);
  assert.equal((await office.get('/api/documents/' + doc.id)).status, 403);
  assert.equal((await office.get('/api/documents/' + doc.id + '/preview')).status, 403);
  assert.equal((await office.get('/api/patients/' + patient.id + '/documents')).status, 403);
  assert.equal((await office.get('/api/imports')).status, 403);
});

test('Verschlüsselung: Name, Prüfsumme und Inhalt liegen verschlüsselt', async () => {
  const api = await login();
  const patient = (await api.post('/api/records/patients', {name: 'Vera Verschluss'})).data;
  const before = (await upload(api, '/api/patients/' + patient.id + '/documents' + query({name: 'vorher-geheim.pdf'}), pdf)).data;
  assert.equal((await api.post('/api/encryption', {mode: 'aead', password})).status, 200);
  for (let i = 0; i < 100 && (await api.get('/api/encryption')).data.switching; i++) await new Promise(resolve => setTimeout(resolve, 50));
  const after = (await upload(api, '/api/patients/' + patient.id + '/documents' + query({name: 'nachher-geheim.png'}), png)).data;
  assert.equal((await upload(api, '/api/patients/' + patient.id + '/documents' + query({name: 'doppelt.pdf'}), pdf)).data.skipped, true);
  const db = sqlite();
  try {
    for (const row of db.prepare('SELECT name,sha256,bytes FROM patient_documents WHERE patient=?').all(patient.id)) {
      for (const value of [row.name, row.sha256, row.bytes]) {
        const text = Buffer.from(value).toString('latin1');
        assert.ok(!text.includes('geheim') && !text.includes('%PDF') && !/^[0-9a-f]{64}$/.test(text), 'Klartext in der Datenbank');
      }
    }
  } finally { db.close(); }
  assert.deepEqual(Buffer.from((await api.get('/api/documents/' + before.id)).data), pdf);
  assert.deepEqual(Buffer.from((await api.get('/api/documents/' + after.id)).data), png);
  assert.deepEqual((await api.get('/api/patients/' + patient.id + '/documents')).data.map(item => item.name).sort(), ['nachher-geheim.png', 'vorher-geheim.pdf']);
});
