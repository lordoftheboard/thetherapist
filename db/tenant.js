// Zugriff auf die Praxisdatenbanken: eine SQLite-Datei je Praxis unter DATA_DIR.
// Die Funktionen erhalten die geöffnete Datenbank der Praxis als erstes Argument.
// Fachmodule mit eigenen Tabellen (Bank, Fragebögen, Tarife, Rechnungen, Mail)
// greifen vorerst noch selbst auf ihre Tabellen zu; sie wandern mit der
// Aufteilung in relationale Tabellen (Phase 2) in diese Schicht.
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {migrate} from './migrate.js';
import {tenantMigrations} from './tenant-migrations.js';

export function tenantPool(dataDir){
  const pool=new Map();
  return function open(id){
    if(!pool.has(id)){
      const db=new DatabaseSync(join(dataDir,id+'.sqlite'));
      db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
      migrate(db,tenantMigrations,id+'.sqlite');
      pool.set(id,db);
    }
    return pool.get(id);
  };
}

const appointmentsOf=`SELECT id FROM records WHERE type='appointments' AND json_extract(body,'$.patient')=?`;

export const records={
  all:(db,type)=>db.prepare('SELECT body FROM records WHERE type=?').all(type).map(row=>JSON.parse(row.body)),
  get:(db,type,id)=>JSON.parse(db.prepare('SELECT body FROM records WHERE type=? AND id=?').get(type,id)?.body||'null'),
  save:(db,type,data)=>db.prepare('INSERT OR REPLACE INTO records VALUES (?,?,?)').run(type,data.id,JSON.stringify(data)),
  // Verlaufseinträge oder Rechnungen verhindern das Löschen einer Akte.
  patientHasHistory:(db,patient)=>Boolean(db.prepare(`SELECT 1 FROM records
    WHERE type IN ('findings','invoices') AND json_extract(body,'$.patient')=? LIMIT 1`).get(patient)),
  // Löscht einen Datensatz samt abhängiger Daten. Die fachlichen Prüfungen
  // erfolgen vorher in der Route; der Aufruf gehört in eine Transaktion.
  remove(db,type,id){
    db.prepare('DELETE FROM records WHERE type=? AND id=?').run(type,id);
    if(type==='invoices')db.prepare('DELETE FROM bank_prepayments WHERE invoice=?').run(id);
    if(type==='patients'){
      db.prepare(`DELETE FROM session_photos WHERE type='appointments' AND entry IN (${appointmentsOf})`).run(id);
      db.prepare(`DELETE FROM shipments WHERE appointment IN (${appointmentsOf})`).run(id);
      db.prepare(`DELETE FROM records WHERE id IN (${appointmentsOf}) AND type='appointments'`).run(id);
      db.prepare('DELETE FROM photos WHERE patient=?').run(id);
      db.prepare('DELETE FROM questionnaire_responses WHERE patient=?').run(id);
      db.prepare('DELETE FROM questionnaire_invitations WHERE patient=?').run(id);
      // Tabelle aus einer frühen Version, die nicht in jeder Datenbank existiert.
      if(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='anamnesis_templates'").get()){
        db.prepare('DELETE FROM anamnesis_templates WHERE patient=?').run(id);
      }
    }
    if(['appointments','findings'].includes(type))db.prepare('DELETE FROM session_photos WHERE type=? AND entry=?').run(type,id);
    if(type==='appointments')db.prepare('DELETE FROM shipments WHERE appointment=?').run(id);
    if(type==='findings')db.prepare("DELETE FROM questionnaire_responses WHERE json_extract(body,'$.entry')=?").run(id);
  }
};

export const settings={
  get:(db,key)=>db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value,
  set:(db,key,value)=>db.prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run(key,value),
  delete:(db,key)=>db.prepare('DELETE FROM settings WHERE key=?').run(key)
};

export const patientPhotos={
  patients:db=>new Set(db.prepare('SELECT patient FROM photos').all().map(row=>row.patient)),
  get:(db,patient)=>db.prepare('SELECT mime,bytes FROM photos WHERE patient=?').get(patient),
  put:(db,patient,{mime,bytes})=>db.prepare('INSERT OR REPLACE INTO photos VALUES (?,?,?)').run(patient,mime,bytes),
  delete:(db,patient)=>db.prepare('DELETE FROM photos WHERE patient=?').run(patient)
};

export const sessionPhotos={
  list:db=>db.prepare('SELECT p.id,p.type,p.entry,p.mime,a.label FROM session_photos p LEFT JOIN questionnaire_attachments a ON a.photo=p.id ORDER BY p.rowid DESC').all(),
  get:(db,id)=>db.prepare('SELECT p.mime,p.bytes,a.label FROM session_photos p LEFT JOIN questionnaire_attachments a ON a.photo=p.id WHERE p.id=?').get(id),
  add:(db,{id,type,entry,mime,bytes})=>db.prepare('INSERT INTO session_photos VALUES (?,?,?,?,?)').run(id,type,entry,mime,bytes),
  delete:(db,id)=>db.prepare('DELETE FROM session_photos WHERE id=?').run(id).changes>0
};

export const anamnesisScans={
  list:db=>db.prepare('SELECT s.photo AS id,p.entry,s.status,s.text FROM anamnesis_scans s JOIN session_photos p ON p.id=s.photo ORDER BY p.rowid').all(),
  add(db,{id,entry,mime,bytes,status}){
    db.exec('BEGIN');
    try{
      sessionPhotos.add(db,{id,type:'findings',entry,mime,bytes});
      db.prepare('INSERT INTO anamnesis_scans VALUES (?,?,?)').run(id,status,'');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
  },
  get:(db,id)=>db.prepare('SELECT s.status,p.bytes FROM anamnesis_scans s JOIN session_photos p ON p.id=s.photo WHERE s.photo=?').get(id),
  // Ein bereits erkannter oder korrigierter Text wird nicht überschrieben.
  recognized:(db,id,status,text)=>db.prepare("UPDATE anamnesis_scans SET status=?,text=? WHERE photo=? AND status NOT IN ('corrected','recognized')").run(status,text,id),
  correct:(db,id,text)=>db.prepare("UPDATE anamnesis_scans SET text=?,status='corrected' WHERE photo=?").run(text,id).changes>0
};

export const shipments={
  statusByAppointment:db=>new Map(db.prepare('SELECT * FROM shipments').all().map(row=>[row.appointment,row.status])),
  // Reserviert den Versand für einen Termin; false, wenn schon versucht.
  claim:(db,appointment)=>db.prepare("INSERT OR IGNORE INTO shipments VALUES (?,'Wird gesendet')").run(appointment).changes>0,
  setStatus:(db,appointment,status)=>db.prepare('UPDATE shipments SET status=? WHERE appointment=?').run(status,appointment)
};
