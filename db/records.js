// Patienten, Termine, Verlaufseinträge und Rechnungen.
// Jeder Datensatz hat eine Revision, die bei jeder Änderung um eins steigt.
import {entities,positionFields,fromRow,readFields,writeFields,legacyFields} from './entities.js';
import {savepoint} from './transaction.js';
import {openRow,sealValue,isSensitive} from './fields.js';

export class RevisionConflictError extends Error{
  constructor(){
    super('Der Eintrag wurde zwischenzeitlich geändert. Bitte lade die Seite neu und versuche es erneut.');
    this.status=409;
  }
}

function entityFor(type){
  const entity=entities[type];
  if(!entity)throw Error('Unbekannter Datensatztyp: '+type);
  return entity;
}

// Verschlüsselt die sensiblen unter den angegebenen Spalten.
function sealColumns(db,table,key,columns,values){
  return values.map((value,index)=>isSensitive(table,columns[index])?sealValue(db,table,columns[index],key,value):value);
}

function attachInvoiceChildren(db,invoices){
  if(!invoices.length)return invoices;
  const byId=new Map(invoices.map(invoice=>[invoice.id,invoice]));
  for(const invoice of invoices)invoice.sessionIds=[];
  const single=invoices.length===1;
  const where=single?' WHERE invoice=?':'';
  const args=single?[invoices[0].id]:[];
  for(const row of db.prepare('SELECT invoice,session FROM invoice_sessions'+where+' ORDER BY invoice,position').all(...args)){
    byId.get(row.invoice)?.sessionIds.push(row.session);
  }
  for(const row of db.prepare('SELECT * FROM invoice_positions'+where+' ORDER BY invoice,position').all(...args)){
    const invoice=byId.get(row.invoice);
    if(!invoice)continue;
    (invoice.positions??=[]).push(readFields(positionFields,openRow(db,'invoice_positions',row)));
  }
  return invoices;
}

function writeInvoiceChildren(db,invoice){
  db.prepare('DELETE FROM invoice_sessions WHERE invoice=?').run(invoice.id);
  db.prepare('DELETE FROM invoice_positions WHERE invoice=?').run(invoice.id);
  const session=db.prepare('INSERT INTO invoice_sessions (invoice,position,session) VALUES (?,?,?)');
  (invoice.sessionIds||[]).forEach((id,index)=>session.run(invoice.id,index,String(id)));
  const position=db.prepare(`INSERT INTO invoice_positions (invoice,position,${positionFields.map(([,column])=>column).join(',')})
    VALUES (?,?,${positionFields.map(()=>'?').join(',')})`);
  (invoice.positions||[]).forEach((unit,index)=>position.run(invoice.id,index,
    ...sealColumns(db,'invoice_positions',[invoice.id,index],positionFields.map(([,column])=>column),writeFields(positionFields,unit))));
}

// Versandauftrag für die SMS-Erinnerung eines Termins anlegen oder entfernen.
// Er enthält die Rufnummer im Klartext, damit der Versand ohne entsperrte
// Praxis läuft. Nach einem Versandversuch (shipments) entsteht keiner mehr.
const validPhone=/^\+[1-9]\d{6,14}$/;
function syncSmsJob(db,appointment,patient){
  const wanted=appointment.sms&&!appointment.cancelled&&patient?.sms&&validPhone.test(patient.phone||'')&&
    !db.prepare('SELECT 1 FROM shipments WHERE appointment=?').get(appointment.id);
  if(wanted)db.prepare('INSERT INTO sms_jobs VALUES (?,?) ON CONFLICT(appointment) DO UPDATE SET phone=excluded.phone').run(appointment.id,patient.phone);
  else db.prepare('DELETE FROM sms_jobs WHERE appointment=?').run(appointment.id);
}

export const records={
  all(db,type){
    const entity=entityFor(type);
    const rows=db.prepare(`SELECT * FROM ${entity.table} ORDER BY id`).all().map(row=>fromRow(entity,openRow(db,entity.table,row)));
    return type==='invoices'?attachInvoiceChildren(db,rows):rows;
  },
  get(db,type,id){
    const entity=entityFor(type);
    const row=db.prepare(`SELECT * FROM ${entity.table} WHERE id=?`).get(id);
    if(!row)return null;
    const object=fromRow(entity,openRow(db,entity.table,row));
    return type==='invoices'?attachInvoiceChildren(db,[object])[0]:object;
  },
  exists(db,type,id){
    return Boolean(db.prepare(`SELECT 1 FROM ${entityFor(type).table} WHERE id=?`).get(id));
  },
  // Speichert einen Datensatz und setzt data.revision auf die neue Revision.
  // Mit expectedRevision wird nur gespeichert, wenn der Datensatz seitdem
  // nicht geändert wurde; sonst RevisionConflictError.
  save(db,type,data,{expectedRevision}={}){
    const entity=entityFor(type);
    const columns=entity.fields.map(([,column])=>column);
    return savepoint(db,()=>{
      const current=db.prepare(`SELECT revision${type==='patients'?',number':''} FROM ${entity.table} WHERE id=?`).get(data.id);
      if(expectedRevision!==undefined&&current?.revision!==expectedRevision)throw new RevisionConflictError();
      // Patientennummer: beim Anlegen die nächste freie, danach unverändert.
      if(type==='patients')data.number=current?.number??db.prepare('SELECT COALESCE(MAX(number),0)+1 AS next FROM patients').get().next;
      const values=sealColumns(db,entity.table,[data.id],[...columns,'legacy'],[...writeFields(entity.fields,data),legacyFields(entity,data)]);
      if(current){
        db.prepare(`UPDATE ${entity.table} SET ${columns.map(column=>column+'=?').join(',')},legacy=?,revision=revision+1 WHERE id=?`)
          .run(...values,data.id);
        data.revision=current.revision+1;
      }else{
        db.prepare(`INSERT INTO ${entity.table} (id,${columns.join(',')},legacy,revision) VALUES (?,${columns.map(()=>'?').join(',')},?,1)`)
          .run(data.id,...values);
        data.revision=1;
      }
      if(type==='invoices')writeInvoiceChildren(db,data);
      if(type==='appointments')syncSmsJob(db,data,records.get(db,'patients',data.patient));
      if(type==='patients'){
        for(const appointment of db.prepare('SELECT id,sms,cancelled FROM appointments WHERE patient=?').all(data.id)){
          syncSmsJob(db,{id:appointment.id,sms:appointment.sms===1,cancelled:appointment.cancelled===1},data);
        }
      }
      return data;
    });
  },
  // Auch separat importierte Fotos schützen eine Akte vor dem Löschen.
  patientHasHistory(db,patient){
    return Boolean(db.prepare(`SELECT 1 FROM findings WHERE patient=?
      UNION ALL SELECT 1 FROM invoices WHERE patient=?
      UNION ALL SELECT 1 FROM patient_documents WHERE patient=?
      UNION ALL SELECT 1 FROM prescriptions WHERE patient=?
      UNION ALL SELECT 1 FROM session_photos WHERE type='patients' AND entry=? LIMIT 1`).get(patient,patient,patient,patient,patient));
  },
  // Löscht einen Datensatz samt abhängiger Daten. Abhängige Tabellen mit
  // Fremdschlüssel werden von SQLite mitgelöscht (ON DELETE CASCADE).
  // Die fachlichen Prüfungen erfolgen vorher in der Route.
  remove(db,type,id){
    const entity=entityFor(type);
    savepoint(db,()=>{
      if(type==='patients'){
        // Fotos zu Terminen hängen nur über (type,entry) am Termin.
        db.prepare(`DELETE FROM session_photos WHERE type='appointments' AND entry IN (SELECT id FROM appointments WHERE patient=?)`).run(id);
        // Tabelle aus einer frühen Version, die nicht in jeder Datenbank existiert.
        if(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='anamnesis_templates'").get()){
          db.prepare('DELETE FROM anamnesis_templates WHERE patient=?').run(id);
        }
      }
      if(['appointments','findings','patients'].includes(type))db.prepare('DELETE FROM session_photos WHERE type=? AND entry=?').run(type,id);
      if(type==='invoices')db.prepare('DELETE FROM bank_prepayments WHERE invoice=?').run(id);
      db.prepare(`DELETE FROM ${entity.table} WHERE id=?`).run(id);
    });
  }
};
