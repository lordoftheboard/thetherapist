// Zugriff auf die Praxisdatenbanken: eine SQLite-Datei je Praxis unter DATA_DIR.
// Die Funktionen erhalten die geöffnete Datenbank der Praxis als erstes Argument.
// Fachspezifische Tabellen liegen in eigenen Dateien in diesem Verzeichnis
// (records.js, banking.js, billing.js, mail.js, questionnaires.js).
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {migrate} from './migrate.js';
import {tenantMigrations} from './tenant-migrations.js';
import {openRow,openValue,sealValue} from './fields.js';

export function tenantPool(dataDir){
  const pool=new Map();
  return function open(id){
    if(!pool.has(id)){
      const db=new DatabaseSync(join(dataDir,id+'.sqlite'));
      // Praxis-ID: Teil des Verschlüsselungskontexts und Schlüssel des Tresors.
      db.tenant=id;
      db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
      migrate(db,tenantMigrations,id+'.sqlite');
      pool.set(id,db);
    }
    return pool.get(id);
  };
}

export {records,RevisionConflictError} from './records.js';

export const settings={
  get:(db,key)=>db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value,
  set:(db,key,value)=>db.prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run(key,value),
  delete:(db,key)=>db.prepare('DELETE FROM settings WHERE key=?').run(key)
};

// Geheimnisse wie OAuth-Tokens, verschlüsselt wie Patientendaten.
export const secrets={
  has:(db,name)=>Boolean(db.prepare('SELECT 1 FROM secrets WHERE name=?').get(name)),
  get:(db,name)=>openRow(db,'secrets',db.prepare('SELECT name,value FROM secrets WHERE name=?').get(name))?.value,
  set:(db,name,value)=>db.prepare('INSERT OR REPLACE INTO secrets VALUES (?,?)').run(name,sealValue(db,'secrets','value',[name],value)),
  delete:(db,name)=>db.prepare('DELETE FROM secrets WHERE name=?').run(name)
};

export const patientPhotos={
  patients:db=>new Set(db.prepare('SELECT patient FROM photos').all().map(row=>row.patient)),
  get:(db,patient)=>openRow(db,'photos',db.prepare('SELECT mime,bytes FROM photos WHERE patient=?').get(patient),[patient]),
  put:(db,patient,{mime,bytes})=>db.prepare('INSERT OR REPLACE INTO photos VALUES (?,?,?)').run(patient,mime,sealValue(db,'photos','bytes',[patient],bytes)),
  delete:(db,patient)=>db.prepare('DELETE FROM photos WHERE patient=?').run(patient)
};

export const sessionPhotos={
  list:db=>db.prepare('SELECT p.id,p.type,p.entry,p.mime,p.date,a.label FROM session_photos p LEFT JOIN questionnaire_attachments a ON a.photo=p.id ORDER BY p.rowid DESC').all(),
  get:(db,id)=>openRow(db,'session_photos',db.prepare('SELECT p.type,p.mime,p.bytes,a.label FROM session_photos p LEFT JOIN questionnaire_attachments a ON a.photo=p.id WHERE p.id=?').get(id),[id]),
  add:(db,{id,type,entry,mime,bytes,date=null})=>db.prepare('INSERT INTO session_photos (id,type,entry,mime,bytes,date) VALUES (?,?,?,?,?,?)')
    .run(id,type,entry,mime,sealValue(db,'session_photos','bytes',[id],bytes),date),
  delete:(db,id)=>db.prepare('DELETE FROM session_photos WHERE id=?').run(id).changes>0
};

export const anamnesisScans={
  list:db=>db.prepare('SELECT s.photo AS id,p.entry,s.status,s.text FROM anamnesis_scans s JOIN session_photos p ON p.id=s.photo ORDER BY p.rowid').all()
    .map(row=>({...row,text:openValue(db,'anamnesis_scans','text',[row.id],row.text)})),
  add(db,{id,entry,mime,bytes,status}){
    db.exec('BEGIN');
    try{
      sessionPhotos.add(db,{id,type:'findings',entry,mime,bytes});
      db.prepare('INSERT INTO anamnesis_scans VALUES (?,?,?)').run(id,status,sealValue(db,'anamnesis_scans','text',[id],''));
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
  },
  get:(db,id)=>openRow(db,'session_photos',db.prepare('SELECT s.status,p.bytes FROM anamnesis_scans s JOIN session_photos p ON p.id=s.photo WHERE s.photo=?').get(id),[id]),
  // Ein bereits erkannter oder korrigierter Text wird nicht überschrieben.
  recognized:(db,id,status,text)=>db.prepare("UPDATE anamnesis_scans SET status=?,text=? WHERE photo=? AND status NOT IN ('corrected','recognized')").run(status,sealValue(db,'anamnesis_scans','text',[id],text),id),
  correct:(db,id,text)=>db.prepare("UPDATE anamnesis_scans SET text=?,status='corrected' WHERE photo=?").run(sealValue(db,'anamnesis_scans','text',[id],text),id).changes>0
};

export const shipments={
  statusByAppointment:db=>new Map(db.prepare('SELECT * FROM shipments').all().map(row=>[row.appointment,row.status])),
  // Reserviert den Versand für einen Termin; false, wenn schon versucht.
  claim:(db,appointment)=>db.prepare("INSERT OR IGNORE INTO shipments VALUES (?,'Wird gesendet')").run(appointment).changes>0,
  setStatus:(db,appointment,status)=>db.prepare('UPDATE shipments SET status=? WHERE appointment=?').run(status,appointment)
};

// Versandaufträge für SMS-Erinnerungen; lesbar ohne entsperrte Praxis.
export const smsJobs={
  due:db=>db.prepare('SELECT j.appointment,j.phone,a.date,a.time FROM sms_jobs j JOIN appointments a ON a.id=j.appointment ORDER BY a.date,a.time').all(),
  delete:(db,appointment)=>db.prepare('DELETE FROM sms_jobs WHERE appointment=?').run(appointment)
};
