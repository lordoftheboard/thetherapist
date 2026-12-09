import {profileFields,isProfileQuestion,legacyProfileKey,questionnaireDate} from './questionnaire-profile.js';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {defaultQuestionnaire} from './questionnaire-default.js';
import {buildQuestionnaireAttachments, documentedAnswers} from './questionnaire-pdf.js';

export const questionnaireSchema=`
  CREATE TABLE IF NOT EXISTS questionnaire_templates (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS questionnaire_images (id TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes BLOB NOT NULL);
  CREATE TABLE IF NOT EXISTS questionnaire_invitations (id TEXT PRIMARY KEY, patient TEXT NOT NULL, template TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS questionnaire_responses (id TEXT PRIMARY KEY, patient TEXT NOT NULL, created INTEGER NOT NULL, source TEXT NOT NULL, body TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS questionnaire_responses_patient ON questionnaire_responses(patient,created);
  CREATE TABLE IF NOT EXISTS questionnaire_attachments (photo TEXT PRIMARY KEY REFERENCES session_photos(id) ON DELETE CASCADE, label TEXT NOT NULL);
`;
const hash=value=>createHash('sha256').update(value).digest('hex');
const invitationLifetime=10*60*1000;
const imageId=/^[a-f0-9]{64}$/;
const questionId=/^[a-zA-Z0-9-]{1,80}$/;
const customTemplate=({version,title,introduction,questions})=>({version,title,introduction,questions:questions.filter(question=>!isProfileQuestion(question))});
const templateFor=db=>customTemplate(JSON.parse(db.prepare('SELECT body FROM questionnaire_templates WHERE id=1').get()?.body||'null')||defaultQuestionnaire);
function completeTemplate(template){
  const custom=customTemplate(template);
  return {...custom,questions:[...profileFields,...custom.questions]};
}
const readImage=(db,id)=>db.prepare('SELECT mime,bytes FROM questionnaire_images WHERE id=?').get(id);
const invalid=message=>{throw new Error(message);};
const validate=(res,fn)=>{
  try{return fn();}catch(error){
    if(error.code)throw error;
    res.status(400).json({error:error.message});
    return null;
  }
};
function normalizeTemplate(db,input){
  const title=String(input?.title||'').trim();
  if(!title||title.length>160||!Array.isArray(input.questions)||input.questions.length>100)invalid('Bitte einen Titel und höchstens 100 zusätzliche Fragen angeben.');
  const ids=new Set(), uploads=new Map();
  let totalImageBytes=0;
  const questions=input.questions.filter(question=>!question||!isProfileQuestion(question)).map(question=>{
    if(!question||typeof question.id!=='string'||!questionId.test(question.id)||ids.has(question.id))invalid('Eine Frage hat eine ungültige Kennung.');
    ids.add(question.id);
    const label=String(question.label||'').trim(), type=question.type;
    if(!label||label.length>500||!['text','single','multiple','image'].includes(type))invalid('Bitte jede Frage vollständig beschriften und einen Fragetyp wählen.');
    const result={id:question.id,label,type,required:question.required===true};
    if(type==='single'||type==='multiple'){
      if(!Array.isArray(question.options))invalid('Bitte Antwortmöglichkeiten angeben.');
      const options=question.options.map(option=>String(option).trim()).filter(Boolean);
      if(options.length<2||options.length>40||options.some(option=>option.length>180)||new Set(options).size!==options.length)invalid('Auswahlfragen brauchen 2 bis 40 unterschiedliche Antwortmöglichkeiten.');
      result.options=options;
    }
    if(type==='image'){
      if(!Array.isArray(question.images)||!question.images.length||question.images.length>8)invalid('Eine Markierungsfrage benötigt 1 bis 8 Bilder.');
      const used=new Set();
      result.images=question.images.map(image=>{
        let id=image?.id;
        const label=String(image?.label||'').trim().slice(0,120)||'Bild';
        if(image?.data){
          const match=String(image.data).match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
          if(!match)invalid('Bitte ein JPEG-, PNG- oder WebP-Bild verwenden.');
          const bytes=Buffer.from(match[2],'base64');
          const valid={
            jpeg:bytes.subarray(0,3).equals(Buffer.from('ffd8ff','hex')),
            png:bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')),
            webp:bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'
          };
          if(!valid[match[1]]||bytes.length>384*1024)invalid('Ein Fragebogenbild darf höchstens 384 KB groß sein.');
          id=hash(bytes);
          uploads.set(id,{mime:'image/'+match[1],bytes});
        }
        if(id!=='body-reference'){
          const asset=imageId.test(id)&&(uploads.get(id)||readImage(db,id));
          if(!asset)invalid('Ein Fragebogenbild wurde nicht gefunden.');
          totalImageBytes+=asset.bytes.length;
        }
        if(used.has(id))invalid('Verwende jedes Bild pro Frage nur einmal.');
        used.add(id);
        return {id,label};
      });
    }
    return result;
  });
  if(totalImageBytes>3*1024*1024)invalid('Die Bilder eines Fragebogens dürfen zusammen höchstens 3 MB groß sein.');
  return {template:{version:randomUUID(),title,introduction:String(input.introduction||'').trim().slice(0,1500),questions},uploads};
}
function answersFor(template,values){
  if(!values||typeof values!=='object'||Array.isArray(values))invalid('Ungültige Antworten.');
  const answers=Object.create(null);
  for(const question of template.questions){
    let value=Object.hasOwn(values,question.id)?values[question.id]:undefined;
    if(question.type==='text'){
      if(value!==undefined&&(typeof value!=='string'||value.length>8000))invalid('Ein Freitext ist zu lang oder ungültig.');
      value=value?.trim()||'';
    }else if(question.type==='single'){
      if(value!==undefined&&value!==''&&!question.options.includes(value))invalid('Eine Antwortoption ist ungültig.');
      value=value||'';
    }else{
      value=value??[];
      if(!Array.isArray(value)||value.length>100)invalid('Eine Antwort enthält zu viele Auswahlen oder Markierungen.');
      if(question.type==='multiple'){
        if(value.some(option=>!question.options.includes(option)))invalid('Eine Antwortoption ist ungültig.');
        value=[...new Set(value)];
      }else{
        const allowed=new Set(question.images.map(image=>image.id));
        if(value.some(point=>!point||!allowed.has(point.image)||!Number.isFinite(point.x)||!Number.isFinite(point.y)||point.x<0||point.x>1||point.y<0||point.y>1))invalid('Eine Bildmarkierung ist ungültig.');
        value=value.map(({image,x,y})=>({image,x,y}));
      }
    }
    if(!value.length){
      if(question.required)invalid('Bitte beantworte die Pflichtfrage „'+question.label+'“.');
    }else answers[question.id]=value;
  }
  return answers;
}
function signatureFor(value){
  if(!Array.isArray(value)||!value.length||value.length>60)invalid('Bitte unterschreibe den Fragebogen.');
  let count=0,hasLine=false;
  for(const stroke of value){
    if(!Array.isArray(stroke)||!stroke.length)invalid('Die Unterschrift ist ungültig.');
    count+=stroke.length;
    if(count>4000)invalid('Die Unterschrift ist zu umfangreich. Bitte versuche es erneut.');
    for(const point of stroke){
      if(!point||!Number.isFinite(point.x)||!Number.isFinite(point.y)||point.x<0||point.x>1||point.y<0||point.y>1)invalid('Die Unterschrift ist ungültig.');
      if(Math.hypot(point.x-stroke[0].x,point.y-stroke[0].y)>.006)hasLine=true;
    }
  }
  if(!hasLine)invalid('Bitte zeichne deine Unterschrift in das Feld.');
  return value.map(stroke=>stroke.map(({x,y})=>({x,y})));
}
function latestAnswers(db,patient,template,fallback={}){
  const stored=db.prepare('SELECT body FROM questionnaire_responses WHERE patient=? ORDER BY rowid DESC LIMIT 1').get(patient);
  const previous=stored?JSON.parse(stored.body):null;
  const values=previous?.answers||{};
  const legacy={};
  for(const question of previous?.template.questions||[]){
    const key=legacyProfileKey(question);
    if(key&&typeof values[question.id]==='string')legacy[key]=values[question.id];
  }
  if(legacy.address&&!legacy.street){
    const [street,locality,country]=legacy.address.split(/[,\n]+/).map(part=>part.trim()).filter(Boolean);
    const postal=locality?.match(/^([A-Za-z0-9-]+)\s+(.+)$/);
    if(locality&&postal)Object.assign(legacy,{street,postcode:postal[1],city:postal[2],country});
    else if(!locality)legacy.street=street;
  }
  const answers=Object.create(null);
  for(const field of profileFields){
    const value=values[field.id]||legacy[field.key]||fallback[field.key];
    if(typeof value==='string')answers[field.id]=value;
  }
  for(const question of template.questions){
    if(isProfileQuestion(question)||!Object.hasOwn(values,question.id))continue;
    const value=values[question.id];
    if(question.type==='text'&&typeof value==='string')answers[question.id]=value;
    if(question.type==='single'&&question.options.includes(value))answers[question.id]=value;
    if(question.type==='multiple'&&Array.isArray(value))answers[question.id]=value.filter(option=>question.options.includes(option));
    if(question.type==='image'&&Array.isArray(value))answers[question.id]=value.filter(point=>point&&question.images.some(image=>image.id===point.image));
  }
  return answers;
}

function patientProfile(answers,patient){
  const result={};
  for(const field of profileFields){
    const value=answers[field.id];
    if(!value||value.length>field.maxLength||/[\r\n]/.test(value))invalid('Bitte prüfe das Feld „'+field.label+'“.');
    result[field.key]=value;
  }
  if(!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(result.email))invalid('Bitte gib eine gültige E-Mail-Adresse an.');
  const phone=result.phone.replace(/[\s()./\-]/g,'').replace(/^00/,'+');
  if(!/^\+?\d{5,20}$/.test(phone)||patient.sms&&!/^\+[1-9]\d{6,14}$/.test(phone)){
    invalid(patient.sms?'Bitte gib für Terminerinnerungen eine Telefonnummer mit internationaler Vorwahl an.':'Bitte gib eine gültige Telefonnummer an.');
  }
  result.phone=phone;
  const birth=new Date(result.birth+'T00:00:00Z');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(result.birth)||!Number.isFinite(+birth)||birth.toISOString().slice(0,10)!==result.birth||result.birth>questionnaireDate()){
    invalid('Bitte gib ein gültiges Geburtsdatum an.');
  }
  return result;
}

function submissionFor(template,body,patient){
  const answers=answersFor(template,body?.answers);
  const profile=patientProfile(answers,patient);
  answers['profile-phone']=profile.phone;
  const signature=signatureFor(body?.signature);
  const rows=documentedAnswers(template,answers);
  const notes=rows.map(({label,text})=>label+'\n'+text).join('\n\n')||'Unterschriebener Fragebogen ohne weitere Antworten.';
  if(notes.length>20000)invalid('Die Antworten sind für den Anamnese-Eintrag zu lang. Bitte kürze die Freitexte.');
  return {answers,signature,rows,notes,profile};
}
async function prepareResponse(db,source,template,submission){
  const created=Date.now();
  const attachments=await buildQuestionnaireAttachments({
    template,...submission,created,patientName:submission.profile.name,source,loadImage:id=>readImage(db,id)
  });
  return {id:randomUUID(),entry:randomUUID(),created,source,template,...submission,attachments};
}
function writeAnamnesis(db,patient,{entry,created,template,notes}){
  const date=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin'}).format(created);
  db.prepare('INSERT INTO records VALUES (?,?,?)').run('findings',entry,JSON.stringify({
    id:entry,patient,kind:'anamnesis',title:template.title,date,created,notes
  }));
}
export function migrateLegacyQuestionnaires(db){
  db.exec('BEGIN IMMEDIATE');
  try{
    const rows=db.prepare(`SELECT q.id,q.patient,q.created,q.body FROM questionnaire_responses q
      JOIN records p ON p.type='patients' AND p.id=q.patient
      WHERE COALESCE(json_extract(q.body,'$.entry'),'')=''`).all();
    const update=db.prepare('UPDATE questionnaire_responses SET body=? WHERE id=?');
    const noteSuffix='\n\nWeitere Antworten sind im ausgefüllten Fragebogen einsehbar.';
    for(const row of rows){
      const response=JSON.parse(row.body);
      const entry=randomUUID();
      const text=documentedAnswers(response.template,response.answers).map(({label,text})=>label+'\n'+text).join('\n\n');
      const notes=text.length>20000?text.slice(0,20000-noteSuffix.length)+noteSuffix:text||'Fragebogen ohne eingetragene Antworten.';
      writeAnamnesis(db,row.patient,{entry,created:row.created,template:response.template,notes});
      update.run(JSON.stringify({...response,entry}),row.id);
    }
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
}
function storeResponse(db,patient,result){
  const {id,entry,created,source,template,answers,signature,attachments}=result;
  db.prepare("UPDATE records SET body=json_patch(body,?) WHERE type='patients' AND id=?").run(JSON.stringify(result.profile),patient);
  writeAnamnesis(db,patient,result);
  db.prepare('INSERT INTO questionnaire_responses VALUES (?,?,?,?,?)').run(id,patient,created,source,JSON.stringify({template,answers,signature,entry}));
  for(const attachment of attachments){
    const photoId=randomUUID();
    db.prepare("INSERT INTO session_photos VALUES (?,'findings',?,?,?)").run(photoId,entry,attachment.mime,attachment.bytes);
    db.prepare('INSERT INTO questionnaire_attachments VALUES (?,?)').run(photoId,attachment.label);
  }
  return {id,entry,created};
}
function publicTemplate(db,template){
  return {...template,questions:template.questions.map(question=>question.type==='image'?{...question,images:question.images.map(image=>{
    if(image.id==='body-reference')return image;
    const asset=readImage(db,image.id);
    return asset?{...image,data:'data:'+asset.mime+';base64,'+Buffer.from(asset.bytes).toString('base64')}:image;
  })}:question)};
}

export function registerPublicQuestionnaires(app,registry,database,getPatient){
  registry.exec(`CREATE TABLE IF NOT EXISTS questionnaire_tokens (id TEXT PRIMARY KEY, tenant TEXT NOT NULL, expires INTEGER NOT NULL)`);
  function invitation(req,res,next){
    const raw=req.get('X-Questionnaire-Code')||req.get('Authorization')?.replace(/^Bearer /,'');
    const token=raw?.match(/^[A-Za-z0-9_-]{43}$/)?.[0];
    const id=token&&hash(token);
    const access=id&&registry.prepare('SELECT tenant FROM questionnaire_tokens WHERE id=? AND expires>?').get(id,Date.now());
    if(access){
      const db=database(access.tenant);
      const invite=db.prepare('SELECT * FROM questionnaire_invitations WHERE id=? AND expires>? AND used=0').get(id,Date.now());
      if(invite){
        const {template}=JSON.parse(invite.template);
        // Legacy snapshots stored the template directly and allowed longer access.
        if(template){
          req.questionnaire={db,invite,template:completeTemplate(template)};
          return next();
        }
      }
    }
    res.status(410).json({error:'Dieser Fragebogen-Link ist abgelaufen oder wurde bereits verwendet.'});
  }
  app.get('/api/public-questionnaire',invitation,(req,res)=>{
    const {db,invite,template}=req.questionnaire;
    if(!getPatient(db,invite.patient))return res.sendStatus(410);
    res.json(publicTemplate(db,template));
  });
  app.post('/api/public-questionnaire',invitation,async(req,res)=>{
    const {db,invite,template}=req.questionnaire;
    const patient=getPatient(db,invite.patient);
    if(!patient)return res.sendStatus(410);
    const submission=validate(res,()=>submissionFor(template,req.body,patient));
    if(!submission)return;
    const prepared=await prepareResponse(db,'patient',template,submission);
    db.exec('BEGIN IMMEDIATE');
    try{
      const current=getPatient(db,invite.patient);
      if(!current){db.exec('ROLLBACK');return res.sendStatus(410);}
      if(current.sms!==patient.sms&&!validate(res,()=>patientProfile(submission.answers,current))){
        db.exec('ROLLBACK');return;
      }
      const used=db.prepare('UPDATE questionnaire_invitations SET used=1 WHERE id=? AND used=0 AND expires>?').run(invite.id,Date.now());
      if(!used.changes){
        db.exec('ROLLBACK');
        return res.status(410).json({error:'Dieser Fragebogen-Link ist nicht mehr gültig.'});
      }
      const result=storeResponse(db,invite.patient,prepared);
      db.exec('COMMIT');
      res.status(201).json(result);
    }catch(error){db.exec('ROLLBACK');throw error;}
  });
}

export function registerPrivateQuestionnaires(app,registry,getPatient,publicUrl){
  app.get('/api/questionnaire-template',(req,res)=>res.json(templateFor(req.db)));
  app.put('/api/questionnaire-template',(req,res)=>{
    const db=req.db;
    if(req.body?.version!==templateFor(db).version)return res.status(409).json({error:'Die Vorlage wurde zwischenzeitlich geändert. Lade die Seite neu.'});
    const result=validate(res,()=>normalizeTemplate(db,req.body));
    if(!result)return;
    const {template,uploads}=result;
    db.exec('BEGIN IMMEDIATE');
    try{
      for(const [id,asset] of uploads)db.prepare('INSERT OR IGNORE INTO questionnaire_images VALUES (?,?,?)').run(id,asset.mime,asset.bytes);
      db.prepare('INSERT OR REPLACE INTO questionnaire_templates VALUES (1,?)').run(JSON.stringify(template));
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
    res.json(template);
  });
  app.get('/api/questionnaire-images/:id',(req,res)=>{
    if(!imageId.test(req.params.id))return res.sendStatus(404);
    const asset=readImage(req.db,req.params.id);
    if(!asset)return res.sendStatus(404);
    res.type(asset.mime).send(Buffer.from(asset.bytes));
  });
  app.get('/api/patients/:id/questionnaires',(req,res)=>{
    if(!getPatient(req.db,req.params.id))return res.sendStatus(404);
    res.json(req.db.prepare('SELECT id,created,source,body FROM questionnaire_responses WHERE patient=? ORDER BY created DESC,rowid DESC').all(req.params.id)
      .map(({body,...row})=>({...row,...JSON.parse(body)})));
  });
  app.get('/api/patients/:id/questionnaire-form',(req,res)=>{
    const patient=getPatient(req.db,req.params.id);
    if(!patient)return res.sendStatus(404);
    const template=completeTemplate(templateFor(req.db));
    res.json({...template,initialAnswers:latestAnswers(req.db,patient.id,template,patient)});
  });
  app.post('/api/patients/:id/questionnaires',async(req,res)=>{
    const db=req.db,id=req.params.id;
    const patient=getPatient(db,id);
    if(!patient)return res.sendStatus(404);
    const template=completeTemplate(templateFor(db));
    if(req.body?.version!==template.version)return res.status(409).json({error:'Die Vorlage wurde geändert. Öffne den Fragebogen erneut.'});
    const submission=validate(res,()=>submissionFor(template,req.body,patient));
    if(!submission)return;
    const prepared=await prepareResponse(db,'practice',template,submission);
    db.exec('BEGIN IMMEDIATE');
    try{
      const current=getPatient(db,id);
      if(!current){db.exec('ROLLBACK');return res.sendStatus(404);}
      if(current.sms!==patient.sms&&!validate(res,()=>patientProfile(submission.answers,current))){
        db.exec('ROLLBACK');return;
      }
      const result=storeResponse(db,id,prepared);
      db.exec('COMMIT');
      res.status(201).json({...result,template,answers:submission.answers});
    }catch(error){db.exec('ROLLBACK');throw error;}
  });
  app.post('/api/patients/:id/questionnaire-invitations',(req,res)=>{
    if(!getPatient(req.db,req.params.id))return res.sendStatus(404);
    const token=randomBytes(32).toString('base64url'), id=hash(token),expires=Date.now()+invitationLifetime;
    registry.prepare('DELETE FROM questionnaire_tokens WHERE expires<=?').run(Date.now());
    req.db.prepare('DELETE FROM questionnaire_invitations WHERE expires<=?').run(Date.now());
    req.db.prepare('INSERT INTO questionnaire_invitations VALUES (?,?,?,?,0)').run(id,req.params.id,JSON.stringify({template:templateFor(req.db)}),expires);
    registry.prepare('INSERT INTO questionnaire_tokens VALUES (?,?,?)').run(id,req.account.id,expires);
    const path='/fragebogen?code='+token;
    res.status(201).json({token,url:publicUrl?new URL(path,publicUrl).href:path,expires});
  });
}
