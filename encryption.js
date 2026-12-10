// Schlüsselverwaltung und Wechsel des Verschlüsselungsmodus einer Praxis
// (ARCHITEKTUR.md, Abschnitte 3 und 5).
//
// - Einschalten erzeugt Praxisschlüssel, Datenschlüssel, Indexschlüssel,
//   Inbox-Schlüsselpaar und einen Wiederherstellungsschlüssel.
// - Jeder Benutzer hat eine eigene, mit seinem Passwort verpackte Kopie des
//   Praxisschlüssels. Die Anmeldung entsperrt die Praxis für die Zeit, in der
//   eine Sitzung besteht.
// - Ein Wechsel des Modus schreibt die sensiblen Spalten im Hintergrund um.
//   Bis er fertig ist, liegen beide Formen nebeneinander.
import {randomBytes} from 'node:crypto';
import {verifyPassword} from './auth/passwords.js';
import {rowKeys} from './db/schema.js';
import {encryptionState,setEncryptionState,encryptionActive,sensitiveColumns,rawSeal,rawOpen,keyOf,LockedError} from './db/fields.js';
import {keyWraps,practiceKeys,inbox} from './db/keyring.js';
import {bookingFingerprint} from './db/banking.js';
import {savepoint} from './db/transaction.js';
import {vault} from './crypto/vault.js';
import {inboxKeyPair,inboxPrivateKey} from './crypto/envelope.js';
import {newKey,userKey,defaultKdf,wrap,unwrap,wrapContext,keyContext,newRecoveryKey,parseRecoveryKey,recoveryKek,searchToken,UnwrapError} from './crypto/keys.js';

export {encryptionActive,LockedError};

const recoveryHolder='recovery';
const sealedSql=column=>`(typeof(${column})='blob' AND substr(${column},1,4)=x'00505258')`;

export class EncryptionError extends Error{
  constructor(message,status=409){super(message);this.status=status;}
}

export const isLocked=db=>encryptionActive(db)&&!vault.isUnlocked(db.tenant);

// --- Entsperren ---

function entryFor(db,practiceKey){
  const keys=new Map();
  let dataKeyId=null,indexKey=null;
  for(const row of practiceKeys.all(db)){
    const key=unwrap(practiceKey,row.wrapped,keyContext(db.tenant,row.id,row.purpose));
    keys.set(row.id,{purpose:row.purpose,key:row.purpose==='inbox'?inboxPrivateKey(key):key});
    if(row.purpose==='data')dataKeyId=row.id;
    if(row.purpose==='index')indexKey=key;
  }
  return {practiceKey,keys,dataKeyId,indexKey};
}

function wrapPractice(db,holder,password,practiceKey){
  const salt=randomBytes(16);
  const kek=userKey(password,salt,defaultKdf);
  keyWraps.put(db,{holder,kind:'password',salt,params:JSON.stringify(defaultKdf),wrapped:wrap(kek,practiceKey,wrapContext(db.tenant,holder))});
}

function practiceKeyFromPassword(db,holder,password){
  const stored=keyWraps.get(db,holder);
  if(!stored||stored.kind!=='password')return null;
  try{
    return unwrap(userKey(password,stored.salt,JSON.parse(stored.params)),stored.wrapped,wrapContext(db.tenant,holder));
  }catch(error){
    if(error instanceof UnwrapError)return null;
    throw error;
  }
}

function afterUnlock(db){
  processInbox(db);
  resumeSwitch(db);
}

// Bei der Anmeldung mit dem Passwort: entsperrt die Praxis, wenn der
// Benutzer eine Schlüsselkopie hat. Ist die Praxis schon entsperrt, bekommt
// ein Benutzer ohne gültige Kopie eine neue (z. B. nach einem Passwort-Reset).
// Liefert true, wenn die Praxis danach entsperrt ist.
export function unlockWithPassword(db,user,password){
  if(!practiceKeys.exist(db))return true;
  const practiceKey=practiceKeyFromPassword(db,user.id,password);
  if(practiceKey&&!vault.isUnlocked(db.tenant)){
    vault.set(db.tenant,entryFor(db,practiceKey));
    afterUnlock(db);
  }else if(!practiceKey&&vault.isUnlocked(db.tenant)){
    wrapPractice(db,user.id,password,vault.get(db.tenant).practiceKey);
  }
  return vault.isUnlocked(db.tenant);
}

// Mit dem Wiederherstellungsschlüssel; danach bekommt der Benutzer eine
// neue Kopie mit seinem Passwort.
export function unlockWithRecovery(db,user,password,recoveryText){
  const recoveryKey=parseRecoveryKey(recoveryText);
  const stored=keyWraps.get(db,recoveryHolder);
  if(!recoveryKey||!stored)throw new EncryptionError('Der Wiederherstellungsschlüssel ist ungültig.',400);
  let practiceKey;
  try{practiceKey=unwrap(recoveryKek(recoveryKey,db.tenant),stored.wrapped,wrapContext(db.tenant,recoveryHolder));}
  catch(error){
    if(error instanceof UnwrapError)throw new EncryptionError('Der Wiederherstellungsschlüssel passt nicht zu dieser Praxis.',400);
    throw error;
  }
  if(!vault.isUnlocked(db.tenant)){
    vault.set(db.tenant,entryFor(db,practiceKey));
    afterUnlock(db);
  }
  wrapPractice(db,user.id,password,practiceKey);
}

// --- Schlüsselkopien der Benutzer ---

// Neuer Benutzer oder von der Praxisleitung gesetztes Passwort.
export function wrapForUser(db,userId,password){
  if(!practiceKeys.exist(db))return;
  const entry=vault.get(db.tenant);
  if(!entry)throw new LockedError();
  wrapPractice(db,userId,password,entry.practiceKey);
}

// Eigenes Passwort geändert. Funktioniert auch bei gesperrter Praxis, weil das
// bisherige Passwort die alte Kopie öffnet.
export function changeUserPassword(db,userId,current,next){
  if(!practiceKeys.exist(db))return;
  const practiceKey=vault.get(db.tenant)?.practiceKey??practiceKeyFromPassword(db,userId,current);
  if(!practiceKey)return;
  wrapPractice(db,userId,next,practiceKey);
  if(!vault.isUnlocked(db.tenant)){
    vault.set(db.tenant,entryFor(db,practiceKey));
    afterUnlock(db);
  }
}

export const removeUserKey=(db,userId)=>keyWraps.delete(db,userId);

export function newRecovery(db){
  const entry=vault.get(db.tenant);
  if(!entry)throw new LockedError();
  const text=newRecoveryKey();
  keyWraps.put(db,{holder:recoveryHolder,kind:'recovery',wrapped:wrap(recoveryKek(parseRecoveryKey(text),db.tenant),entry.practiceKey,wrapContext(db.tenant,recoveryHolder))});
  return text;
}

// --- Bankbuchungen: Fingerabdrücke umschlüsseln ---
// Der Fingerabdruck ist Teil des Primärschlüssels und der Zuordnungstabellen.
// Er wird in einer Transaktion zusammen mit dem body umgeschrieben.

const bankChildren=['bank_patient_assignments','bank_receipt_assignments','bank_session_assignments','bank_prepayments'];

function rekeyBank(db,entry,target){
  db.exec('PRAGMA defer_foreign_keys=ON');
  const rows=db.prepare('SELECT rowid,account,fingerprint,occurrence,body FROM bank_bookings').all();
  const update=db.prepare('UPDATE bank_bookings SET fingerprint=?,body=? WHERE rowid=?');
  const children=bankChildren.map(table=>db.prepare(`UPDATE ${table} SET fingerprint=? WHERE account=? AND fingerprint=? AND occurrence=?`));
  for(const row of rows){
    const oldKey=[row.account,row.fingerprint,row.occurrence];
    const body=rawOpen(entry,db.tenant,'bank_bookings','body',oldKey,row.body);
    const fingerprint=target==='aead'?searchToken(entry.indexKey,row.fingerprint):bookingFingerprint(JSON.parse(body));
    const newKey=[row.account,fingerprint,row.occurrence];
    update.run(fingerprint,target==='aead'?rawSeal(entry,db.tenant,'bank_bookings','body',newKey,body):body,row.rowid);
    for(const statement of children)statement.run(fingerprint,row.account,row.fingerprint,row.occurrence);
  }
}

// --- Modus wechseln ---

export function enable(db,user,password){
  if(encryptionActive(db)||practiceKeys.exist(db))throw new EncryptionError('Die Verschlüsselung ist bereits eingeschaltet.');
  const practiceKey=newKey();
  let recovery;
  try{savepoint(db,()=>{
    const add=(purpose,key,publicKey=null)=>{
      const id=practiceKeys.nextId(db);
      practiceKeys.add(db,{id,purpose,publicKey,wrapped:wrap(practiceKey,key,keyContext(db.tenant,id,purpose))});
    };
    add('data',newKey());
    add('index',newKey());
    const pair=inboxKeyPair();
    add('inbox',pair.privateKey,pair.publicKey);
    wrapPractice(db,user.id,password,practiceKey);
    vault.set(db.tenant,entryFor(db,practiceKey));
    recovery=newRecovery(db);
    rekeyBank(db,vault.get(db.tenant),'aead');
    setEncryptionState(db,{mode:'aead',switching:'aead'});
  });}catch(error){
    vault.lock(db.tenant);
    db.encryption=null;
    throw error;
  }
  resumeSwitch(db);
  return recovery;
}

export function disable(db){
  const {mode}=encryptionState(db);
  if(mode!=='aead')throw new EncryptionError('Die Verschlüsselung ist nicht eingeschaltet.');
  const entry=vault.get(db.tenant);
  if(!entry)throw new LockedError();
  if(inbox.count(db))throw new EncryptionError('Es liegen noch unverarbeitete Eingänge vor. Bitte lade die Seite neu und versuche es erneut.');
  savepoint(db,()=>{
    rekeyBank(db,entry,'none');
    setEncryptionState(db,{mode:'none',switching:'none'});
  });
  resumeSwitch(db);
}

// Tabellen und Spalten, die der Umschreibjob bearbeitet.
const jobColumns=()=>Object.keys(rowKeys).filter(table=>!['bank_bookings','inbox'].includes(table))
  .flatMap(table=>sensitiveColumns(table).map(column=>({table,column})));

function pending(db,{table,column},target,limit){
  const condition=target==='aead'?`${column} IS NOT NULL AND NOT ${sealedSql(column)}`:sealedSql(column);
  return db.prepare(`SELECT rowid AS _rowid,${rowKeys[table].join(',')},${column} FROM ${table} WHERE ${condition} LIMIT ${limit}`).all();
}

export function remaining(db){
  const {switching}=encryptionState(db);
  if(!switching)return 0;
  return jobColumns().reduce((sum,item)=>sum+db.prepare(`SELECT COUNT(*) AS count FROM ${item.table} WHERE ${
    switching==='aead'?`${item.column} IS NOT NULL AND NOT ${sealedSql(item.column)}`:sealedSql(item.column)}`).get().count,0);
}

// Schreibt in kleinen Schritten um und gibt dazwischen den Event-Loop frei.
// Ein Schritt läuft in einer eigenen Transaktion; ein Abbruch ist jederzeit
// möglich und wird beim nächsten Entsperren fortgesetzt.
const running=new Set();
export const switchRunning=db=>running.has(db.tenant);

export function switchStep(db,batch=25){
  const {switching:target}=encryptionState(db);
  if(!target)return false;
  const entry=vault.get(db.tenant);
  if(!entry)return false;
  for(const item of jobColumns()){
    const rows=pending(db,item,target,batch);
    if(!rows.length)continue;
    savepoint(db,()=>{
      const update=db.prepare(`UPDATE ${item.table} SET ${item.column}=? WHERE rowid=?`);
      for(const row of rows){
        const key=keyOf(item.table,row);
        const value=row[item.column];
        update.run(target==='aead'
          ?rawSeal(entry,db.tenant,item.table,item.column,key,value)
          :rawOpen(entry,db.tenant,item.table,item.column,key,value),row._rowid);
      }
    });
    return true;
  }
  finishSwitch(db,target);
  return false;
}

function finishSwitch(db,target){
  if(target==='none'&&processInbox(db)<inbox.count(db))return;
  savepoint(db,()=>{
    if(target==='none'){
      keyWraps.clear(db);
      practiceKeys.clear(db);
    }
    setEncryptionState(db,{mode:target,switching:null});
  });
  if(target==='none')vault.lock(db.tenant);
}

export function resumeSwitch(db){
  if(running.has(db.tenant)||!encryptionState(db).switching||!vault.isUnlocked(db.tenant))return;
  running.add(db.tenant);
  const next=()=>{
    let more=false;
    try{more=switchStep(db);}
    catch(error){console.error('Umschreiben der Verschlüsselung unterbrochen:',error.message);}
    if(more)setImmediate(next);
    else running.delete(db.tenant);
  };
  setImmediate(next);
}

// Führt den Wechsel ohne Pausen zu Ende, z. B. in Tests oder beim Herunterfahren.
export function finishSwitchNow(db){
  while(switchStep(db,200));
}

// --- Eingänge ---

// Verarbeitung je Art des Eingangs, z. B. 'questionnaire'.
const inboxHandlers={};
export function registerInboxHandler(kind,handler){inboxHandlers[kind]=handler;}

// Verarbeitet Eingänge, die bei gesperrter Praxis angekommen sind.
export function processInbox(db){
  const entry=vault.get(db.tenant);
  if(!entry&&encryptionActive(db))return 0;
  let done=0;
  for(const item of inbox.all(db)){
    const handler=inboxHandlers[item.kind];
    if(!handler)continue;
    try{
      savepoint(db,()=>{
        const payload=JSON.parse(rawOpen(entry,db.tenant,'inbox','body',[item.id],item.body));
        handler(db,payload);
        inbox.delete(db,item.id);
      });
      done++;
    }catch(error){
      console.error('Eingang '+item.id+' konnte nicht verarbeitet werden:',error.message);
    }
  }
  return done;
}

export function status(db){
  const {mode,switching}=encryptionState(db);
  return {
    mode,switching,
    remaining:remaining(db),
    locked:isLocked(db),
    recovery:Boolean(keyWraps.get(db,recoveryHolder)),
    holders:keyWraps.holders(db).filter(item=>item.kind==='password').map(item=>item.holder),
    inbox:inbox.count(db)
  };
}

// --- Routen für die Praxisleitung ---

export function registerEncryption(app,{registry,required=false}){
  const confirm=(req,res)=>{
    if(req.account.demo){res.status(400).json({error:'In der Demo-Praxis lässt sich die Verschlüsselung nicht einschalten.'});return false;}
    if(!verifyPassword(req.body?.password,req.user)){res.status(403).json({error:'Das Passwort ist nicht korrekt.'});return false;}
    return true;
  };
  const report=req=>{
    const current=status(req.db);
    const holders=new Set(current.holders);
    return {...current,required,holders:undefined,users:registry.users.list(req.account.id).filter(user=>user.active===1)
      .map(user=>({id:user.id,displayName:user.display_name,hasKey:holders.has(user.id)}))};
  };
  app.get('/api/encryption',(req,res)=>res.json(report(req)));
  app.post('/api/encryption',(req,res)=>{
    if(!confirm(req,res))return;
    if(req.body.mode==='aead'){
      const recoveryKey=enable(req.db,req.user,req.body.password);
      return res.json({...report(req),recoveryKey});
    }
    if(req.body.mode==='none'){
      if(required)return res.status(409).json({error:'In diesem Betriebsprofil ist die Verschlüsselung Pflicht.'});
      disable(req.db);
      return res.json(report(req));
    }
    res.status(400).json({error:'Unbekannter Modus.'});
  });
  app.post('/api/encryption/recovery',(req,res)=>{
    if(!confirm(req,res))return;
    if(!practiceKeys.exist(req.db))return res.status(409).json({error:'Die Verschlüsselung ist nicht eingeschaltet.'});
    res.json({recoveryKey:newRecovery(req.db)});
  });
}
