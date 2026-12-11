// Schlüsselableitung und -verpackung (ARCHITEKTUR.md, Abschnitt 5).
//
//   Passwort ──scrypt (eigener Salt)──► Benutzerschlüssel ──entpackt──► Praxisschlüssel
//   Wiederherstellungsschlüssel ──HKDF──────────────────────entpackt──► Praxisschlüssel
//   Praxisschlüssel ──entpackt──► Datenschlüssel, Indexschlüssel, privater Inbox-Schlüssel
//
// Der Benutzerschlüssel hat einen anderen Salt als der Login-Hash. Der
// gespeicherte Login-Hash hilft daher nicht beim Entschlüsseln.
import {createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, scryptSync, timingSafeEqual} from 'node:crypto';

export const keyLength=32;
export const newKey=()=>randomBytes(keyLength);

// N=2^15, r=8: 32 MiB Speicher, rund 100 ms je Ableitung.
export const defaultKdf={name:'scrypt',N:32768,r:8,p:1};

export function userKey(password,salt,params=defaultKdf){
  if(params.name!=='scrypt')throw Error('Unbekanntes Ableitungsverfahren.');
  return scryptSync(String(password).normalize('NFC'),salt,keyLength,{N:params.N,r:params.r,p:params.p,maxmem:256*params.N*params.r});
}

export class UnwrapError extends Error{
  constructor(){super('Der Schlüssel passt nicht.');}
}

// Verpackt einen Schlüssel: nonce (12) | Chiffrat | Tag (16), AES-256-GCM.
export function wrap(kek,key,aad){
  const nonce=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',kek,nonce);
  cipher.setAAD(Buffer.from(aad,'utf8'));
  return Buffer.concat([nonce,cipher.update(key),cipher.final(),cipher.getAuthTag()]);
}

export function unwrap(kek,wrapped,aad){
  const buffer=Buffer.from(wrapped);
  try{
    const decipher=createDecipheriv('aes-256-gcm',kek,buffer.subarray(0,12));
    decipher.setAAD(Buffer.from(aad,'utf8'));
    decipher.setAuthTag(buffer.subarray(buffer.length-16));
    return Buffer.concat([decipher.update(buffer.subarray(12,buffer.length-16)),decipher.final()]);
  }catch{
    throw new UnwrapError();
  }
}

export const wrapContext=(tenant,holder)=>'praxisraum/v1/wrap/'+tenant+'/'+holder;
export const keyContext=(tenant,id,purpose)=>'praxisraum/v1/key/'+tenant+'/'+id+'/'+purpose;

// --- Wiederherstellungsschlüssel ---
// 32 zufällige Bytes in Crockford-Base32, in Vierergruppen: 52 Zeichen.
const alphabet='0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function newRecoveryKey(){
  const bytes=randomBytes(keyLength);
  let bits=0,value=0,text='';
  for(const byte of bytes){
    value=(value<<8)|byte;bits+=8;
    while(bits>=5){text+=alphabet[(value>>>(bits-5))&31];bits-=5;}
  }
  if(bits)text+=alphabet[(value<<(5-bits))&31];
  return text.match(/.{1,4}/g).join('-');
}

export function parseRecoveryKey(text){
  const clean=String(text??'').toUpperCase().replace(/[\s-]/g,'').replace(/O/g,'0').replace(/[IL]/g,'1');
  if(!/^[0-9A-HJKMNP-TV-Z]{52}$/.test(clean))return null;
  const bytes=[];let bits=0,value=0;
  for(const char of clean){
    value=(value<<5)|alphabet.indexOf(char);bits+=5;
    if(bits>=8){bytes.push((value>>>(bits-8))&255);bits-=8;}
  }
  return Buffer.from(bytes.slice(0,keyLength));
}

// Der Wiederherstellungsschlüssel ist zufällig; eine langsame Ableitung ist unnötig.
export const recoveryKek=(recoveryKey,tenant)=>Buffer.from(hkdfSync('sha256',recoveryKey,Buffer.alloc(0),'praxisraum/v1/recovery/'+tenant,keyLength));

// Suchindex: HMAC-SHA-256 mit dem Indexschlüssel.
export const searchToken=(indexKey,value)=>createHmac('sha256',indexKey).update(String(value)).digest('hex');

export const sameKey=(a,b)=>a.length===b.length&&timingSafeEqual(a,b);

// Schlüssel einer Datei hinter einem Download-Link, abgeleitet aus dem Token.
// Gespeichert wird nur der SHA-256 des Tokens; Hash und Schlüssel sind
// voneinander unabhängig.
export const downloadKey=(token,tenant,id)=>Buffer.from(hkdfSync('sha256',Buffer.from(token,'utf8'),Buffer.alloc(0),'praxisraum/v1/download/'+tenant+'/'+id,keyLength));
