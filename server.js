import {cleanEmail,validEmail} from './mail-policy.js';
import {fakeMailSchema,registerFakeMail} from './fake-mail.js';
import {registerBillingSchedule} from './billing-schedule.js';
import {invoiceLifecycleSchema,registerInvoiceLifecycle,snapshotLegacyInvoices} from './invoice-lifecycle.js';
import {invoicePresentation,registerInvoicePdf} from './invoice-pdf.js';
import {tariffSchema,seedRates,registerTariffs,priceSessions,TariffError} from './tariffs.js';
import {therapyTypes,defaultTherapyType,positionModes} from './tariff-types.js';
import {isDraftInvoice,invoicedSessionIds,draftSessionIds,isDocumentedSession,sessionDurations,defaultSessionDuration,sessionStart} from './invoice-units.js';
import {bankingSchema,migrateBankAssignments,normalizeIban,validIban,registerBanking} from './banking.js';
import {questionnaireSchema, migrateLegacyQuestionnaires, registerPublicQuestionnaires, registerPrivateQuestionnaires} from './questionnaires.js';
import express from 'express';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID, randomBytes, scryptSync, timingSafeEqual, createHash} from 'node:crypto';
import {mkdirSync, existsSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {execFile, execFileSync} from 'node:child_process';

const app = express();
const demo = process.env.DEMO !== '0';
const publicUrl = process.env.PUBLIC_URL;
const base = resolve(process.env.DATA_DIR || 'data');
mkdirSync(base,{recursive:true,mode:0o700});
process.umask(0o077);
const registry = new DatabaseSync(join(base,'accounts.sqlite'));
registry.exec(`CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, slug TEXT UNIQUE, name TEXT, user TEXT, salt TEXT, hash TEXT);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, tenant TEXT, expires INTEGER);`);
const pools = new Map();
const sections = ['patients','appointments','findings','invoices'];
const berlin = (date=new Date()) => new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin'}).format(date);
const dateAt = offset => berlin(new Date(Date.now()+offset*86400000));
function database(id) {
  if (!pools.has(id)) {
    const db = new DatabaseSync(join(base,id+'.sqlite'));
    db.exec(`PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS records (type TEXT, id TEXT, body TEXT NOT NULL, PRIMARY KEY (type,id));
    CREATE TABLE IF NOT EXISTS photos (patient TEXT PRIMARY KEY, mime TEXT, bytes BLOB);
    CREATE TABLE IF NOT EXISTS session_photos (id TEXT PRIMARY KEY, type TEXT NOT NULL, entry TEXT NOT NULL, mime TEXT NOT NULL, bytes BLOB NOT NULL);
    CREATE INDEX IF NOT EXISTS session_photos_entry ON session_photos(type,entry);
    CREATE TABLE IF NOT EXISTS anamnesis_scans (photo TEXT PRIMARY KEY REFERENCES session_photos(id) ON DELETE CASCADE, status TEXT NOT NULL, text TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS shipments (appointment TEXT PRIMARY KEY, status TEXT);
    ${questionnaireSchema}
    ${bankingSchema}
    ${tariffSchema}
    ${invoiceLifecycleSchema}
    ${fakeMailSchema}
    `);
    db.exec(`UPDATE records SET body=json_remove(body,'$.appointmentId')
      WHERE type='findings' AND json_extract(body,'$.kind')='session' AND json_type(body,'$.appointmentId') IS NOT NULL`);
    db.exec(`UPDATE records
      SET body=json_remove(CASE WHEN json_extract(body,'$.status')='Abgesagt'
        THEN json_set(body,'$.cancelled',json('true')) ELSE body END,'$.status')
      WHERE type='appointments' AND json_type(body,'$.status') IS NOT NULL`);
    migrateBankAssignments(db);
    seedRates(db);
    migrateLegacyQuestionnaires(db);
    pools.set(id,db);
  }
  return pools.get(id);
}
const records = (db,type) => db.prepare('SELECT body FROM records WHERE type=?').all(type).map(row=>JSON.parse(row.body));
const get = (db,type,id) => JSON.parse(db.prepare('SELECT body FROM records WHERE type=? AND id=?').get(type,id)?.body || 'null');
const save = (db,type,data) => db.prepare('INSERT OR REPLACE INTO records VALUES (?,?,?)').run(type,data.id,JSON.stringify(data));
const setting = (db,key) => db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value;
const set = (db,key,value) => db.prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run(key,value);
const digest = value => createHash('sha256').update(value).digest('hex');
function seed(db) {
  const names = ['Anna Weber','Thomas Müller','Julia Hoffmann','Michael Braun','Laura Klein','Sophie Wagner','Daniel Fischer','Nina Becker'];
  names.forEach((name,i)=>save(db,'patients',{id:'p'+i,name,email:'',phone:'',birth:'',sms:false,date:dateAt(i===0?-5:-i)}));
  const appointments = [
    [-5,0,'09:00','Erstgespräch',50],[0,1,'10:30','Einzeltherapie',50],
    [0,2,'13:00','Verlaufsgespräch',45],[0,3,'15:00','Einzeltherapie',50],
    [-1,5,'09:00','Einzeltherapie',50],[-1,4,'11:00','Erstgespräch',60],
    [1,6,'10:00','Verlaufsgespräch',45],[1,5,'14:00','Einzeltherapie',50],
    [2,3,'09:30','Einzeltherapie',50],[2,2,'11:00','Erstgespräch',60],
    [3,0,'10:00','Verlaufsgespräch',45],[3,7,'13:00','Einzeltherapie',50],
  ];
  appointments.forEach(([offset,i,time,title,duration],j)=>save(db,'appointments',{id:'a'+j,patient:'p'+i,date:dateAt(offset),time,title,duration,sms:false}));
  [[0,120],[1,95],[2,180]].forEach(([i,amount])=>save(db,'invoices',{id:'i'+i,patient:'p'+i,title:'Therapiesitzung',amount,status:'Offen',date:dateAt(-i),number:'RE-00'+(i+1)}));
  save(db,'findings',{id:'f0',patient:'p0',title:'Erstbefund',date:dateAt(-4),notes:'Ziele für die nächsten Sitzungen besprochen.'});
}
function updateDemoTimeline(db){
  if(setting(db,'anna-timeline-v2')) return;
  const appointment=get(db,'appointments','a0');
  const finding=get(db,'findings','f0');
  if(appointment?.patient==='p0'&&appointment.title==='Erstgespräch'&&finding?.patient==='p0'&&finding.title==='Erstbefund'){
    const previous=new Date(finding.date+'T12:00:00Z');
    previous.setUTCDate(previous.getUTCDate()-1);
    const later=new Date(finding.date+'T12:00:00Z');
    later.setUTCDate(later.getUTCDate()+4);
    if(appointment.date===later.toISOString().slice(0,10)){
      appointment.date=previous.toISOString().slice(0,10);
      save(db,'appointments',appointment);
    }
  }
  set(db,'anna-timeline-v2','1');
}
if(process.argv[2]==='create') {
  const [slug,name,user]=process.argv.slice(3);
  const password=process.env.PRACTICE_PASSWORD;
  if(!/^[a-z0-9-]{2,40}$/.test(slug||'') || slug.startsWith('demo-') || !name || !user || !password || password.length<12) throw Error('Praxiskennung, Praxisname, Benutzername und PRACTICE_PASSWORD (mindestens 12 Zeichen) erforderlich.');
  const id=randomUUID(), salt=randomBytes(16).toString('hex');
  database(id);
  registry.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run(id,slug,name,user,salt,scryptSync(password,salt,64).toString('hex'));
  console.log('Praxis angelegt.');
  process.exit();
}
if (!demo && !publicUrl?.startsWith('https://') && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(publicUrl||'')) throw Error('PUBLIC_URL muss HTTPS verwenden.');
app.disable('x-powered-by');
app.use('/api',(req,res,next)=>{
  res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  if(!['GET','HEAD'].includes(req.method)){
    const origin=req.headers.origin;
    const configured=publicUrl && new URL(publicUrl).origin;
    if((configured && origin && configured!==origin) ||
       (req.headers['sec-fetch-site']==='cross-site' && (!configured || configured!==origin))){
      return res.status(403).json({error:'Öffne Praxisraum über den direkten Vorschau-Link.'});
    }
  }
  next();
});
app.use(express.json({limit:'7mb'}));
const cookieOptions={httpOnly:true,secure:publicUrl?.startsWith('https://') || false,path:'/'};
const demoCookieOptions=cookieOptions.secure
  ? {...cookieOptions,sameSite:'none',partitioned:true}
  : {...cookieOptions,sameSite:'lax'};
function session(res,id,isDemo=false) {
  const token=randomBytes(32).toString('hex');
  registry.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(token),id,Date.now()+86400000*7);
  res.cookie(isDemo?'praxis_demo':'praxis_session',token,{...(isDemo?demoCookieOptions:{...cookieOptions,sameSite:'lax'}),maxAge:86400000*7});
}
app.use('/api',(req,res,next)=>{
  const candidates=(req.headers.cookie||'').split(';').map(part=>part.trim().match(/^(praxis_session|praxis_demo)=([a-f0-9]{64})$/)).filter(Boolean);
  for(const [,name,token] of candidates.sort((a,b)=>a[1]==='praxis_session'&&b[1]==='praxis_demo'?-1:a[1]===b[1]?0:1)){
    if(name==='praxis_demo' && !demo) continue;
    const hashed=digest(token);
    const account=registry.prepare('SELECT accounts.* FROM sessions JOIN accounts ON accounts.id=sessions.tenant WHERE token=? AND expires>?').get(hashed,Date.now());
    if(account && (account.hash || demo) && (name!=='praxis_demo'||!account.hash)){
      req.token=hashed;
      req.account=account;
      break;
    }
  }
  next();
});
const attempts = new Map();
app.post('/api/login',(req,res)=>{
  const key=req.ip;
  const previous=attempts.get(key);
  const count=previous?.until>Date.now()?previous.count+1:1;
  attempts.set(key,{count,until:count===1?Date.now()+60000:previous.until});
  if(count>8) return res.status(429).json({error:'Bitte warte eine Minute.'});
  const account=registry.prepare('SELECT * FROM accounts WHERE slug=? AND user=? AND hash IS NOT NULL').get(String(req.body.slug||''),String(req.body.user||''));
  const hash=scryptSync(String(req.body.password||'').slice(0,512),account?.salt||'temp-salt',64);
  if(!account || !timingSafeEqual(hash,Buffer.from(account.hash,'hex'))) return res.status(401).json({error:'Anmeldedaten ungültig.'});
  if(req.token) registry.prepare('DELETE FROM sessions WHERE token=?').run(req.token);
  res.clearCookie('praxis_demo',demoCookieOptions);
  session(res,account.id);
  res.json({ok:true});
});
app.post('/api/demo',(req,res)=>{
  if(!demo) return res.sendStatus(404);
  if(req.account) return res.json({ok:true});
  const id=randomUUID();
  seed(database(id));
  registry.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?)').run(id,'demo-'+id,'Praxis am Park','Lisa Wagner',null,null);
  session(res,id,true);
  res.json({ok:true});
});
app.get('/api/session',(req,res)=>res.json({demoAvailable:demo,account:req.account?{name:req.account.name,user:req.account.user,demo:!req.account.hash}:null}));
app.post('/api/logout',(req,res)=>{
  if(req.token) registry.prepare('DELETE FROM sessions WHERE token=?').run(req.token);
  res.clearCookie('praxis_session',cookieOptions);
  res.clearCookie('praxis_demo',demoCookieOptions);
  res.json({ok:true});
});
registerPublicQuestionnaires(app,registry,database,(db,id)=>get(db,'patients',id));
app.use('/api',(req,res,next)=>{
  if(!req.account) return res.status(401).json({error:'Bitte melde dich an.'});
  req.db=database(req.account.id);
  if(!req.account.hash) updateDemoTimeline(req.db);
  snapshotLegacyInvoices(req,{get,records,setting,set});
  next();
});
registerPrivateQuestionnaires(app,registry,(db,id)=>get(db,'patients',id),publicUrl);
registerBanking(app,records);
registerTariffs(app,get,berlin);
registerBillingSchedule(app,{records,setting,set,today:berlin,timestamp:berlinTimestamp});
registerInvoicePdf(app,{get,setting,set});
registerFakeMail(app,{get,setting});
registerInvoiceLifecycle(app,{get,save,records,setting,today:berlin});
const googleEnabled = Boolean(publicUrl && process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
const localTessdata=join(base,'tessdata');
const tessdata=process.env.OCR_TESSDATA_DIR || (existsSync(localTessdata)?localTessdata:undefined);
const tessdataArgs=tessdata?['--tessdata-dir',tessdata]:[];
let ocrLanguages='';
try{
  const available=execFileSync('tesseract',[...tessdataArgs,'--list-langs'],{encoding:'utf8',timeout:3000,stdio:['ignore','pipe','ignore']}).split(/\s+/);
  ocrLanguages=['deu','eng'].filter(language=>available.includes(language)).join('+');
}catch{}
const smsEnabled = Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM);
app.get('/api/data',(req,res)=>{
  const data=Object.fromEntries(sections.map(type=>[type,records(req.db,type)]));
  const photos=new Set(req.db.prepare('SELECT patient FROM photos').all().map(row=>row.patient));
  const smsStatus=new Map(req.db.prepare('SELECT * FROM shipments').all().map(row=>[row.appointment,row.status]));
  data.patients=data.patients.map(p=>({...p,photo:photos.has(p.id)}));
  data.appointments=data.appointments.map(a=>({...a,smsStatus:smsStatus.get(a.id)}));
  data.sessionPhotos=req.db.prepare('SELECT p.id,p.type,p.entry,p.mime,a.label FROM session_photos p LEFT JOIN questionnaire_attachments a ON a.photo=p.id ORDER BY p.rowid DESC').all();
  data.anamnesisScans=req.db.prepare('SELECT s.photo AS id,p.entry,s.status,s.text FROM anamnesis_scans s JOIN session_photos p ON p.id=s.photo ORDER BY p.rowid').all();
  const presentation=invoicePresentation(req.db,req.account,setting);
  data.settings={therapistName:presentation.name,practiceName:presentation.practiceName,ocrEnabled:!!ocrLanguages,googleEnabled:googleEnabled&&!!req.account.hash,googleConnected:!!setting(req.db,'google'),smsEnabled:smsEnabled&&!!req.account.hash,smsActive:setting(req.db,'sms')==='on'};
  res.json(data);
});
const fields={patients:['name','email','phone','birth','sms','iban','street','postcode','city','country'],appointments:['patient','date','time','title','duration','sms','notes'],findings:['patient','title','date','notes'],invoices:['patient','title','date','amount','status']};
app.post('/api/records/:type',(req,res)=>{
  const {type}=req.params;
  if(!sections.includes(type)) return res.sendStatus(404);
  const old=req.body.id ? get(req.db,type,String(req.body.id)) : null;
  if(req.body.id && !old) return res.sendStatus(404);
  if(type==='invoices'&&old&&!isDraftInvoice(old))return res.status(409).json({error:'Ausgestellte Rechnungen können nicht bearbeitet werden.'});
  const record={id:old?.id||randomUUID()};
  const addressLimits={street:160,postcode:20,city:100,country:100};
  for(const field of fields[type]) {
    const value=(['notes','iban'].includes(field)||Object.hasOwn(addressLimits,field))?req.body[field]??old?.[field]:req.body[field];
    record[field]=field==='sms'?value===true: ['amount','duration'].includes(field)?Number(value):String(value??'').trim().slice(0,addressLimits[field]??20000);
  }
  if(type==='findings'){
    if(old?.created||!old)record.created=old?.created??Date.now();
    const kind=old?old.kind:req.body.kind;
    if(['session','anamnesis','diagnosis'].includes(kind)) record.kind=kind;
    if(kind==='session'){
      const start=!old&&sessionStart();
      if(start&&!record.date)record.date=start.date;
      const time=req.body.time??old?.time??(start?start.time:'');
      if(typeof time!=='string'||(time&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))||(!old&&!time)){
        return res.status(400).json({error:'Bitte eine gültige Uhrzeit angeben.'});
      }
      if(time)record.time=time;
      if(old?.planned){
        if(req.body.complete===true&&record.date>berlin())return res.status(422).json({error:'Eine zukünftige Sitzung kann noch nicht dokumentiert werden.'});
        if(req.body.complete!==true)record.planned=true;
      }
      if(old?.title)record.title=old.title;
      else delete record.title;
      const input=req.body.duration??old?.duration??(old?undefined:defaultSessionDuration);
      const duration=input===undefined?undefined:Number(input);
      if(duration!==undefined&&!sessionDurations.includes(duration))return res.status(400).json({error:'Bitte eine Sitzungsdauer von 15, 30, 45, 50 oder 60 Minuten wählen.'});
      if(duration!==undefined)record.duration=duration;
      const therapy=req.body.therapy??old?.therapy??defaultTherapyType;
      if(!Object.hasOwn(therapyTypes,therapy))return res.status(400).json({error:'Bitte eine gültige Therapieart auswählen.'});
      record.therapy=therapy;
    }
    if(kind==='diagnosis'&&!record.notes) return res.status(400).json({error:'Bitte trage deine Dokumentation ein.'});
  }
  if(type==='appointments'&&old?.cancelled)record.cancelled=true;
  if(type==='appointments'||record.kind==='session')record.houseVisit=(req.body.houseVisit??old?.houseVisit)===true;
  if(type==='patients'){
    const consent=req.body.emailConsent;
    record.emailConsentAddress=consent===true?cleanEmail(record.email):consent===false?'':old?.emailConsentAddress||'';
    record.emailAlternate=consent===true?cleanEmail(req.body.emailAlternate):consent===false?'':old?.emailAlternate||'';
    if((consent===true&&!validEmail(record.emailConsentAddress))||(record.emailAlternate&&!validEmail(record.emailAlternate))){
      return res.status(400).json({error:'Bitte gültige E-Mail-Adressen für die Einwilligung angeben.'});
    }
    record.iban=normalizeIban(record.iban);
    if(record.iban&&!validIban(record.iban))return res.status(400).json({error:'Bitte eine gültige Patienten-IBAN eingeben.'});
    if(!record.name || record.name.length>150 || (record.sms && !/^\+[1-9]\d{6,14}$/.test(record.phone))) return res.status(400).json({error:'Bitte Name und bei SMS-Einwilligung eine internationale Rufnummer angeben.'});
    record.date=old?.date||berlin();
  } else {
    if((record.kind!=='session'&&!record.title) || !get(req.db,'patients',record.patient) || !/^\d{4}-\d{2}-\d{2}$/.test(record.date) || isNaN(Date.parse(record.date)) || new Date(record.date).toISOString().slice(0,10)!==record.date) return res.status(400).json({error:'Titel, Patient und gültiges Datum sind erforderlich.'});
  }
  if(type==='appointments' && (!/^([01]\d|2[0-3]):[0-5]\d$/.test(record.time) || !Number.isInteger(record.duration) || record.duration<5 || record.duration>480)) return res.status(400).json({error:'Uhrzeit oder Dauer sind ungültig.'});
  if(type==='invoices'){
    const mode=req.body.positionMode??old?.positionMode??'grouped';
    if(!Object.hasOwn(positionModes,mode)||record.status!=='Entwurf')return res.status(400).json({error:'Bitte als Entwurf speichern und anschließend ausstellen.'});
    record.positionMode=mode;
    const sessionIds=req.body.sessionIds??old?.sessionIds??[];
    if(!Array.isArray(sessionIds)||sessionIds.some(id=>typeof id!=='string')||new Set(sessionIds).size!==sessionIds.length) return res.status(400).json({error:'Ungültige Sitzungsauswahl.'});
    record.sessionIds=sessionIds;
    req.db.exec('BEGIN IMMEDIATE');
    try{
      const current=old&&get(req.db,type,old.id);
      if(old&&!current){req.db.exec('ROLLBACK');return res.sendStatus(404);}
      if(current&&!isDraftInvoice(current)){
        req.db.exec('ROLLBACK');
        return res.status(409).json({error:'Ausgestellte Rechnungen können nicht bearbeitet werden.'});
      }
      const currentDate=berlin();
      const sessions=sessionIds.map(id=>get(req.db,'findings',id));
      if(sessions.some(session=>!isDocumentedSession(session,record.patient,currentDate))){
        req.db.exec('ROLLBACK');
        return res.status(400).json({error:'Bitte nur dokumentierte Sitzungen dieses Patienten auswählen.'});
      }
      const billed=invoicedSessionIds(records(req.db,'invoices'),record.patient);
      if(sessionIds.some(id=>billed.has(id))){
        req.db.exec('ROLLBACK');
        return res.status(409).json({error:'Mindestens eine Sitzung wurde bereits verrechnet.'});
      }
      if(sessionIds.length){
        const priced=priceSessions(req.db,sessions);
        record.positions=priced.positions;
        record.amount=priced.totalCents/100;
      }else if(!old||old.sessionIds?.length){
        throw new TariffError('Bitte mindestens eine Sitzung auswählen.');
      }
      if(!Number.isFinite(record.amount)||record.amount<=0||record.amount>1000000)throw new TariffError('Der Rechnungsbetrag ist ungültig.');
      record.amount=Math.round(record.amount*100)/100;
      save(req.db,type,record);
      req.db.exec('COMMIT');
      return res.json(record);
    }catch(error){
      req.db.exec('ROLLBACK');
      if(error instanceof TariffError)return res.status(422).json({error:error.message});
      throw error;
    }
  }
  if(type==='appointments'&&!old&&req.body.quickBooking===true){
    const from=berlinTimestamp(record.date,record.time);
    const to=from+record.duration*60000;
    if(from<=Date.now()) return res.status(409).json({error:'Dieses Zeitfenster liegt bereits in der Vergangenheit.'});
    req.db.exec('BEGIN IMMEDIATE');
    try{
      const conflict=records(req.db,'appointments').some(item=>{
        if(item.cancelled) return false;
        const start=berlinTimestamp(item.date,item.time);
        return start<to&&start+item.duration*60000>from;
      });
      if(conflict){
        req.db.exec('ROLLBACK');
        return res.status(409).json({error:'Dieses Zeitfenster ist bereits belegt. Wähle eine andere Uhrzeit.'});
      }
      save(req.db,type,record);
      req.db.exec('COMMIT');
    }catch(error){req.db.exec('ROLLBACK');throw error;}
  }else{
    save(req.db,type,record);
  }
  res.json(record);
});
app.delete('/api/records/:type/:id',(req,res)=>{
  const {type,id}=req.params;
  if(!sections.includes(type))return res.sendStatus(404);
  req.db.exec('BEGIN IMMEDIATE');
  try{
    const entry=get(req.db,type,id);
    if(!entry){req.db.exec('ROLLBACK');return res.sendStatus(404);}
    if(type==='patients'&&req.db.prepare(`SELECT 1 FROM records
      WHERE type IN ('findings','invoices') AND json_extract(body,'$.patient')=? LIMIT 1`).get(id)){
      req.db.exec('ROLLBACK');
      return res.status(409).json({error:'Diese Patientenakte enthält Verlaufseinträge oder Rechnungen und kann nicht gelöscht werden.'});
    }
    if(type==='invoices'&&!isDraftInvoice(entry)){
      req.db.exec('ROLLBACK');
      return res.status(409).json({error:'Ausgestellte Rechnungen können nicht gelöscht werden.'});
    }
    if(type==='findings'){
      if(entry?.kind==='session'){
        const invoices=records(req.db,'invoices');
        const billed=invoicedSessionIds(invoices,entry.patient).has(id);
        const inDraft=draftSessionIds(invoices,entry.patient).has(id);
        if(billed||inDraft){
          req.db.exec('ROLLBACK');
          return res.status(409).json({error:billed?'Diese Sitzung ist bereits verrechnet.':'Entferne die Sitzung zuerst aus dem Rechnungsentwurf.'});
        }
      }
    }
    req.db.prepare('DELETE FROM records WHERE type=? AND id=?').run(type,id);
    if(type==='invoices')req.db.prepare('DELETE FROM bank_prepayments WHERE invoice=?').run(id);
    if(type==='patients'){
      const appointmentIds=`SELECT id FROM records WHERE type='appointments' AND json_extract(body,'$.patient')=?`;
      req.db.prepare(`DELETE FROM session_photos WHERE type='appointments' AND entry IN (${appointmentIds})`).run(id);
      req.db.prepare(`DELETE FROM shipments WHERE appointment IN (${appointmentIds})`).run(id);
      req.db.prepare(`DELETE FROM records WHERE id IN (${appointmentIds}) AND type='appointments'`).run(id);
      req.db.prepare('DELETE FROM photos WHERE patient=?').run(id);
      req.db.prepare('DELETE FROM questionnaire_responses WHERE patient=?').run(id);
      req.db.prepare('DELETE FROM questionnaire_invitations WHERE patient=?').run(id);
      if(req.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='anamnesis_templates'").get()){
        req.db.prepare('DELETE FROM anamnesis_templates WHERE patient=?').run(id);
      }
    }
    if(['appointments','findings'].includes(type)) req.db.prepare('DELETE FROM session_photos WHERE type=? AND entry=?').run(type,id);
    if(type==='appointments')req.db.prepare('DELETE FROM shipments WHERE appointment=?').run(id);
    if(type==='findings') req.db.prepare("DELETE FROM questionnaire_responses WHERE json_extract(body,'$.entry')=?").run(id);
    req.db.exec('COMMIT');
  }catch(error){req.db.exec('ROLLBACK');throw error;}
  res.json({ok:true});
});
function validPhoto(mime,bytes){
  if(mime==='image/jpeg') return bytes.subarray(0,3).equals(Buffer.from('ffd8ff','hex'));
  if(mime==='image/png') return bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'));
  if(mime==='image/webp') return bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP';
  return false;
}
function readPhoto(req,res){
  const match=String(req.body.image||'').match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if(!match) {res.status(400).json({error:'Bitte JPEG, PNG oder WebP wählen.'});return null;}
  const bytes=Buffer.from(match[2],'base64');
  if(bytes.length>5*1024*1024 || !validPhoto(match[1],bytes)) {res.status(400).json({error:'Ungültiges Foto oder Datei größer als 5 MB.'});return null;}
  return {mime:match[1],bytes};
}
app.post('/api/photo/:id',(req,res)=>{
  if(!get(req.db,'patients',req.params.id)) return res.sendStatus(404);
  const photo=readPhoto(req,res);
  if(!photo) return;
  req.db.prepare('INSERT OR REPLACE INTO photos VALUES (?,?,?)').run(req.params.id,photo.mime,photo.bytes);
  res.json({ok:true});
});
app.get('/api/photo/:id',(req,res)=>{
  const photo=req.db.prepare('SELECT * FROM photos WHERE patient=?').get(req.params.id);
  if(!photo) return res.sendStatus(404);
  res.type(photo.mime).send(Buffer.from(photo.bytes));
});
app.delete('/api/photo/:id',(req,res)=>{
  req.db.prepare('DELETE FROM photos WHERE patient=?').run(req.params.id);
  res.json({ok:true});
});

app.post('/api/session-photos/:type/:entry',(req,res)=>{
  const {type,entry}=req.params;
  if(!['appointments','findings'].includes(type)||!get(req.db,type,entry)) return res.sendStatus(404);
  const photo=readPhoto(req,res);
  if(!photo) return;
  const id=randomUUID();
  req.db.prepare('INSERT INTO session_photos VALUES (?,?,?,?,?)').run(id,type,entry,photo.mime,photo.bytes);
  res.status(201).json({id,type,entry});
});
app.get('/api/session-photos/:id',(req,res)=>{
  const photo=req.db.prepare('SELECT p.mime,p.bytes,a.label FROM session_photos p LEFT JOIN questionnaire_attachments a ON a.photo=p.id WHERE p.id=?').get(req.params.id);
  if(!photo) return res.sendStatus(404);
  if(photo.mime==='application/pdf'){
    const edition=photo.label?.match(/(Kurzfassung|Langfassung)\.pdf$/)?.[1];
    const filename='Anamnese-Fragebogen'+(edition?'-'+edition:'')+'.pdf';
    res.set({'Content-Disposition':'inline; filename="'+filename+'"','Referrer-Policy':'no-referrer'});
  }
  res.type(photo.mime).send(Buffer.from(photo.bytes));
});
app.delete('/api/session-photos/:id',(req,res)=>{
  if(!req.db.prepare('DELETE FROM session_photos WHERE id=?').run(req.params.id).changes) return res.sendStatus(404);
  res.json({ok:true});
});

function runLocalOcr(bytes){
  return new Promise((resolveText,reject)=>{
    const args=['stdin','stdout',...tessdataArgs,'-l',ocrLanguages,'--psm','3'];
    const processOcr=execFile('tesseract',args,{
      encoding:'utf8',timeout:25000,killSignal:'SIGKILL',maxBuffer:512*1024,
      env:{...process.env,OMP_THREAD_LIMIT:'1'}
    },(error,stdout)=>error?reject(error):resolveText(stdout));
    processOcr.stdin.on('error',reject);
    processOcr.stdin.end(bytes);
  });
}
async function recognizeScan(db,id,bytes){
  if(!ocrLanguages)return 'disabled';
  let status='failed',text='';
  try{
    text=(await runLocalOcr(bytes)).trim().slice(0,50000);
    status=text?'recognized':'empty';
  }catch{}
  db.prepare("UPDATE anamnesis_scans SET status=?,text=? WHERE photo=? AND status NOT IN ('corrected','recognized')").run(status,text,id);
  return status;
}
app.post('/api/anamnesis-scans/:entry',express.raw({type:'image/*',limit:'7mb'}),async(req,res)=>{
  const {entry}=req.params;
  if(get(req.db,'findings',entry)?.kind!=='anamnesis')return res.sendStatus(404);
  const bytes=req.body,mime=req.get('Content-Type');
  if(!Buffer.isBuffer(bytes)||!validPhoto(mime,bytes))return res.status(400).json({error:'Bitte einen Scan als JPEG, PNG oder WebP auswählen.'});
  const id=randomUUID();
  req.db.exec('BEGIN');
  try{
    req.db.prepare("INSERT INTO session_photos VALUES (?,'findings',?,?,?)").run(id,entry,mime,bytes);
    req.db.prepare('INSERT INTO anamnesis_scans VALUES (?,?,?)').run(id,ocrLanguages?'pending':'disabled','');
    req.db.exec('COMMIT');
  }catch(error){req.db.exec('ROLLBACK');throw error;}
  const status=await recognizeScan(req.db,id,bytes);
  res.status(201).json({id,status});
});
app.post('/api/anamnesis-scans/:id/recognize',async(req,res)=>{
  const {id}=req.params;
  const scan=req.db.prepare('SELECT s.status,p.bytes FROM anamnesis_scans s JOIN session_photos p ON p.id=s.photo WHERE s.photo=?').get(id);
  if(!scan)return res.sendStatus(404);
  if(!ocrLanguages)return res.status(503).json({error:'Schrifterkennung ist noch nicht eingerichtet.'});
  if(['recognized','corrected'].includes(scan.status))return res.json({status:scan.status});
  res.json({status:await recognizeScan(req.db,id,scan.bytes)});
});
app.put('/api/anamnesis-scans/:id/text',(req,res)=>{
  if(typeof req.body?.text!=='string'||req.body.text.length>50000)return res.status(400).json({error:'Bitte einen Scantext mit höchstens 50.000 Zeichen eingeben.'});
  const updated=req.db.prepare("UPDATE anamnesis_scans SET text=?,status='corrected' WHERE photo=?").run(req.body.text,req.params.id);
  if(!updated.changes)return res.sendStatus(404);
  res.json({ok:true});
});

const oauthStates=new Map();
const callbackUrl=()=>new URL('/api/google/callback',publicUrl).href;
app.get('/api/google/connect',(req,res)=>{
  if(!googleEnabled||!req.account.hash) return res.sendStatus(403);
  const state=randomBytes(32).toString('hex');
  const verifier=randomBytes(32).toString('base64url');
  oauthStates.set(state,{token:req.token,verifier,expires:Date.now()+600000});
  const params=new URLSearchParams({client_id:process.env.GOOGLE_CLIENT_ID,redirect_uri:callbackUrl(),response_type:'code',scope:'https://www.googleapis.com/auth/calendar.events.freebusy',access_type:'offline',prompt:'consent',state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'});
  res.redirect('https://accounts.google.com/o/oauth2/v2/auth?'+params);
});
async function googleToken(params){
  const response=await fetch('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({...params,client_id:process.env.GOOGLE_CLIENT_ID,client_secret:process.env.GOOGLE_CLIENT_SECRET}),signal:AbortSignal.timeout(10000)});
  if(!response.ok) throw Error('Google-Anmeldung fehlgeschlagen.');
  return response.json();
}
app.get('/api/google/callback',async(req,res)=>{
  const state=oauthStates.get(req.query.state);
  oauthStates.delete(req.query.state);
  if(!googleEnabled||!state||state.token!==req.token||state.expires<Date.now()||!req.query.code) return res.redirect('/?google=error');
  try{
    const tokens=await googleToken({code:String(req.query.code),code_verifier:state.verifier,redirect_uri:callbackUrl(),grant_type:'authorization_code'});
    if(!tokens.refresh_token) return res.redirect('/?google=error');
    set(req.db,'google',tokens.refresh_token);
    res.redirect('/?google=connected');
  }catch{res.redirect('/?google=error');}
});
app.delete('/api/google',(req,res)=>{
  req.db.prepare("DELETE FROM settings WHERE key='google'").run();
  res.json({ok:true});
});
app.get('/api/google/busy',async(req,res)=>{
  const token=setting(req.db,'google');
  const start=new Date(String(req.query.start)), end=new Date(String(req.query.end));
  if(!googleEnabled||!token) return res.sendStatus(404);
  if(!Number.isFinite(end-start)||end<=start||end-start>14*86400000) return res.sendStatus(400);
  const auth=await googleToken({refresh_token:token,grant_type:'refresh_token'});
  const response=await fetch('https://www.googleapis.com/calendar/v3/freeBusy',{method:'POST',headers:{Authorization:'Bearer '+auth.access_token,'Content-Type':'application/json'},body:JSON.stringify({timeMin:start.toISOString(),timeMax:end.toISOString(),items:[{id:'primary'}]}),signal:AbortSignal.timeout(10000)});
  if(!response.ok) return res.status(502).json({error:'Google-Kalender nicht erreichbar.'});
  const calendar=(await response.json()).calendars?.primary;
  if(!calendar||calendar.errors?.length) return res.status(502).json({error:'Google-Kalender konnte nicht gelesen werden.'});
  res.json(calendar.busy||[]);
});
app.post('/api/sms',(req,res)=>{
  if(!smsEnabled||!req.account.hash) return res.status(400).json({error:'Für den Versand fehlen SMS-Zugangsdaten.'});
  set(req.db,'sms',req.body.active===true?'on':'off');
  res.json({ok:true});
});
function berlinTimestamp(date,time){
  const target=Date.parse(date+'T'+time+':00Z');
  const format=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin',dateStyle:'short',timeStyle:'medium'});
  let result=target;
  for(let i=0;i<2;i++) result+=target-Date.parse(format.format(new Date(result)).replace(' ','T')+'Z');
  return result;
}
async function sendReminders(){
  if(!smsEnabled) return;
  for(const {id} of registry.prepare('SELECT id FROM accounts WHERE hash IS NOT NULL').all()){
    const db=database(id);
    if(setting(db,'sms')!=='on') continue;
    for(const appointment of records(db,'appointments')){
      if(!appointment.sms||appointment.cancelled) continue;
      const until=berlinTimestamp(appointment.date,appointment.time)-Date.now();
      const p=get(db,'patients',appointment.patient);
      if(until<=0||until>86400000||!p?.sms||!/^\+[1-9]\d{6,14}$/.test(p.phone)) continue;
      if(!db.prepare("INSERT OR IGNORE INTO shipments VALUES (?,'Wird gesendet')").run(appointment.id).changes) continue;
      let status='Versand unklar';
      try{
        const sid=process.env.TWILIO_ACCOUNT_SID;
        const response=await fetch('https://api.twilio.com/2010-04-01/Accounts/'+encodeURIComponent(sid)+'/Messages.json',{method:'POST',headers:{Authorization:'Basic '+Buffer.from(sid+':'+process.env.TWILIO_AUTH_TOKEN).toString('base64')},body:new URLSearchParams({To:p.phone,From:process.env.TWILIO_FROM,Body:'Terminerinnerung: '+appointment.date.split('-').reverse().join('.')+' um '+appointment.time+' Uhr.'}),signal:AbortSignal.timeout(10000)});
        status=response.ok?'An Anbieter übergeben':response.status<500?'Versand fehlgeschlagen':'Versand unklar';
      }catch{}
      db.prepare('UPDATE shipments SET status=? WHERE appointment=?').run(status,appointment.id);
    }
  }
}
setInterval(()=>sendReminders().catch(()=>console.error('SMS-Lauf fehlgeschlagen.')),60000).unref();
app.use('/api',(req,res)=>res.sendStatus(404));
if(existsSync('dist/index.html')){
  app.get('/fragebogen',(req,res)=>{
    res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex'});
    res.sendFile(resolve('dist/index.html'));
  });
  app.use(express.static('dist'));
  app.get('/',(req,res)=>res.sendFile(resolve('dist/index.html')));
}
app.use((error,req,res,next)=>{
  if(res.headersSent) return next(error);
  if(error.type==='entity.too.large'&&req.path.startsWith('/api/banking/')) return res.status(413).json({error:'Die CSV-Datei darf höchstens 5 MB groß sein.'});
  if(error.type==='entity.too.large') return res.status(413).json({error:'Die Datei ist zu groß. Scanbilder dürfen bis zu 7 MB groß sein.'});
  if(error.status===400) return res.status(400).json({error:'Ungültige Anfrage.'});
  res.status(500).json({error:'Die Anfrage konnte nicht abgeschlossen werden.'});
});
app.listen(Number(process.env.PORT||3000),process.env.PRACTICE_BIND_ADDRESS||'0.0.0.0',()=>console.log('Praxisraum bereit'));
