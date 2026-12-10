// Praxiskonten, importierte Buchungen und manuelle Zuordnungen zu Patienten.
import {encryptionState,openValue,sealValue,LockedError} from './fields.js';
import {vault} from '../crypto/vault.js';
import {searchToken} from '../crypto/keys.js';
import {createHash} from 'node:crypto';

// SHA-256 über die festen Angaben einer Buchung; erkennt doppelte Importe.
export function bookingFingerprint({date,cents,currency,purpose,ibans,name,external}){
  const stable=external?['bank-id',external]:[date,cents,currency,purpose.replace(/\s+/g,' ').toUpperCase(),ibans,name.replace(/\s+/g,' ').toUpperCase()];
  return createHash('sha256').update(JSON.stringify(stable)).digest('hex');
}

export const bankAccounts={
  list:db=>db.prepare('SELECT * FROM bank_accounts ORDER BY label').all(),
  labels:db=>new Map(db.prepare('SELECT id,label FROM bank_accounts').all().map(row=>[row.id,row.label])),
  get:(db,id)=>db.prepare('SELECT * FROM bank_accounts WHERE id=?').get(id),
  hasBookings:(db,id)=>Boolean(db.prepare('SELECT 1 FROM bank_bookings WHERE account=? LIMIT 1').get(id)),
  ibanTaken:(db,iban,exceptId='')=>Boolean(db.prepare('SELECT 1 FROM bank_accounts WHERE iban=? AND id<>?').get(iban,exceptId)),
  put:(db,{id,label,bank,iban})=>db.prepare('INSERT INTO bank_accounts VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET label=excluded.label, bank=excluded.bank, iban=excluded.iban').run(id,label,bank,iban)
};

const key='account=? AND fingerprint=? AND occurrence=?';
const openBody=(db,account,fingerprint,occurrence,body)=>JSON.parse(openValue(db,'bank_bookings','body',[account,fingerprint,occurrence],body));
const sealBody=(db,account,fingerprint,occurrence,booking)=>sealValue(db,'bank_bookings','body',[account,fingerprint,occurrence],JSON.stringify(booking));

// Der Fingerabdruck einer Buchung ist ein SHA-256 über ihre festen Angaben.
// Im Modus aead wird er mit dem Indexschlüssel zu einem HMAC, damit er nicht
// als Prüfwert für vermutete Buchungsinhalte dienen kann.
export function storedFingerprint(db,sha){
  if(encryptionState(db).mode!=='aead')return sha;
  const entry=vault.get(db.tenant);
  if(!entry)throw new LockedError();
  return searchToken(entry.indexKey,sha);
}

export const bankBookings={
  // Alle Buchungen mit gegebenenfalls manueller Zuordnung, chronologisch.
  withAssignments:db=>db.prepare(`SELECT b.account,b.fingerprint,b.occurrence,b.body,
    a.account IS NOT NULL AS overridden,a.patient
    FROM bank_bookings b LEFT JOIN bank_patient_assignments a USING(account,fingerprint,occurrence)
    ORDER BY b.date,b.rowid`).all().map(({body,...row})=>({...row,booking:openBody(db,row.account,row.fingerprint,row.occurrence,body)})),
  get(db,account,fingerprint,occurrence){
    const row=db.prepare('SELECT body FROM bank_bookings WHERE '+key).get(account,fingerprint,occurrence);
    return row?openBody(db,account,fingerprint,occurrence,row.body):null;
  },
  // Importiert eine Buchung; true, wenn sie neu ist. Bei einer schon
  // vorhandenen Buchung werden fehlende Originalzellen nachgetragen.
  importBooking(db,account,fingerprint,occurrence,date,booking,sourceCells){
    const inserted=db.prepare('INSERT OR IGNORE INTO bank_bookings (account,fingerprint,occurrence,date,body,cents) VALUES (?,?,?,?,?,?)')
      .run(account,fingerprint,occurrence,date,sealBody(db,account,fingerprint,occurrence,booking),booking.cents).changes>0;
    if(!inserted){
      const existing=bankBookings.get(db,account,fingerprint,occurrence);
      if(existing&&existing.sourceCells===undefined){
        db.prepare('UPDATE bank_bookings SET body=? WHERE '+key)
          .run(sealBody(db,account,fingerprint,occurrence,{...existing,sourceCells}),account,fingerprint,occurrence);
      }
    }
    return inserted;
  },
  // Löscht nur Zahlungseingänge (positive Beträge); false, wenn nichts gelöscht wurde.
  removeReceipt:(db,account,fingerprint,occurrence)=>db.prepare(`DELETE FROM bank_bookings WHERE ${key}
    AND cents>0`).run(account,fingerprint,occurrence).changes>0
};

export const bankAssignments={
  // patient null bedeutet: bewusst keinem Patienten zugeordnet.
  set:(db,account,fingerprint,occurrence,patient)=>db.prepare(`INSERT INTO bank_patient_assignments VALUES (?,?,?,?)
    ON CONFLICT(account,fingerprint,occurrence) DO UPDATE SET patient=excluded.patient`).run(account,fingerprint,occurrence,patient),
  clear:(db,account,fingerprint,occurrence)=>db.prepare('DELETE FROM bank_patient_assignments WHERE '+key).run(account,fingerprint,occurrence)
};
