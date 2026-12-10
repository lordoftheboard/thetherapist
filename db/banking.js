// Praxiskonten, importierte Buchungen und manuelle Zuordnungen zu Patienten.

export const bankAccounts={
  list:db=>db.prepare('SELECT * FROM bank_accounts ORDER BY label').all(),
  labels:db=>new Map(db.prepare('SELECT id,label FROM bank_accounts').all().map(row=>[row.id,row.label])),
  get:(db,id)=>db.prepare('SELECT * FROM bank_accounts WHERE id=?').get(id),
  hasBookings:(db,id)=>Boolean(db.prepare('SELECT 1 FROM bank_bookings WHERE account=? LIMIT 1').get(id)),
  ibanTaken:(db,iban,exceptId='')=>Boolean(db.prepare('SELECT 1 FROM bank_accounts WHERE iban=? AND id<>?').get(iban,exceptId)),
  put:(db,{id,label,bank,iban})=>db.prepare('INSERT INTO bank_accounts VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET label=excluded.label, bank=excluded.bank, iban=excluded.iban').run(id,label,bank,iban)
};

const key='account=? AND fingerprint=? AND occurrence=?';

export const bankBookings={
  // Alle Buchungen mit gegebenenfalls manueller Zuordnung, chronologisch.
  withAssignments:db=>db.prepare(`SELECT b.account,b.fingerprint,b.occurrence,b.body,
    a.account IS NOT NULL AS overridden,a.patient
    FROM bank_bookings b LEFT JOIN bank_patient_assignments a USING(account,fingerprint,occurrence)
    ORDER BY b.date,b.rowid`).all().map(({body,...row})=>({...row,booking:JSON.parse(body)})),
  get(db,account,fingerprint,occurrence){
    const row=db.prepare('SELECT body FROM bank_bookings WHERE '+key).get(account,fingerprint,occurrence);
    return row?JSON.parse(row.body):null;
  },
  // Importiert eine Buchung; true, wenn sie neu ist. Bei einer schon
  // vorhandenen Buchung werden fehlende Originalzellen nachgetragen.
  importBooking(db,account,fingerprint,occurrence,date,booking,sourceCells){
    const inserted=db.prepare('INSERT OR IGNORE INTO bank_bookings VALUES (?,?,?,?,?)')
      .run(account,fingerprint,occurrence,date,JSON.stringify(booking)).changes>0;
    if(!inserted){
      db.prepare(`UPDATE bank_bookings SET body=json_set(body,'$.sourceCells',json(?))
        WHERE ${key} AND json_type(body,'$.sourceCells') IS NULL`).run(JSON.stringify(sourceCells),account,fingerprint,occurrence);
    }
    return inserted;
  },
  // Löscht nur Zahlungseingänge (positive Beträge); false, wenn nichts gelöscht wurde.
  removeReceipt:(db,account,fingerprint,occurrence)=>db.prepare(`DELETE FROM bank_bookings WHERE ${key}
    AND json_extract(body,'$.cents')>0`).run(account,fingerprint,occurrence).changes>0
};

export const bankAssignments={
  // patient null bedeutet: bewusst keinem Patienten zugeordnet.
  set:(db,account,fingerprint,occurrence,patient)=>db.prepare(`INSERT INTO bank_patient_assignments VALUES (?,?,?,?)
    ON CONFLICT(account,fingerprint,occurrence) DO UPDATE SET patient=excluded.patient`).run(account,fingerprint,occurrence,patient),
  clear:(db,account,fingerprint,occurrence)=>db.prepare('DELETE FROM bank_patient_assignments WHERE '+key).run(account,fingerprint,occurrence)
};
