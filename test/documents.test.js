import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdirSync} from 'node:fs';
import {join} from 'node:path';
import {startServer, client, createPractice, tempDir, cleanup} from './helpers.js';
import sharp from 'sharp';
import {parseFolderName, matchPatients, nameKey, skipReason} from '../patient-import.js';
import {makePreview, looksLikeText} from '../document-preview.js';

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
  assert.deepEqual(undone.data, {documents: 3, patients: 1, kept: []});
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
  assert.deepEqual(undone.data, {documents: 1, patients: 0, kept: ['Clara Weiter']});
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
