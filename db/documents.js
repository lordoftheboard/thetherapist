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
      (SELECT COUNT(*) FROM import_patients p WHERE p.import=i.id) AS patients,
      (SELECT COUNT(*) FROM imported_photos f WHERE f.import=i.id) AS photos,
      (SELECT COUNT(*) FROM import_findings e WHERE e.import=i.id AND e.role IN ('history','preamble')) AS entries
    FROM imports i ORDER BY i.created DESC LIMIT 50`).all(),
  addPatient:(db,id,patient)=>db.prepare('INSERT OR IGNORE INTO import_patients VALUES (?,?)').run(id,patient),
  createdPatients:(db,id)=>db.prepare('SELECT patient FROM import_patients WHERE import=?').all(id).map(row=>row.patient),
  isCreatedBy:(db,id,patient)=>Boolean(db.prepare('SELECT 1 FROM import_patients WHERE import=? AND patient=?').get(id,patient)),
  deleteDocuments:(db,id)=>db.prepare('DELETE FROM patient_documents WHERE import=?').run(id).changes,
  addFinding:(db,id,finding,role)=>db.prepare('INSERT INTO import_findings (finding,import,role) VALUES (?,?,?)').run(finding,id,role),
  findings:(db,id)=>db.prepare('SELECT finding FROM import_findings WHERE import=?').all(id).map(row=>row.finding),
  // Vom Import angelegter Verlaufseintrag eines Patienten an einem Tag (für
  // Fotos), lieber ein Verlaufsblock als die Vorgeschichte.
  findingOn:(db,id,patient,date)=>db.prepare(`SELECT f.id FROM import_findings e JOIN findings f ON f.id=e.finding
    WHERE e.import=? AND f.patient=? AND f.date=? AND e.role IN ('history','preamble')
    ORDER BY e.role,f.rowid LIMIT 1`).get(id,patient,date)?.id??null,
  markUndone:(db,id,at=Date.now())=>db.prepare('UPDATE imports SET undone=? WHERE id=?').run(at,id)
};

// Importierte Fotos unter den Sitzungsfotos (session_photos).
export const importedPhotos={
  deleteForImport:(db,id)=>db.prepare('DELETE FROM session_photos WHERE id IN (SELECT photo FROM imported_photos WHERE import=?)').run(id).changes,
  hashes:(db,patient)=>new Set(db.prepare('SELECT photo,sha256 FROM imported_photos WHERE patient=?').all(patient)
    .map(row=>openValue(db,'imported_photos','sha256',[row.photo],row.sha256))),
  add:(db,{photo,importId,patient,sha256})=>db.prepare('INSERT INTO imported_photos (photo,import,patient,sha256) VALUES (?,?,?,?)')
    .run(photo,importId,patient,sealValue(db,'imported_photos','sha256',[photo],sha256))
};
