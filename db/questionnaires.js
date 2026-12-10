// Fragebogenvorlage, Bilder, Einladungen, Antworten und deren PDF-Anhänge.
import {sessionPhotos} from './tenant.js';
import {openRow,sealValue} from './fields.js';

export const questionnaireTemplate={
  get:db=>JSON.parse(db.prepare('SELECT body FROM questionnaire_templates WHERE id=1').get()?.body||'null'),
  put:(db,template)=>db.prepare('INSERT OR REPLACE INTO questionnaire_templates VALUES (1,?)').run(JSON.stringify(template))
};

export const questionnaireImages={
  get:(db,id)=>db.prepare('SELECT mime,bytes FROM questionnaire_images WHERE id=?').get(id),
  // Bilder sind über ihren Inhalts-Hash adressiert und werden nie überschrieben.
  add:(db,id,{mime,bytes})=>db.prepare('INSERT OR IGNORE INTO questionnaire_images VALUES (?,?,?)').run(id,mime,bytes)
};

export const questionnaireInvitations={
  create(db,{id,patient,template,expires}){
    db.prepare('DELETE FROM questionnaire_invitations WHERE expires<=?').run(Date.now());
    db.prepare('INSERT INTO questionnaire_invitations (id,patient,template,expires,used) VALUES (?,?,?,?,0)').run(id,patient,JSON.stringify(template),expires);
  },
  // Gültige, noch nicht verwendete Einladung mit eingefrorener Vorlage.
  open(db,id,now=Date.now()){
    const row=db.prepare('SELECT * FROM questionnaire_invitations WHERE id=? AND expires>? AND used=0').get(id,now);
    return row?{...row,template:JSON.parse(row.template)}:null;
  },
  // Markiert die Einladung als verwendet; false, wenn sie schon verbraucht oder abgelaufen ist.
  consume:(db,id,now=Date.now())=>db.prepare('UPDATE questionnaire_invitations SET used=1 WHERE id=? AND used=0 AND expires>?').run(id,now).changes>0
};

const responseFrom=(db,raw)=>{
  const row=openRow(db,'questionnaire_responses',raw);
  return {
    id:row.id,created:row.created,source:row.source,
    template:JSON.parse(row.template),answers:JSON.parse(row.answers),
    ...(row.signature!==null?{signature:JSON.parse(row.signature)}:{}),
    ...(row.finding!==null?{entry:row.finding}:{})
  };
};

export const questionnaireResponses={
  latest(db,patient){
    const row=db.prepare('SELECT * FROM questionnaire_responses WHERE patient=? ORDER BY rowid DESC LIMIT 1').get(patient);
    return row?responseFrom(db,row):null;
  },
  forPatient:(db,patient)=>db.prepare('SELECT * FROM questionnaire_responses WHERE patient=? ORDER BY created DESC,rowid DESC').all(patient).map(row=>responseFrom(db,row)),
  add:(db,{id,patient,entry,created,source,template,answers,signature})=>db.prepare(`INSERT INTO questionnaire_responses
    (id,patient,finding,created,source,template,answers,signature) VALUES (?,?,?,?,?,?,?,?)`)
    .run(id,patient,entry,created,source,JSON.stringify(template),sealValue(db,'questionnaire_responses','answers',[id],JSON.stringify(answers)),
      signature===undefined?null:sealValue(db,'questionnaire_responses','signature',[id],JSON.stringify(signature))),
  // PDF-Fassungen und Schmerzbilder erscheinen als Fotos am Verlaufseintrag.
  addAttachment(db,{id,entry,mime,bytes,label}){
    sessionPhotos.add(db,{id,type:'findings',entry,mime,bytes});
    db.prepare('INSERT INTO questionnaire_attachments VALUES (?,?)').run(id,label);
  }
};
