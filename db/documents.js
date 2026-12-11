// Dokumente in der Patientenakte und Importläufe aus Patientenordnern.
import {openRow,openValue,sealValue} from './fields.js';

const listColumns='id,patient,name,mime,size,modified,created,import';

export const patientDocuments={
  // Ohne Dateiinhalt, für die Liste in der Akte.
  forPatient:(db,patient)=>db.prepare(`SELECT ${listColumns} FROM patient_documents WHERE patient=? ORDER BY COALESCE(modified,'') DESC,created DESC`).all(patient)
    .map(row=>openRow(db,'patient_documents',row)),
  counts:db=>new Map(db.prepare('SELECT patient,COUNT(*) AS count FROM patient_documents GROUP BY patient').all().map(row=>[row.patient,row.count])),
  get:(db,id)=>openRow(db,'patient_documents',db.prepare(`SELECT ${listColumns},bytes FROM patient_documents WHERE id=?`).get(id)),
  // Prüfsummen der Dateien eines Patienten, für das Erkennen doppelter Dateien.
  hashes:(db,patient)=>new Set(db.prepare('SELECT id,sha256 FROM patient_documents WHERE patient=?').all(patient)
    .map(row=>openValue(db,'patient_documents','sha256',[row.id],row.sha256))),
  add(db,{id,patient,name,mime,size,modified,created=Date.now(),importId=null,sha256,bytes}){
    const seal=(column,value)=>sealValue(db,'patient_documents',column,[id],value);
    db.prepare('INSERT INTO patient_documents (id,patient,name,mime,size,modified,created,import,sha256,bytes) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(id,patient,seal('name',name),mime,size,modified??null,created,importId,seal('sha256',sha256),seal('bytes',bytes));
  },
  delete:(db,id)=>db.prepare('DELETE FROM patient_documents WHERE id=?').run(id).changes>0
};

export const imports={
  create:(db,{id,user,userName,created=Date.now()})=>db.prepare('INSERT INTO imports (id,created,user,user_name) VALUES (?,?,?,?)').run(id,created,user??null,userName??null),
  get:(db,id)=>db.prepare('SELECT * FROM imports WHERE id=?').get(id),
  list:db=>db.prepare(`SELECT i.id,i.created,i.user_name AS userName,i.undone,
      (SELECT COUNT(*) FROM patient_documents d WHERE d.import=i.id) AS documents,
      (SELECT COUNT(*) FROM import_patients p WHERE p.import=i.id) AS patients
    FROM imports i ORDER BY i.created DESC LIMIT 50`).all(),
  addPatient:(db,id,patient)=>db.prepare('INSERT OR IGNORE INTO import_patients VALUES (?,?)').run(id,patient),
  createdPatients:(db,id)=>db.prepare('SELECT patient FROM import_patients WHERE import=?').all(id).map(row=>row.patient),
  isCreatedBy:(db,id,patient)=>Boolean(db.prepare('SELECT 1 FROM import_patients WHERE import=? AND patient=?').get(id,patient)),
  deleteDocuments:(db,id)=>db.prepare('DELETE FROM patient_documents WHERE import=?').run(id).changes,
  markUndone:(db,id,at=Date.now())=>db.prepare('UPDATE imports SET undone=? WHERE id=?').run(at,id)
};
