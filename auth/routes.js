// Berechtigungsprüfung, eigenes Konto (Passwort, Zwei-Faktor-Anmeldung) und
// Benutzerverwaltung einer Praxis.
import QRCode from 'qrcode';
import {publicUser} from '../db/registry.js';
import {audit} from '../db/audit.js';
import {hashPassword,verifyPassword,passwordProblem} from './passwords.js';
import {newSecret,verifyCode,otpauthUri} from './totp.js';
import {roles,isRole,permissionLabels} from './roles.js';
import {wrapForUser,changeUserPassword,removeUserKey} from '../encryption.js';

// Welche Berechtigung eine Anfrage braucht. Pfade relativ zu /api.
// 'self' steht für Funktionen, die jeder angemeldete Benutzer für sich nutzt.
// Unbekannte Pfade liefern null und werden für alle Rollen abgelehnt, damit
// eine neue Route nicht versehentlich ohne Prüfung erreichbar ist.
const recordPermissions={patients:'patients',appointments:'patients',findings:'clinical',invoices:'billing'};
const rules=[
  ['GET',/^\/data$/,'patients'],
  ['*',/^\/account\//,'self'],
  ['*',/^\/records\/(\w+)(?:\/[^/]+)?$/,match=>recordPermissions[match[1]]??null],
  ['*',/^\/photo\/[^/]+$/,'patients'],
  ['POST',/^\/session-photos\/(\w+)\/[^/]+$/,match=>match[1]==='appointments'?'patients':'clinical'],
  // Lesen und Löschen einzelner Sitzungsfotos prüft die Route anhand des Fotos.
  ['*',/^\/session-photos\/[^/]+$/,'patients'],
  ['*',/^\/anamnesis-scans\//,'clinical'],
  ['GET',/^\/questionnaire-template$/,'clinical'],
  ['PUT',/^\/questionnaire-template$/,'settings'],
  ['GET',/^\/questionnaire-images\/[^/]+$/,'clinical'],
  ['*',/^\/patients\/[^/]+\/(?:questionnaires|questionnaire-form|questionnaire-invitations)$/,'clinical'],
  ['GET',/^\/billing\/rates$/,'billing'],
  ['POST',/^\/billing\/rates$/,'settings'],
  ['GET',/^\/billing\/schedule$/,'billing'],
  ['POST',/^\/billing\/schedule$/,'settings'],
  ['*',/^\/billing\/(?:quote|unbilled)$/,'billing'],
  ['GET',/^\/banking\/accounts$/,'billing'],
  ['POST',/^\/banking\/accounts$/,'settings'],
  ['*',/^\/banking\//,'billing'],
  ['GET',/^\/invoice-settings(?:\/[^/]+)?$/,'billing'],
  ['POST',/^\/invoice-settings$/,'settings'],
  ['GET',/^\/invoice-numbering$/,'billing'],
  ['PUT',/^\/invoice-numbering$/,'settings'],
  ['*',/^\/invoices\/[^/]+\/(?:pdf|email|issue|cancel|credit|draft-layout|card-payments?)$/,'billing'],
  ['*',/^\/card-payments\/(?:settings|readers)$/,'settings'],
  ['*',/^\/card-payments\/[^/]+$/,'billing'],
  ['GET',/^\/invoices\/export\.csv$/,'billing'],
  ['*',/^\/patients\/[^/]+\/pdf-password$/,'billing'],
  // Dokumente in der Akte enthalten oft Befunde und Verlauf: klinisch.
  ['*',/^\/patients\/[^/]+\/prescriptions(?:\/[^/]+)?$/,'clinical'],
  ['*',/^\/patients\/[^/]+\/documents$/,'clinical'],
  ['*',/^\/documents\/[^/]+(?:\/preview)?$/,'clinical'],
  // Der Import legt Patienten an und schreibt Akten: nur die Praxisleitung.
  ['*',/^\/imports(?:\/[^/]+(?:\/(?:patients|documents))?)?$/,'settings'],
  ['*',/^\/mail\//,'billing'],
  ['GET',/^\/google\/busy$/,'patients'],
  ['*',/^\/google(?:\/(?:connect|callback))?$/,'settings'],
  ['POST',/^\/sms$/,'settings'],
  ['*',/^\/users(?:\/|$)/,'users'],
  ['GET',/^\/audit(?:\/export\.csv)?$/,'users'],
  ['*',/^\/security$/,'users'],
  ['*',/^\/encryption(?:\/recovery)?$/,'users']
];

export function permissionFor(req){
  for(const [method,pattern,permission] of rules){
    if(method!=='*'&&method!==req.method&&!(method==='GET'&&req.method==='HEAD'))continue;
    const match=req.path.match(pattern);
    if(match)return typeof permission==='function'?permission(match):permission;
  }
  return null;
}

export const validUsername=value=>typeof value==='string'&&/^[a-zA-Z0-9._@-]{2,60}$/.test(value);
const validDisplayName=value=>typeof value==='string'&&value.trim().length>0&&value.trim().length<=150&&!/[\r\n]/.test(value);

export function registerAccount(app,{registry}){
  const noDemo=(req,res)=>{
    if(!req.account.demo)return false;
    res.status(400).json({error:'In der Demo-Praxis gibt es keine Anmeldedaten.'});
    return true;
  };
  app.post('/api/account/password',(req,res)=>{
    if(noDemo(req,res))return;
    const {current,next}=req.body||{};
    if(!verifyPassword(current,req.user))return res.status(403).json({error:'Das bisherige Passwort ist nicht korrekt.'});
    const problem=passwordProblem(next);
    if(problem)return res.status(400).json({error:problem});
    if(next===current)return res.status(400).json({error:'Bitte wähle ein neues Passwort.'});
    changeUserPassword(req.db,req.user.id,current,next);
    registry.users.setPassword(req.user.id,hashPassword(next),{keepSession:req.token});
    res.json({ok:true});
  });
  app.post('/api/account/mfa/setup',async(req,res)=>{
    if(noDemo(req,res))return;
    if(req.user.totp_secret)return res.status(409).json({error:'Die Zwei-Faktor-Anmeldung ist bereits eingerichtet.'});
    const secret=newSecret();
    registry.users.setPendingTotp(req.user.id,secret);
    const uri=otpauthUri({secret,issuer:'Praxisraum',account:req.account.slug+':'+req.user.username});
    res.json({secret,uri,qr:await QRCode.toString(uri,{type:'svg',margin:1,errorCorrectionLevel:'M'})});
  });
  app.post('/api/account/mfa/enable',(req,res)=>{
    if(noDemo(req,res))return;
    const pending=registry.users.totpPending(registry.users.get(req.user.id));
    if(!pending)return res.status(409).json({error:'Bitte starte die Einrichtung erneut.'});
    const counter=verifyCode(pending,req.body?.code);
    if(counter===null)return res.status(400).json({error:'Der Code stimmt nicht. Prüfe die Uhrzeit deines Geräts und versuche es erneut.'});
    registry.users.enableTotp(req.user.id,counter);
    res.json({ok:true});
  });
  app.post('/api/account/mfa/disable',(req,res)=>{
    if(noDemo(req,res))return;
    if(!verifyPassword(req.body?.password,req.user))return res.status(403).json({error:'Das Passwort ist nicht korrekt.'});
    registry.users.disableTotp(req.user.id);
    res.json({ok:true});
  });
}

export function registerUsers(app,{registry,mfaForced=false,auditRetentionDays=1095}){
  const target=(req,res)=>{
    const user=registry.users.inTenant(req.account.id,req.params.id);
    if(!user)res.sendStatus(404);
    return user;
  };
  app.get('/api/users',(req,res)=>{
    res.json({
      users:registry.users.list(req.account.id).map(publicUser),
      roles:Object.entries(roles).map(([id,role])=>({id,label:role.label,permissions:role.permissions.map(permission=>permissionLabels[permission])}))
    });
  });
  app.post('/api/users',(req,res)=>{
    const {username,displayName,role,password}=req.body||{};
    if(!validUsername(username))return res.status(400).json({error:'Der Benutzername darf 2 bis 60 Zeichen aus Buchstaben, Ziffern, Punkt, Bindestrich, Unterstrich und @ enthalten.'});
    if(!validDisplayName(displayName)||!isRole(role))return res.status(400).json({error:'Bitte Name und Rolle angeben.'});
    const problem=passwordProblem(password);
    if(problem)return res.status(400).json({error:problem});
    if(registry.users.usernameTaken(req.account.id,username))return res.status(409).json({error:'Diesen Benutzernamen gibt es in der Praxis bereits.'});
    const user=registry.users.create({tenant:req.account.id,username,displayName:displayName.trim(),role,...hashPassword(password),mustChangePassword:true});
    wrapForUser(req.db,user.id,password);
    res.status(201).json(publicUser(user));
  });
  app.put('/api/users/:id',(req,res)=>{
    const user=target(req,res);
    if(!user)return;
    const {displayName,role,active}=req.body||{};
    if(!validDisplayName(displayName)||!isRole(role)||typeof active!=='boolean')return res.status(400).json({error:'Bitte Name, Rolle und Status angeben.'});
    if(user.id===req.user.id&&(!active||role!=='owner'))return res.status(409).json({error:'Du kannst dich nicht selbst deaktivieren oder deine eigene Rolle ändern.'});
    const losesOwner=user.role==='owner'&&user.active===1&&(role!=='owner'||!active);
    if(losesOwner&&registry.users.activeOwners(req.account.id)<=1)return res.status(409).json({error:'Die Praxis braucht mindestens eine aktive Praxisleitung.'});
    registry.users.update(user.id,{displayName:displayName.trim(),role,active});
    // Deaktivierte Benutzer verlieren ihre Kopie des Praxisschlüssels.
    if(!active)removeUserKey(req.db,user.id);
    res.json(publicUser(registry.users.get(user.id)));
  });
  // Setzt ein vorläufiges Passwort, das bei der nächsten Anmeldung zu ändern ist.
  app.post('/api/users/:id/password',(req,res)=>{
    const user=target(req,res);
    if(!user)return;
    if(user.id===req.user.id)return res.status(409).json({error:'Dein eigenes Passwort änderst du unter „Mein Konto“.'});
    const problem=passwordProblem(req.body?.password);
    if(problem)return res.status(400).json({error:problem});
    wrapForUser(req.db,user.id,req.body.password);
    registry.users.setPassword(user.id,hashPassword(req.body.password),{mustChange:true});
    res.json(publicUser(registry.users.get(user.id)));
  });
  app.delete('/api/users/:id/mfa',(req,res)=>{
    const user=target(req,res);
    if(!user)return;
    registry.users.disableTotp(user.id);
    res.json(publicUser(registry.users.get(user.id)));
  });
  app.get('/api/audit',(req,res)=>{
    const before=Number.parseInt(req.query.before,10);
    const target=typeof req.query.target==='string'&&req.query.target?req.query.target.slice(0,100):null;
    res.json(audit.list(req.db,{before:Number.isSafeInteger(before)?before:null,target,limit:100}));
  });
  // Vollständiges Zugriffsprotokoll, z. B. für eine Prüfung nach einem Vorfall.
  app.get('/api/audit/export.csv',(req,res)=>{
    const cell=value=>{const text=String(value??'');return /[;"\n\r]/.test(text)?'"'+text.replaceAll('"','""')+'"':text;};
    const rows=audit.all(req.db).map(entry=>[new Date(entry.at).toISOString(),entry.userName,entry.role?roles[entry.role]?.label??entry.role:'',entry.method,entry.route,entry.target,entry.status]);
    res.set({'Content-Disposition':'attachment; filename="Zugriffsprotokoll.csv"','Cache-Control':'no-store'}).type('text/csv; charset=utf-8')
      .send('\ufeff'+[['Zeit (UTC)','Benutzer','Rolle','Methode','Route','Datensatz','Status'],...rows].map(row=>row.map(cell).join(';')).join('\r\n')+'\r\n');
  });
  // Sicherheitseinstellungen der Praxis.
  const security=req=>{
    const account=registry.accounts.get(req.account.id);
    const users=registry.users.list(req.account.id).filter(user=>user.active===1);
    return {mfaRequired:mfaForced||account.mfa_required===1,mfaForced,auditRetentionDays,
      withoutMfa:users.filter(user=>!user.totp_secret).map(user=>user.display_name)};
  };
  app.get('/api/security',(req,res)=>res.json(security(req)));
  app.put('/api/security',(req,res)=>{
    if(req.account.demo)return res.status(400).json({error:'In der Demo-Praxis nicht verfügbar.'});
    if(typeof req.body?.mfaRequired!=='boolean')return res.status(400).json({error:'Ungültige Angabe.'});
    if(mfaForced&&!req.body.mfaRequired)return res.status(409).json({error:'In diesem Betriebsprofil ist die Zwei-Faktor-Anmeldung Pflicht.'});
    registry.accounts.setMfaRequired(req.account.id,req.body.mfaRequired);
    res.json(security(req));
  });
}
