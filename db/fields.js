// Ver- und Entschlüsseln sensibler Spalten in der Speicherschicht.
//
// Welche Spalten sensibel sind, steht in schema.js. Die Stores rufen
// sealValue beim Schreiben und openValue bzw. openRow beim Lesen auf.
// Im Modus none bleiben Werte Klartext; gelesen werden beide Formen, damit
// ein Wechsel des Modus Zeile für Zeile erfolgen kann.
import {tenantColumns,rowKeys} from './schema.js';
import {seal,open,isSealed,context,sealForInbox,EnvelopeError} from '../crypto/envelope.js';
import {vault} from '../crypto/vault.js';

export class LockedError extends Error{
  constructor(){
    super('Die Praxisdaten sind gesperrt. Bitte mit deinem Passwort entsperren.');
    this.status=423;
    this.locked=true;
  }
}

const defaultState={mode:'none',switching:null};

// Zustand der Verschlüsselung, im Datenbank-Handle zwischengespeichert.
export function encryptionState(db){
  if(!db.encryption){
    const raw=db.prepare("SELECT value FROM settings WHERE key='encryption'").get()?.value;
    db.encryption=raw?{...defaultState,...JSON.parse(raw)}:{...defaultState};
  }
  return db.encryption;
}

export function setEncryptionState(db,state){
  db.prepare("INSERT OR REPLACE INTO settings VALUES ('encryption',?)").run(JSON.stringify(state));
  db.encryption={...defaultState,...state};
}

// Verschlüsselung eingeschaltet oder Daten noch nicht vollständig entschlüsselt.
export const encryptionActive=db=>{
  const {mode,switching}=encryptionState(db);
  return mode==='aead'||Boolean(switching);
};

export const isSensitive=(table,column)=>tenantColumns[table]?.[column]==='sensitive';
export const sensitiveColumns=table=>Object.entries(tenantColumns[table]||{}).filter(([,kind])=>kind==='sensitive').map(([column])=>column);

function unlockedEntry(db){
  const entry=vault.get(db.tenant);
  if(!entry)throw new LockedError();
  return entry;
}

function keyLookup(entry){
  return (id,purpose)=>{
    const found=entry.keys.get(id);
    if(!found||found.purpose!==purpose)throw new EnvelopeError('Der Schlüssel '+id+' fehlt.');
    return found.key;
  };
}

export function sealValue(db,table,column,key,value){
  if(value===null||value===undefined)return value;
  if(encryptionState(db).mode!=='aead')return value;
  const entry=unlockedEntry(db);
  return seal(entry.keys.get(entry.dataKeyId).key,entry.dataKeyId,value,context(db.tenant,table,column,key));
}

export function openValue(db,table,column,key,value){
  if(!isSealed(value))return value;
  return open(value,context(db.tenant,table,column,key),keyLookup(unlockedEntry(db)));
}

// Klartext eines Werts unabhängig vom Modus, z. B. für den Umschreibjob.
export const rawSeal=(entry,tenant,table,column,key,value)=>
  seal(entry.keys.get(entry.dataKeyId).key,entry.dataKeyId,value,context(tenant,table,column,key));
export const rawOpen=(entry,tenant,table,column,key,value)=>
  isSealed(value)?open(value,context(tenant,table,column,key),keyLookup(entry)):value;

export const keyOf=(table,row)=>rowKeys[table].map(column=>row[column]);

// Entschlüsselt alle sensiblen Spalten einer Zeile. Ohne key wird der
// Zeilenschlüssel aus der Zeile selbst gelesen.
export function openRow(db,table,row,key){
  if(!row)return row;
  for(const column of Object.keys(row)){
    if(isSensitive(table,column)&&isSealed(row[column]))row[column]=openValue(db,table,column,key??keyOf(table,row),row[column]);
  }
  return row;
}

// Für Eingänge ohne entsperrte Praxis: nur mit dem öffentlichen Schlüssel.
export function sealForPractice(db,table,column,key,value){
  if(encryptionState(db).mode!=='aead')return value;
  const entry=vault.get(db.tenant);
  if(entry)return sealValue(db,table,column,key,value);
  const inbox=db.prepare("SELECT id,public FROM practice_keys WHERE purpose='inbox' ORDER BY id DESC LIMIT 1").get();
  if(!inbox)throw new LockedError();
  return sealForInbox(inbox.public,inbox.id,value,context(db.tenant,table,column,key));
}
