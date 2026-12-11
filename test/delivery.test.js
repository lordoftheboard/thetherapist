import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes, createHash, randomUUID} from 'node:crypto';
import {tenantPool, records} from '../db/tenant.js';
import {openRegistry} from '../db/registry.js';
import {downloads} from '../db/delivery.js';
import {pruneDownloads} from '../invoice-delivery.js';
import {newPdfPassword} from '../crypto/pdf.js';
import {tempDir, cleanup} from './helpers.js';

test('Kennwörter für Rechnungs-PDFs haben 80 Bit und keine verwechselbaren Zeichen', () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const password = newPdfPassword();
    assert.match(password, /^[a-km-np-z2-9]{4}(?:-[a-km-np-z2-9]{4}){3}$/);
    seen.add(password);
  }
  assert.equal(seen.size, 200);
});

test('Download-Links: Ablauf, Abrufgrenze, falscher Token und Aufräumen', () => {
  const dir = tempDir();
  try {
    const registry = openRegistry(dir);
    registry.accounts.create({id: 'praxis', slug: 'praxis', name: 'Praxis', owner: {username: 'chefin', displayName: 'Chefin'}});
    const database = tenantPool(dir);
    const db = database('praxis');
    const patient = records.save(db, 'patients', {id: randomUUID(), name: 'Erika Muster'});
    const invoice = records.save(db, 'invoices', {id: randomUUID(), patient: patient.id, title: 'Therapie', date: '2026-01-02', status: 'Offen', number: 'RE-2026-0001', amount: 80});
    const token = randomBytes(32).toString('base64url');
    const id = createHash('sha256').update(token).digest('hex');
    const now = Date.now();
    const pdf = Buffer.from('%PDF-1.7 Rechnung');
    downloads.add(db, {id, token, invoice: invoice.id, filename: 'RE-2026-0001.pdf', pdf, protected: true, expires: now + 1000, maxDownloads: 2});
    registry.downloadTokens.create(id, 'praxis', now + 1000);

    // Die Datei liegt nur verschlüsselt in der Datenbank.
    const stored = db.prepare('SELECT pdf FROM downloads WHERE id=?').get(id).pdf;
    assert.ok(!Buffer.from(stored).includes('Rechnung'));
    assert.throws(() => downloads.take(db, id, randomBytes(32).toString('base64url'), now));
    assert.equal(downloads.info(db, id, now).remaining, 1, 'der fehlgeschlagene Versuch zählt als Abruf');
    assert.deepEqual(Buffer.from(downloads.take(db, id, token, now).bytes), pdf);
    assert.equal(downloads.take(db, id, token, now), null);

    const second = randomBytes(32).toString('base64url');
    const secondId = createHash('sha256').update(second).digest('hex');
    downloads.add(db, {id: secondId, token: second, invoice: invoice.id, filename: 'x.pdf', pdf, protected: false, expires: now + 1000, maxDownloads: 5});
    registry.downloadTokens.create(secondId, 'praxis', now + 1000);
    assert.equal(registry.downloadTokens.tenant(secondId, now), 'praxis');
    assert.equal(registry.downloadTokens.tenant(secondId, now + 1000), undefined);
    assert.equal(downloads.info(db, secondId, now + 1000), null);
    assert.equal(downloads.take(db, secondId, second, now + 1000), null);
    assert.equal(downloads.forInvoice(db, invoice.id).length, 2);

    pruneDownloads({registry, database}, now + 1000);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM downloads').get().n, 0);
    assert.equal(registry.db.prepare('SELECT COUNT(*) AS n FROM download_tokens').get().n, 0);
  } finally { cleanup(dir); }
});
