import {cleanEmail,validEmail} from './mail-policy.js';
import {registerFakeMail} from './fake-mail.js';
import {registerPublicDownloads,pruneDownloads,registerInvoiceDelivery} from './invoice-delivery.js';
import {registerBillingSchedule} from './billing-schedule.js';
import {registerInvoiceLifecycle,snapshotLegacyInvoices} from './invoice-lifecycle.js';
import {invoicePresentation,registerInvoicePdf} from './invoice-pdf.js';
import {registerTariffs,priceSessions,TariffError} from './tariffs.js';
import {therapyTypes,defaultTherapyType,positionModes,prepareInvoiceRows} from './tariff-types.js';
import {isDraftInvoice,invoicedSessionIds,draftSessionIds,isBillableSession,sessionDurations,defaultSessionDuration,sessionStart} from './invoice-units.js';
import {normalizeIban,validIban,registerBanking} from './banking.js';
import {registerCardPayments,cardPaymentSummary} from './payments/routes.js';
import {pricePrescription,PrescriptionBillingError} from './prescription-billing.js';
import {prescriptionService} from './prescription-types.js';
import {prescriptions} from './prescriptions.js';
import {registerDocuments} from './documents.js';
import {registerPublicQuestionnaires, registerPrivateQuestionnaires} from './questionnaires.js';
import {openRegistry} from './db/registry.js';
import {tenantPool,records as recordStore,RevisionConflictError,settings,secrets,patientPhotos,sessionPhotos,anamnesisScans,shipments,smsJobs} from './db/tenant.js';
import {publicUser} from './db/registry.js';
import {audit} from './db/audit.js';
import {rates} from './db/billing.js';
import {hashPassword,verifyPassword,passwordProblem} from './auth/passwords.js';
import {verifyCode} from './auth/totp.js';
import {roles,can} from './auth/roles.js';
import {permissionFor,validUsername,registerAccount,registerUsers} from './auth/routes.js';
import {isLocked,unlockWithPassword,unlockWithRecovery,processInbox,resumeSwitch,registerEncryption,EncryptionError,enable as enableEncryption,finishSwitchNow} from './encryption.js';
import {inbox} from './db/keyring.js';
import {vault} from './crypto/vault.js';
import {loadProfile,ProfileError,hostName} from './config/profile.js';
import {loadServerKey,ServerKeyError} from './crypto/server-key.js';
import {encryptionState} from './db/fields.js';
import {createServer as createHttpsServer} from 'node:https';
import {readFileSync} from 'node:fs';
import express from 'express';
import {randomUUID, randomBytes, createHash, timingSafeEqual} from 'node:crypto';
import {mkdirSync, existsSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {execFile, execFileSync} from 'node:child_process';

const app = express();
// Betriebsprofil: Fehler in der Konfiguration beenden den Start mit einer
// verständlichen Meldung statt eines Stacktraces.
function fatal(error){
  if(error instanceof ProfileError||error instanceof ServerKeyError){console.error(error.message);process.exit(1);}
  throw error;
}
let profile,serverKey;
try{profile=loadProfile();}catch(error){fatal(error);}
const demo = profile.demo;
const publicUrl = profile.publicUrl;
const base = profile.dataDir;
mkdirSync(base,{recursive:true,mode:0o700});
process.umask(0o077);
try{serverKey=loadServerKey(profile.serverKeyFile,{create:profile.createServerKey});}catch(error){fatal(error);}
const registry = openRegistry(base,{serverKey});
registry.users.sealPlainTotp();
const database = tenantPool(base);
const sections = ['patients','appointments','findings','invoices'];
const berlin = (date=new Date()) => new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin'}).format(date);
const dateAt = offset => berlin(new Date(Date.now()+offset*86400000));
// Kurzformen für die Fachmodule, die diese Funktionen als Abhängigkeiten erhalten.
const records = recordStore.all;
const get = recordStore.get;
const save = recordStore.save;
const setting = settings.get;
const set = settings.set;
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
  [[0,120],[1,95],[2,180]].forEach(([i,amount])=>save(db,'invoices',{id:'i'+i,patient:'p'+i,title:'Behandlung',amount,status:'Offen',date:dateAt(-i),number:'RE-00'+(i+1)}));
  save(db,'findings',{id:'f0',patient:'p0',title:'Erstbefund',date:dateAt(-4),notes:'Ziele für die nächsten Behandlungen besprochen.'});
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
const cli=process.argv[2];
// Legt eine Praxis samt Praxisleitung an. Im SaaS wird die Verschlüsselung
// sofort eingeschaltet; der Wiederherstellungsschlüssel wird einmal ausgegeben.
function createPractice({slug,name,username,displayName=username,password,encrypt}){
  const id=randomUUID();
  const db=database(id);
  const owner=registry.accounts.create({id,slug,name,owner:{username,displayName,...hashPassword(password)}});
  let recoveryKey=null;
  if(encrypt||profile.encryptionRequired){
    recoveryKey=enableEncryption(db,owner,password);
    finishSwitchNow(db);
  }
  return {id,owner,recoveryKey};
}
const slugFor=name=>name.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/ß/g,'ss').replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,40).replace(/-+$/,'');
if(['create','reset-password','reset-mfa','enable-encryption'].includes(cli)) {
  const [slug,name,user]=process.argv.slice(3);
  const password=process.env.PRACTICE_PASSWORD;
  const fail=message=>{console.error(message);process.exit(1);};
  if(cli==='create'){
    if(!/^[a-z0-9-]{2,40}$/.test(slug||'') || slug.startsWith('demo-') || !name || !validUsername(user) || passwordProblem(password)) fail('Praxiskennung, Praxisname, Benutzername und PRACTICE_PASSWORD (mindestens 12 Zeichen) erforderlich.');
    if(profile.singlePractice&&registry.accounts.practices().length) fail('Im Profil '+profile.name+' gibt es genau eine Praxis, und sie ist bereits angelegt.');
    if(registry.accounts.bySlug(slug)) fail('Diese Praxiskennung ist bereits vergeben.');
    const {recoveryKey}=createPractice({slug,name,username:user,password,encrypt:process.env.ENCRYPT==='1'});
    console.log('Praxis angelegt.');
    if(recoveryKey)console.log('Verschlüsselung eingeschaltet. Wiederherstellungsschlüssel (getrennt verwahren, wird nicht erneut angezeigt):\n'+recoveryKey);
  }else{
    // Notfallzugang über die Kommandozeile: npm start -- reset-password <praxis> <benutzer>.
    // Mit nur einer Praxis (local, lan) genügt der Benutzername.
    const single=profile.singlePractice&&slug&&!name;
    const username=single?slug:name;
    const account=single?registry.accounts.practices()[0]:registry.accounts.bySlug(slug||'');
    const target=account&&registry.users.list(account.id).find(item=>item.username===username);
    if(!target) fail('Praxis oder Benutzer nicht gefunden.');
    if(cli==='reset-password'){
      if(passwordProblem(password)) fail('PRACTICE_PASSWORD mit mindestens 12 Zeichen erforderlich.');
      registry.users.setPassword(target.id,hashPassword(password),{mustChange:true});
      console.log('Passwort gesetzt. Es muss bei der nächsten Anmeldung geändert werden.');
    }else if(cli==='reset-mfa'){
      registry.users.disableTotp(target.id);
      console.log('Zwei-Faktor-Anmeldung entfernt.');
    }else{
      // Für bestehende Praxen vor dem Wechsel ins Profil saas.
      if(!verifyPassword(password,target)) fail('PRACTICE_PASSWORD muss das Passwort dieses Benutzers sein.');
      const db=database(account.id);
      try{
        const recoveryKey=enableEncryption(db,target,password);
        finishSwitchNow(db);
        console.log('Verschlüsselung eingeschaltet. Wiederherstellungsschlüssel (getrennt verwahren, wird nicht erneut angezeigt):\n'+recoveryKey);
      }catch(error){fail(error.message);}
    }
  }
  process.exit();
}
// Im SaaS startet der Server nur, wenn alle Praxen verschlüsselt sind.
if(profile.encryptionRequired){
  const plain=registry.accounts.practices().filter(account=>{
    const {mode,switching}=encryptionState(database(account.id));
    return mode!=='aead'&&switching!=='aead';
  });
  if(plain.length){
    console.error('Im Profil saas muss jede Praxis verschlüsselt sein. Nicht verschlüsselt: '+plain.map(account=>account.slug).join(', ')+
      '\nEinschalten mit: PRACTICE_PASSWORD=… npm start -- enable-encryption <praxis> <benutzer>');
    process.exit(1);
  }
}
// Ersteinrichtung über die Oberfläche (local und lan), solange es keine
// Praxis gibt. Im Praxisnetz schützt ein Code aus der Serverkonsole davor,
// dass jemand anderer im Netz die Einrichtung zuerst abschließt.
const setupNeeded=()=>profile.setup!=='cli'&&registry.accounts.practices().length===0;
let setupCode=setupNeeded()&&profile.setup==='code'
  ? Array.from({length:3},()=>randomBytes(3).readUIntBE(0,3).toString().padStart(6,'0').slice(-6)).join('-')
  : null;
app.disable('x-powered-by');
// Profil local: nur Aufrufe über localhost, damit eine fremde Website den
// lokalen Server nicht per DNS-Rebinding unter eigenem Namen ansprechen kann.
if(profile.allowedHosts)app.use((req,res,next)=>profile.allowedHosts.has(hostName(req.headers.host))?next():res.status(421).type('text').send('Praxisraum ist nur über localhost erreichbar.'));
app.use('/api',(req,res,next)=>{
  res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  if(!['GET','HEAD'].includes(req.method)){
    const origin=req.headers.origin;
    const configured=publicUrl && new URL(publicUrl).origin;
    if((configured && origin && configured!==origin) ||
       (req.headers['sec-fetch-site']==='cross-site' && (!configured || configured!==origin))){
      return res.status(403).json({error:configured?'Öffne Praxisraum über '+configured+'.':'Öffne Praxisraum über den direkten Vorschau-Link.'});
    }
  }
  next();
});
app.use(express.json({limit:'7mb'}));
const cookieOptions={httpOnly:true,secure:publicUrl?.startsWith('https://') || false,path:'/'};
const demoCookieOptions=cookieOptions.secure
  ? {...cookieOptions,sameSite:'none',partitioned:true}
  : {...cookieOptions,sameSite:'lax'};
function session(res,userId,isDemo=false) {
  const token=randomBytes(32).toString('hex');
  registry.sessions.create(digest(token),userId,Date.now()+86400000*7);
  res.cookie(isDemo?'praxis_demo':'praxis_session',token,{...(isDemo?demoCookieOptions:{...cookieOptions,sameSite:'lax'}),maxAge:86400000*7});
}
app.use('/api',(req,res,next)=>{
  const candidates=(req.headers.cookie||'').split(';').map(part=>part.trim().match(/^(praxis_session|praxis_demo)=([a-f0-9]{64})$/)).filter(Boolean);
  for(const [,name,token] of candidates.sort((a,b)=>a[1]==='praxis_session'&&b[1]==='praxis_demo'?-1:a[1]===b[1]?0:1)){
    if(name==='praxis_demo' && !demo) continue;
    const hashed=digest(token);
    const found=registry.sessions.lookup(hashed);
    if(found && (!found.account.demo || demo) && (name!=='praxis_demo'||found.account.demo)){
      req.token=hashed;
      req.user=found.user;
      // req.account.user bleibt für die Fachmodule der Anzeigename des Benutzers.
      req.account={...found.account,user:found.user.display_name};
      break;
    }
  }
  next();
});
// Protokolliert Aufrufe einer Praxis ohne Inhalte: Pfad mit Platzhaltern statt IDs.
const idSegment=/^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32,64}(?::\d+)?)$/i;
function auditEntry(db,req,status,route){
  const segments=(route??req.originalUrl.split('?')[0].replace(/^\/api(?=\/|$)/,'')).split('/');
  const target=[...segments].reverse().find(segment=>idSegment.test(segment))||null;
  try{
    audit.log(db,{user:req.user?.id,userName:req.user?.display_name,role:req.user?.role,method:req.method,
      route:'/api'+segments.map(segment=>idSegment.test(segment)?':id':segment).join('/'),target,status});
  }catch(error){console.error('Zugriffsprotokoll konnte nicht geschrieben werden.');}
}
// Fehlversuche je IP-Adresse und je Benutzerkonto innerhalb einer Minute.
// Erfolgreiche Anmeldungen zählen nicht, damit mehrere Personen hinter einer
// gemeinsamen Adresse (Praxisnetz) sich nicht gegenseitig aussperren.
const failures=new Map();
const failureLimits={ip:30,login:8};
function failureCount(key){
  const entry=failures.get(key);
  return entry?.until>Date.now()?entry.count:0;
}
function recordFailure(key){
  const entry=failures.get(key);
  failures.set(key,entry?.until>Date.now()?{...entry,count:entry.count+1}:{count:1,until:Date.now()+60000});
  if(failures.size>10000)for(const [name,value] of failures)if(value.until<=Date.now())failures.delete(name);
}
app.post('/api/login',(req,res)=>{
  const slug=String(req.body.slug||''),username=String(req.body.user||'');
  const keys={ip:'ip:'+req.ip,login:'login:'+slug+'\n'+username};
  if(failureCount(keys.ip)>=failureLimits.ip||failureCount(keys.login)>=failureLimits.login){
    return res.status(429).json({error:'Zu viele Fehlversuche. Bitte warte eine Minute.'});
  }
  const fail=()=>{recordFailure(keys.ip);recordFailure(keys.login);};
  // Mit nur einer Praxis (local, lan) entfällt die Praxiskennung beim Login.
  const user=registry.users.findLogin(profile.singlePractice&&!slug?registry.accounts.practices()[0]?.slug??'':slug,username);
  const logLogin=(status,what)=>{ if(user){ const db=database(user.tenant); auditEntry(db,{...req,user,method:'POST'},status,'/'+what); } };
  if(!verifyPassword(req.body.password,user)){
    fail();
    logLogin(401,'login');
    return res.status(401).json({error:'Anmeldedaten ungültig.'});
  }
  if(user.totp_secret){
    if(!req.body.code) return res.status(401).json({error:'Bitte gib den Code aus deiner Authenticator-App ein.',mfaRequired:true});
    let secret;
    try{secret=registry.users.totpSecret(user);}
    catch(error){console.error(error.message);return res.status(500).json({error:'Die Zwei-Faktor-Anmeldung ist auf diesem Server nicht lesbar. Bitte die Administration verständigen (reset-mfa).'});}
    const counter=verifyCode(secret,req.body.code,{lastCounter:user.totp_last});
    if(counter===null||!registry.users.useTotp(user.id,counter)){
      fail();
      logLogin(401,'login/mfa');
      return res.status(401).json({error:'Der Code ist ungültig oder wurde bereits verwendet.',mfaRequired:true});
    }
  }
  if(req.token) registry.sessions.delete(req.token);
  registry.sessions.prune();
  res.clearCookie('praxis_demo',demoCookieOptions);
  session(res,user.id);
  logLogin(200,'login');
  // Entsperrt die Praxisdaten mit dem Passwort (nur bei eingeschalteter Verschlüsselung).
  const unlocked=unlockWithPassword(database(user.tenant),user,String(req.body.password));
  res.json({ok:true,mustChangePassword:user.must_change_password===1,locked:!unlocked});
});
app.post('/api/demo',(req,res)=>{
  if(!demo) return res.sendStatus(404);
  if(req.account) return res.json({ok:true});
  const id=randomUUID();
  seed(database(id));
  const owner=registry.accounts.create({id,slug:'demo-'+id,name:'Praxis am Park',demo:true,owner:{username:'lisa.wagner',displayName:'Lisa Wagner'}});
  // Für Tests: Demo mit eingeschalteter Verschlüsselung. Der Schlüssel bleibt
  // nur im Speicher, solange die Demo-Sitzung besteht.
  if(process.env.DEMO_ENCRYPTED==='1'){
    const db=database(id);
    enableEncryption(db,owner,randomBytes(24).toString('base64url'));
    finishSwitchNow(db);
  }
  session(res,owner.id,true);
  res.json({ok:true});
});
app.post('/api/setup',(req,res)=>{
  if(!setupNeeded())return res.status(409).json({error:'Die Praxis ist bereits eingerichtet.'});
  if(failureCount('ip:'+req.ip)>=failureLimits.ip)return res.status(429).json({error:'Zu viele Fehlversuche. Bitte warte eine Minute.'});
  const {code,practiceName,username,displayName,password,encrypt}=req.body||{};
  if(setupCode){
    const given=Buffer.from(String(code||'').replace(/\s/g,'')), expected=Buffer.from(setupCode);
    if(given.length!==expected.length||!timingSafeEqual(given,expected)){
      recordFailure('ip:'+req.ip);
      return res.status(403).json({error:'Der Einrichtungscode stimmt nicht. Er steht in der Konsole des Servers.'});
    }
  }
  const name=typeof practiceName==='string'?practiceName.trim():'';
  const shown=typeof displayName==='string'&&displayName.trim()?displayName.trim():username;
  if(!name||name.length>150||/[\r\n]/.test(name))return res.status(400).json({error:'Bitte den Namen der Praxis angeben.'});
  if(!validUsername(username))return res.status(400).json({error:'Der Benutzername darf Buchstaben, Ziffern sowie . _ @ - enthalten (2 bis 60 Zeichen).'});
  if(typeof shown!=='string'||shown.length>150||/[\r\n]/.test(shown))return res.status(400).json({error:'Der Anzeigename ist ungültig.'});
  const problem=passwordProblem(password);
  if(problem)return res.status(400).json({error:problem});
  const slug=slugFor(name).length>=2?slugFor(name):'praxis';
  const {id,owner,recoveryKey}=createPractice({slug,name,username,displayName:shown,password,encrypt:encrypt===true});
  setupCode=null;
  session(res,owner.id);
  auditEntry(database(id),{...req,user:owner},201,'/setup');
  res.status(201).json({ok:true,recoveryKey});
});
// Zwei-Faktor-Pflicht: im SaaS immer, sonst wenn die Praxis sie verlangt.
const mfaRequired=account=>!account.demo&&(profile.mfaRequired||account.mfa_required===1);
const sessionInfo=req=>req.user?{
  name:req.account.name,user:req.user.display_name,demo:req.account.demo,...publicUser(req.user),
  locked:isLocked(database(req.account.id)),
  mfaSetupRequired:mfaRequired(req.account)&&!req.user.totp_secret,
  roleLabel:roles[req.user.role].label,permissions:roles[req.user.role].permissions
}:null;
app.get('/api/session',(req,res)=>{
  const practices=profile.singlePractice?registry.accounts.practices():[];
  res.json({demoAvailable:demo,account:sessionInfo(req),profile:profile.name,
    // Einzelpraxis: Login ohne Praxiskennung, Name für die Anmeldeseite.
    practice:practices[0]?{name:practices[0].name}:null,singlePractice:profile.singlePractice,
    setup:setupNeeded()?{code:Boolean(setupCode)}:null});
});
app.post('/api/logout',(req,res)=>{
  if(req.token){
    registry.sessions.delete(req.token);
    auditEntry(database(req.account.id),req,200);
    lockIdle(req.account.id);
  }
  res.clearCookie('praxis_session',cookieOptions);
  res.clearCookie('praxis_demo',demoCookieOptions);
  res.json({ok:true});
});
// Ohne gültige Sitzung einer Praxis wird ihr Schlüssel aus dem Speicher entfernt.
function lockIdle(tenant){
  if(vault.isUnlocked(tenant)&&!registry.sessions.activeInTenant(tenant))vault.lock(tenant);
}
setInterval(()=>{for(const tenant of vault.tenants())lockIdle(tenant);},60000).unref();
// Zugriffsprotokoll nach Ablauf der Aufbewahrungsfrist löschen (täglich).
function pruneAudit(){
  const before=Date.now()-profile.auditRetentionDays*86400000;
  for(const account of registry.accounts.practices()){
    try{audit.prune(database(account.id),before);}catch{console.error('Aufräumen des Zugriffsprotokolls fehlgeschlagen.');}
  }
}
pruneAudit();
setInterval(pruneAudit,86400000).unref();
// Abgelaufene Download-Links samt Datei entfernen.
setInterval(()=>{try{pruneDownloads({registry,database});}catch{console.error('Aufräumen der Download-Links fehlgeschlagen.');}},600000).unref();
// Entsperrt nach einem Neustart des Servers oder mit dem Wiederherstellungsschlüssel.
app.post('/api/unlock',(req,res)=>{
  if(!req.account) return res.status(401).json({error:'Bitte melde dich an.'});
  const db=database(req.account.id);
  const key='unlock:'+req.user.id;
  if(failureCount(key)>=failureLimits.login) return res.status(429).json({error:'Zu viele Fehlversuche. Bitte warte eine Minute.'});
  const password=String(req.body?.password??'');
  if(!verifyPassword(password,req.user)){
    recordFailure(key);
    auditEntry(db,req,403,'/unlock');
    return res.status(403).json({error:'Das Passwort ist nicht korrekt.'});
  }
  if(req.body?.recoveryKey){
    try{unlockWithRecovery(db,req.user,password,req.body.recoveryKey);}
    catch(error){
      if(!(error instanceof EncryptionError))throw error;
      recordFailure(key);
      auditEntry(db,req,error.status,'/unlock/recovery');
      return res.status(error.status).json({error:error.message});
    }
  }else if(!unlockWithPassword(db,req.user,password)){
    auditEntry(db,req,409,'/unlock');
    return res.status(409).json({error:'Für dein Konto ist noch kein Schlüssel hinterlegt. Eine Person mit Zugang muss sich zuerst anmelden, oder du verwendest den Wiederherstellungsschlüssel.',recoveryNeeded:true});
  }
  auditEntry(db,req,200,req.body?.recoveryKey?'/unlock/recovery':'/unlock');
  res.json({ok:true});
});
registerPublicQuestionnaires(app,registry,database);
// Download-Links für Rechnungen gibt es nur im SaaS (Abschnitt 7).
if(profile.downloadLinks)registerPublicDownloads(app,{registry,database,setting});
app.use('/api',(req,res,next)=>{
  if(!req.account) return res.status(401).json({error:'Bitte melde dich an.'});
  req.db=database(req.account.id);
  res.on('finish',()=>auditEntry(req.db,req,res.statusCode));
  // Nach einem vom Administrator gesetzten Passwort ist zuerst ein eigenes zu wählen.
  if(req.user.must_change_password===1&&req.path!=='/account/password'){
    return res.status(403).json({error:'Bitte lege zuerst ein eigenes Passwort fest.',passwordChange:true});
  }
  if(mfaRequired(req.account)&&!req.user.totp_secret&&!req.path.startsWith('/account/')){
    return res.status(403).json({error:'Bitte richte zuerst die Zwei-Faktor-Anmeldung ein.',mfaSetup:true});
  }
  const permission=permissionFor(req);
  if(permission!=='self'&&!can(req.user.role,permission)){
    return res.status(403).json({error:'Für diese Funktion fehlt deiner Rolle die Berechtigung.'});
  }
  // Gesperrte Praxis: nur Entsperren, eigenes Konto und Status der Verschlüsselung.
  if(isLocked(req.db)){
    if(!(req.path.startsWith('/account/')||(req.method==='GET'&&req.path==='/encryption'))){
      return res.status(423).json({error:'Die Praxisdaten sind gesperrt. Bitte mit deinem Passwort entsperren.',locked:true});
    }
    return next();
  }
  if(inbox.count(req.db)) processInbox(req.db);
  resumeSwitch(req.db);
  if(req.account.demo) updateDemoTimeline(req.db);
  snapshotLegacyInvoices(req,{get,records,setting,set});
  next();
});
registerAccount(app,{registry,demoMode:()=>demo});
registerUsers(app,{registry,mfaForced:profile.mfaRequired,auditRetentionDays:profile.auditRetentionDays});
registerEncryption(app,{registry,required:profile.encryptionRequired});
registerPrivateQuestionnaires(app,registry,(db,id)=>get(db,'patients',id),publicUrl);
registerBanking(app,records);
registerTariffs(app,get,berlin);
registerBillingSchedule(app,{records,setting,set,today:berlin,timestamp:berlinTimestamp});
registerInvoicePdf(app,{get,setting,set});
registerFakeMail(app,{get,setting,registry,publicUrl,linksAllowed:profile.downloadLinks});
registerInvoiceDelivery(app,{get,records});
registerInvoiceLifecycle(app,{get,save,records,setting,today:berlin});
registerCardPayments(app,{records,get});
registerDocuments(app,{records:recordStore,get,today:()=>berlin()});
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
  const photos=patientPhotos.patients(req.db);
  const smsStatus=shipments.statusByAppointment(req.db);
  data.patients=data.patients.map(p=>({...p,photo:photos.has(p.id)}));
  data.appointments=data.appointments.map(a=>({...a,smsStatus:smsStatus.get(a.id)}));
  data.treatmentRates=can(req.user.role,'clinical')?rates.list(req.db).filter(rate=>Object.hasOwn(therapyTypes,rate.therapy)&&sessionDurations.includes(rate.duration))
    .map(({therapy,duration,starts})=>({therapy,duration,starts})):[];
  data.prescriptions=can(req.user.role,'clinical')?prescriptions.list(req.db):[];
  data.sessionPhotos=sessionPhotos.list(req.db);
  data.anamnesisScans=anamnesisScans.list(req.db);
  if(!can(req.user.role,'clinical')){
    // Ohne klinische Berechtigung nur die für die Abrechnung nötigen Angaben
    // zu Behandlungen, keine Inhalte aus Verlauf, Anamnese und Befunden.
    data.findings=data.findings.filter(item=>item.kind==='session').map(({id,patient,kind,date,time,duration,therapy,houseVisit,freeOfCharge,planned,revision})=>
      ({id,patient,kind,date,time,duration,therapy,houseVisit,freeOfCharge,planned,revision}));
    data.sessionPhotos=data.sessionPhotos.filter(photo=>photo.type==='appointments');
    data.anamnesisScans=[];
  }
  const presentation=invoicePresentation(req.db,req.account,setting);
  data.settings={therapistName:presentation.name,practiceName:presentation.practiceName,ocrEnabled:!!ocrLanguages,googleEnabled:googleEnabled&&!req.account.demo,googleConnected:secrets.has(req.db,'google'),smsEnabled:smsEnabled&&!req.account.demo,smsActive:setting(req.db,'sms')==='on',cardPayment:cardPaymentSummary(req)};
  res.json(data);
});
const fields={patients:['name','email','phone','birth','sms','iban','street','postcode','city','country'],appointments:['patient','date','time','title','duration','sms','notes'],findings:['patient','title','date','notes'],invoices:['patient','title','date','amount','status']};
app.post('/api/records/:type',(req,res)=>{
  const {type}=req.params;
  if(!sections.includes(type)) return res.sendStatus(404);
  const old=req.body.id ? get(req.db,type,String(req.body.id)) : null;
  if(req.body.id && !old) return res.sendStatus(404);
  if(type==='invoices'&&old&&!isDraftInvoice(old))return res.status(409).json({error:'Ausgestellte Rechnungen können nicht bearbeitet werden.'});
  // Schickt der Client die Revision mit, auf der seine Änderung beruht, wird nur
  // gespeichert, wenn der Datensatz seitdem unverändert ist.
  const revision=old&&req.body.revision!==undefined&&req.body.revision!==null?Number(req.body.revision):undefined;
  if(revision!==undefined&&revision!==old.revision)return res.status(409).json({error:new RevisionConflictError().message});
  const record={id:old?.id||randomUUID()};
  const addressLimits={street:160,postcode:20,city:100,country:100};
  for(const field of fields[type]) {
    const value=(['notes','iban'].includes(field)||Object.hasOwn(addressLimits,field))?req.body[field]??old?.[field]:req.body[field];
    record[field]=field==='sms'?value===true: ['amount','duration'].includes(field)?Number(value):String(value??'').trim().slice(0,addressLimits[field]??20000);
  }
  if(type==='findings'){
    if(old?.created||!old)record.created=old?.created??Date.now();
    const kind=old?old.kind:req.body.kind;
    if(['session','anamnesis','diagnosis','note'].includes(kind)) record.kind=kind;
    if(kind==='session'){
      const start=!old&&sessionStart();
      if(start&&!record.date)record.date=start.date;
      const time=req.body.time??old?.time??(start?start.time:'');
      if(typeof time!=='string'||(time&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))||(!old&&!time)){
        return res.status(400).json({error:'Bitte eine gültige Uhrzeit angeben.'});
      }
      if(time)record.time=time;
      if(old?.planned){
        if(req.body.complete===true&&record.date>berlin())return res.status(422).json({error:'Eine zukünftige Behandlung kann noch nicht dokumentiert werden.'});
        if(req.body.complete!==true)record.planned=true;
      }
      if(old?.title)record.title=old.title;
      else delete record.title;
      const input=req.body.duration??old?.duration??(old?undefined:defaultSessionDuration);
      const duration=input===undefined?undefined:Number(input);
      if(duration!==undefined&&!sessionDurations.includes(duration))return res.status(400).json({error:'Bitte eine Behandlungsdauer von 15, 30, 45, 50 oder 60 Minuten wählen.'});
      if(duration!==undefined)record.duration=duration;
      const therapy=req.body.therapy??old?.therapy??defaultTherapyType;
      if(!Object.hasOwn(therapyTypes,therapy))return res.status(400).json({error:'Bitte eine gültige Therapieart auswählen.'});
      record.therapy=therapy;
      const prescription=req.body.prescription===undefined?old?.prescription:req.body.prescription;
      if(prescription!=null&&prescription!==''){
        const linked=typeof prescription==='string'&&prescriptions.get(req.db,prescription,record.patient);
        if(!linked){
          return res.status(400).json({error:'Bitte eine Verordnung aus derselben Patientenakte auswählen.'});
        }
        const selected=req.body.prescriptionService??(old?.prescription===prescription?old.prescriptionService:undefined);
        const service=prescriptionService(linked.services,therapy,selected);
        if(!service)return res.status(400).json({error:'Bitte eine gültige Verordnungsposition auswählen.'});
        const unchanged=old?.prescription===prescription&&old.date===record.date&&
          (!old.prescriptionService||old.prescriptionService===service.therapy);
        if(!unchanged&&(!linked.date||record.date<linked.date)){
          return res.status(400).json({error:'Die Behandlung muss am Verordnungsdatum oder danach liegen.'});
        }
        record.prescription=prescription;
        record.prescriptionService=service.therapy;
      }
      record.freeOfCharge=(req.body.freeOfCharge??old?.freeOfCharge)===true;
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
    if(!Array.isArray(sessionIds)||sessionIds.some(id=>typeof id!=='string')||new Set(sessionIds).size!==sessionIds.length) return res.status(400).json({error:'Ungültige Behandlungsauswahl.'});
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
      const prescription=req.body.prescription??current?.prescription;
      function retainLayout(){
        record.footerText=current?.footerText;
        record.customPaymentText=current?.customPaymentText;
        record.paymentTerms=current?.paymentTerms;
        record.paymentIban=current?.paymentIban;
        record.paymentReference=current?.paymentReference;
        const previousIds=current?.sessionIds||[];
        if(!current?.editedRows||current.patient!==record.patient||current.prescription!==record.prescription||
          current.positionMode!==record.positionMode||previousIds.length!==record.sessionIds.length||
          previousIds.some(id=>!record.sessionIds.includes(id)))return;
        const edited=prepareInvoiceRows(record,JSON.parse(current.editedRows));
        if(edited){record.editedRows=current.editedRows;record.amount=edited.totalCents/100;}
      }
      if(prescription){
        if(!can(req.user.role,'clinical')){req.db.exec('ROLLBACK');return res.sendStatus(403);}
        if(typeof prescription!=='string')throw new PrescriptionBillingError('Ungültige Verordnung.');
        const priced=pricePrescription(req.db,{id:record.id,patient:record.patient,prescription},currentDate);
        if(priced.totalCents<=0||priced.totalCents>100000000)throw new TariffError('Der Rechnungsbetrag ist ungültig.');
        Object.assign(record,{prescription,sessionIds:priced.sessionIds,positions:priced.positions,amount:priced.totalCents/100,positionMode:'grouped'});
        retainLayout();
        save(req.db,type,record,{expectedRevision:revision});
        req.db.exec('COMMIT');
        return res.json(record);
      }
      const sessions=sessionIds.map(id=>get(req.db,'findings',id));
      if(sessions.some(session=>!isBillableSession(session,record.patient,currentDate))){
        req.db.exec('ROLLBACK');
        return res.status(400).json({error:'Bitte nur dokumentierte Behandlungen dieses Patienten auswählen.'});
      }
      const billed=invoicedSessionIds(records(req.db,'invoices'),record.patient);
      if(sessionIds.some(id=>billed.has(id))){
        req.db.exec('ROLLBACK');
        return res.status(409).json({error:'Mindestens eine Behandlung wurde bereits verrechnet.'});
      }
      if(sessionIds.length){
        const priced=priceSessions(req.db,sessions);
        record.positions=priced.positions;
        record.amount=priced.totalCents/100;
      }else if(!old||old.sessionIds?.length){
        throw new TariffError('Bitte mindestens eine Behandlung auswählen.');
      }
      retainLayout();
      if(!Number.isFinite(record.amount)||record.amount<=0||record.amount>1000000)throw new TariffError('Der Rechnungsbetrag ist ungültig.');
      record.amount=Math.round(record.amount*100)/100;
      save(req.db,type,record,{expectedRevision:revision});
      req.db.exec('COMMIT');
      return res.json(record);
    }catch(error){
      req.db.exec('ROLLBACK');
      if(error instanceof TariffError||error instanceof PrescriptionBillingError)return res.status(422).json({error:error.message});
      throw error;
    }
  }
  if(type==='findings'&&old&&record.kind==='session'&&record.freeOfCharge!==!!old.freeOfCharge){
    req.db.exec('BEGIN IMMEDIATE');
    try{
      const invoices=records(req.db,'invoices');
      if(invoicedSessionIds(invoices,old.patient).has(old.id)||draftSessionIds(invoices,old.patient).has(old.id)){
        req.db.exec('ROLLBACK');
        return res.status(409).json({error:'Die Behandlung ist einer Rechnung zugeordnet. Entferne sie zuerst aus dem Entwurf oder korrigiere die ausgestellte Rechnung.'});
      }
      save(req.db,type,record,{expectedRevision:revision??old.revision});
      req.db.exec('COMMIT');
    }catch(error){req.db.exec('ROLLBACK');throw error;}
  }else if(type==='appointments'&&!old&&req.body.quickBooking===true){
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
      save(req.db,type,record,{expectedRevision:revision});
      req.db.exec('COMMIT');
    }catch(error){req.db.exec('ROLLBACK');throw error;}
  }else{
    save(req.db,type,record,{expectedRevision:revision});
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
    if(type==='patients'&&recordStore.patientHasHistory(req.db,id)){
      req.db.exec('ROLLBACK');
      return res.status(409).json({error:'Diese Patientenakte enthält Verlaufseinträge, Rechnungen, Fotos oder Dokumente und kann nicht gelöscht werden.'});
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
          return res.status(409).json({error:billed?'Diese Behandlung ist bereits verrechnet.':'Entferne die Behandlung zuerst aus dem Rechnungsentwurf.'});
        }
      }
    }
    recordStore.remove(req.db,type,id);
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
  patientPhotos.put(req.db,req.params.id,photo);
  res.json({ok:true});
});
app.get('/api/photo/:id',(req,res)=>{
  const photo=patientPhotos.get(req.db,req.params.id);
  if(!photo) return res.sendStatus(404);
  res.type(photo.mime).send(Buffer.from(photo.bytes));
});
app.delete('/api/photo/:id',(req,res)=>{
  patientPhotos.delete(req.db,req.params.id);
  res.json({ok:true});
});

app.post('/api/session-photos/:type/:entry',(req,res)=>{
  const {type,entry}=req.params;
  if(!['appointments','findings'].includes(type)||!get(req.db,type,entry)) return res.sendStatus(404);
  const photo=readPhoto(req,res);
  if(!photo) return;
  const id=randomUUID();
  sessionPhotos.add(req.db,{id,type,entry,...photo});
  res.status(201).json({id,type,entry});
});
// Fotos in der Akte und im Verlauf erfordern klinische Berechtigung.
const sessionPhotoAllowed=(req,photo)=>photo.type==='appointments'||can(req.user.role,'clinical');
app.get('/api/session-photos/:id',(req,res)=>{
  const photo=sessionPhotos.get(req.db,req.params.id);
  if(!photo||!sessionPhotoAllowed(req,photo)) return res.sendStatus(404);
  if(photo.mime==='application/pdf'){
    const edition=photo.label?.match(/(Kurzfassung|Langfassung)\.pdf$/)?.[1];
    const filename='Anamnese-Fragebogen'+(edition?'-'+edition:'')+'.pdf';
    res.set({'Content-Disposition':'inline; filename="'+filename+'"','Referrer-Policy':'no-referrer'});
  }
  res.type(photo.mime).send(Buffer.from(photo.bytes));
});
app.delete('/api/session-photos/:id',(req,res)=>{
  const photo=sessionPhotos.get(req.db,req.params.id);
  if(!photo||!sessionPhotoAllowed(req,photo)||!sessionPhotos.delete(req.db,req.params.id)) return res.sendStatus(404);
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
  anamnesisScans.recognized(db,id,status,text);
  return status;
}
app.post('/api/anamnesis-scans/:entry',express.raw({type:'image/*',limit:'7mb'}),async(req,res)=>{
  const {entry}=req.params;
  if(get(req.db,'findings',entry)?.kind!=='anamnesis')return res.sendStatus(404);
  const bytes=req.body,mime=req.get('Content-Type');
  if(!Buffer.isBuffer(bytes)||!validPhoto(mime,bytes))return res.status(400).json({error:'Bitte einen Scan als JPEG, PNG oder WebP auswählen.'});
  const id=randomUUID();
  anamnesisScans.add(req.db,{id,entry,mime,bytes,status:ocrLanguages?'pending':'disabled'});
  const status=await recognizeScan(req.db,id,bytes);
  res.status(201).json({id,status});
});
app.post('/api/anamnesis-scans/:id/recognize',async(req,res)=>{
  const {id}=req.params;
  const scan=anamnesisScans.get(req.db,id);
  if(!scan)return res.sendStatus(404);
  if(!ocrLanguages)return res.status(503).json({error:'Schrifterkennung ist noch nicht eingerichtet.'});
  if(['recognized','corrected'].includes(scan.status))return res.json({status:scan.status});
  res.json({status:await recognizeScan(req.db,id,scan.bytes)});
});
app.put('/api/anamnesis-scans/:id/text',(req,res)=>{
  if(typeof req.body?.text!=='string'||req.body.text.length>50000)return res.status(400).json({error:'Bitte einen Scantext mit höchstens 50.000 Zeichen eingeben.'});
  if(!anamnesisScans.correct(req.db,req.params.id,req.body.text))return res.sendStatus(404);
  res.json({ok:true});
});

const oauthStates=new Map();
const callbackUrl=()=>new URL('/api/google/callback',publicUrl).href;
app.get('/api/google/connect',(req,res)=>{
  if(!googleEnabled||req.account.demo) return res.sendStatus(403);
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
    secrets.set(req.db,'google',tokens.refresh_token);
    res.redirect('/?google=connected');
  }catch{res.redirect('/?google=error');}
});
app.delete('/api/google',(req,res)=>{
  secrets.delete(req.db,'google');
  res.json({ok:true});
});
app.get('/api/google/busy',async(req,res)=>{
  const token=secrets.get(req.db,'google');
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
  if(!smsEnabled||req.account.demo) return res.status(400).json({error:'Für den Versand fehlen SMS-Zugangsdaten.'});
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
  for(const id of registry.accounts.withLogin()){
    const db=database(id);
    if(setting(db,'sms')!=='on') continue;
    // Liest nur Versandaufträge, damit der Versand ohne entsperrte Praxis läuft.
    for(const job of smsJobs.due(db)){
      const until=berlinTimestamp(job.date,job.time)-Date.now();
      if(until<=0){smsJobs.delete(db,job.appointment);continue;}
      if(until>86400000) continue;
      if(!shipments.claim(db,job.appointment)) {smsJobs.delete(db,job.appointment);continue;}
      smsJobs.delete(db,job.appointment);
      let status='Versand unklar';
      try{
        const sid=process.env.TWILIO_ACCOUNT_SID;
        const response=await fetch('https://api.twilio.com/2010-04-01/Accounts/'+encodeURIComponent(sid)+'/Messages.json',{method:'POST',headers:{Authorization:'Basic '+Buffer.from(sid+':'+process.env.TWILIO_AUTH_TOKEN).toString('base64')},body:new URLSearchParams({To:job.phone,From:process.env.TWILIO_FROM,Body:'Terminerinnerung: '+job.date.split('-').reverse().join('.')+' um '+job.time+' Uhr.'}),signal:AbortSignal.timeout(10000)});
        status=response.ok?'An Anbieter übergeben':response.status<500?'Versand fehlgeschlagen':'Versand unklar';
      }catch{}
      shipments.setStatus(db,job.appointment,status);
    }
  }
}
setInterval(()=>sendReminders().catch(()=>console.error('SMS-Lauf fehlgeschlagen.')),60000).unref();
app.use('/api',(req,res)=>res.sendStatus(404));
if(existsSync('dist/index.html')){
  app.get(['/fragebogen','/rechnung'],(req,res)=>{
    res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex'});
    res.sendFile(resolve('dist/index.html'));
  });
  app.use(express.static('dist'));
  app.get('/',(req,res)=>res.sendFile(resolve('dist/index.html')));
}
app.use((error,req,res,next)=>{
  if(res.headersSent) return next(error);
  if(error.type==='entity.too.large'&&req.path.startsWith('/api/banking/')) return res.status(413).json({error:'Die CSV-Datei darf höchstens 5 MB groß sein.'});
  if(error.type==='entity.too.large'&&/^\/api\/(?:patients\/[^/]+|imports\/[^/]+)\/documents$/.test(req.path)) return res.status(413).json({error:'Dateien dürfen höchstens 50 MB groß sein.'});
  if(error.type==='entity.too.large') return res.status(413).json({error:'Die Datei ist zu groß. Scanbilder dürfen bis zu 7 MB groß sein.'});
  if(error instanceof RevisionConflictError) return res.status(409).json({error:error.message});
  if(error.status===423) return res.status(423).json({error:error.message,locked:true});
  if(error instanceof EncryptionError) return res.status(error.status).json({error:error.message});
  if(error.status===400) return res.status(400).json({error:'Ungültige Anfrage.'});
  res.status(500).json({error:'Die Anfrage konnte nicht abgeschlossen werden.'});
});
function listenError(error){
  console.error(error.code==='EADDRINUSE'?'Port '+profile.port+' ist bereits belegt. Ein anderes Programm verwendet ihn; mit PORT lässt sich ein anderer wählen.':'Der Server konnte nicht starten: '+error.message);
  process.exit(1);
}
const ready=()=>{
  if(setupCode)console.log('Einrichtungscode für die erste Anmeldung: '+setupCode);
  console.log('Praxisraum bereit (Profil '+profile.name+', '+(profile.tls?'https':'http')+'://'+(profile.bind.includes(':')?'['+profile.bind+']':profile.bind)+':'+profile.port+')');
};
if(profile.tls){
  let options;
  try{options={cert:readFileSync(profile.tls.cert),key:readFileSync(profile.tls.key)};}
  catch{console.error('TLS-Zertifikat oder -Schlüssel nicht lesbar.');process.exit(1);}
  createHttpsServer({...options,minVersion:'TLSv1.2'},app).listen(profile.port,profile.bind,ready).on('error',listenError);
}else app.listen(profile.port,profile.bind,ready).on('error',listenError);
