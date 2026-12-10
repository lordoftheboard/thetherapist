import {profileFields,isProfileQuestion,legacyProfileKey,questionnaireDate} from './questionnaire-profile.js';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {defaultQuestionnaire} from './questionnaire-default.js';
import {buildQuestionnaireAttachments, documentedAnswers} from './questionnaire-pdf.js';
import {records} from './db/records.js';
import {questionnaireTemplate,questionnaireImages,questionnaireInvitations,questionnaireResponses} from './db/questionnaires.js';
import {inbox} from './db/keyring.js';
import {sealForPractice} from './db/fields.js';
import {isLocked,registerInboxHandler} from './encryption.js';

const hash=value=>createHash('sha256').update(value).digest('hex');
const invitationLifetime=10*60*1000;
const imageId=/^[a-f0-9]{64}$/;
const questionId=/^[a-zA-Z0-9-]{1,80}$/;
const customTemplate=({version,title,introduction,questions})=>({version,title,introduction,questions:questions.filter(question=>!isProfileQuestion(question))});
const templateFor=db=>customTemplate(questionnaireTemplate.get(db)||defaultQuestionnaire);
function completeTemplate(template){
  const custom=customTemplate(template);
  return {...custom,questions:[...profileFields,...custom.questions]};
}
const readImage=(db,id)=>questionnaireImages.get(db,id);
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
  const previous=questionnaireResponses.latest(db,patient);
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
  records.save(db,'findings',{id:entry,patient,kind:'anamnesis',title:template.title,date,created,notes});
}
function storeResponse(db,patient,result){
  const {id,entry,created,source,template,answers,signature,attachments}=result;
  records.save(db,'patients',{...records.get(db,'patients',patient),...result.profile});
  writeAnamnesis(db,patient,result);
  questionnaireResponses.add(db,{id,patient,entry,created,source,template,answers,signature});
  for(const attachment of attachments){
    questionnaireResponses.addAttachment(db,{id:randomUUID(),entry,...attachment});
  }
  return {id,entry,created};
}
// Antworten, die bei gesperrter Praxis eingehen, liegen verschlüsselt im
// Eingang und werden beim nächsten Entsperren gespeichert.
const toInbox=result=>({...result,attachments:result.attachments.map(item=>({...item,bytes:Buffer.from(item.bytes).toString('base64')}))});
const fromInbox=payload=>({...payload,attachments:payload.attachments.map(item=>({...item,bytes:Buffer.from(item.bytes,'base64')}))});
registerInboxHandler('questionnaire',(db,{patient,result})=>{
  if(!records.exists(db,'patients',patient))return;
  storeResponse(db,patient,fromInbox(result));
});

function publicTemplate(db,template){
  return {...template,questions:template.questions.map(question=>question.type==='image'?{...question,images:question.images.map(image=>{
    if(image.id==='body-reference')return image;
    const asset=readImage(db,image.id);
    return asset?{...image,data:'data:'+asset.mime+';base64,'+Buffer.from(asset.bytes).toString('base64')}:image;
  })}:question)};
}

export function registerPublicQuestionnaires(app,registry,database){
  function invitation(req,res,next){
    const raw=req.get('X-Questionnaire-Code')||req.get('Authorization')?.replace(/^Bearer /,'');
    const token=raw?.match(/^[A-Za-z0-9_-]{43}$/)?.[0];
    const id=token&&hash(token);
    const tenant=id&&registry.questionnaireTokens.tenant(id);
    if(tenant){
      const db=database(tenant);
      const invite=questionnaireInvitations.open(db,id);
      if(invite){
        const {template}=invite.template;
        // Legacy snapshots stored the template directly and allowed longer access.
        if(template){
          req.questionnaire={db,invite,template:completeTemplate(template)};
          return next();
        }
      }
    }
    res.status(410).json({error:'Dieser Fragebogen-Link ist abgelaufen oder wurde bereits verwendet.'});
  }
  // Nur Strukturdaten des Patienten, damit das auch bei gesperrter Praxis geht.
  const consent=(db,patient)=>{
    const row=db.prepare('SELECT sms FROM patients WHERE id=?').get(patient);
    return row?{sms:row.sms===1}:null;
  };
  app.get('/api/public-questionnaire',invitation,(req,res)=>{
    const {db,invite,template}=req.questionnaire;
    if(!consent(db,invite.patient))return res.sendStatus(410);
    res.json(publicTemplate(db,template));
  });
  app.post('/api/public-questionnaire',invitation,async(req,res)=>{
    const {db,invite,template}=req.questionnaire;
    const patient=consent(db,invite.patient);
    if(!patient)return res.sendStatus(410);
    const submission=validate(res,()=>submissionFor(template,req.body,patient));
    if(!submission)return;
    const prepared=await prepareResponse(db,'patient',template,submission);
    db.exec('BEGIN IMMEDIATE');
    try{
      const current=consent(db,invite.patient);
      if(!current){db.exec('ROLLBACK');return res.sendStatus(410);}
      if(current.sms!==patient.sms&&!validate(res,()=>patientProfile(submission.answers,current))){
        db.exec('ROLLBACK');return;
      }
      if(!questionnaireInvitations.consume(db,invite.id)){
        db.exec('ROLLBACK');
        return res.status(410).json({error:'Dieser Fragebogen-Link ist nicht mehr gültig.'});
      }
      let result;
      if(isLocked(db)){
        const id=randomUUID();
        inbox.add(db,{id,kind:'questionnaire',body:sealForPractice(db,'inbox','body',[id],JSON.stringify({patient:invite.patient,result:toInbox(prepared)}))});
        result={id:prepared.id,entry:prepared.entry,created:prepared.created};
      }else{
        result=storeResponse(db,invite.patient,prepared);
      }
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
      for(const [id,asset] of uploads)questionnaireImages.add(db,id,asset);
      questionnaireTemplate.put(db,template);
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
    res.json(questionnaireResponses.forPatient(req.db,req.params.id));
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
    questionnaireInvitations.create(req.db,{id,patient:req.params.id,template:{template:templateFor(req.db)},expires});
    registry.questionnaireTokens.create(id,req.account.id,expires);
    const path='/fragebogen?code='+token;
    res.status(201).json({token,url:publicUrl?new URL(path,publicUrl).href:path,expires});
  });
}
