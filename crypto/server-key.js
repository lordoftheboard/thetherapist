// Schlüssel des Servers. Er schützt Anmeldegeheimnisse in der Registry
// (TOTP), die schon vor dem Entsperren einer Praxis gebraucht werden.
import {readFileSync, writeFileSync, mkdirSync, existsSync, statSync} from 'node:fs';
import {dirname} from 'node:path';
import {randomBytes, hkdfSync} from 'node:crypto';

export class ServerKeyError extends Error {}

// Datei enthält 32 Bytes als Base64 (eine Zeile). Fehlt sie und ist create
// erlaubt, wird sie mit Rechten 0600 angelegt.
export function loadServerKey(file,{create=false}={}){
  if(!existsSync(file)){
    if(!create)throw new ServerKeyError('Der Serverschlüssel '+file+' fehlt. Anlegen mit: openssl rand -base64 32 > '+file);
    mkdirSync(dirname(file),{recursive:true,mode:0o700});
    writeFileSync(file,randomBytes(32).toString('base64')+'\n',{mode:0o600,flag:'wx'});
  }
  if(process.platform!=='win32'&&(statSync(file).mode&0o077))throw new ServerKeyError('Der Serverschlüssel '+file+' ist für andere Benutzer lesbar. Bitte chmod 600 setzen.');
  const key=Buffer.from(readFileSync(file,'utf8').trim(),'base64');
  if(key.length!==32)throw new ServerKeyError('Der Serverschlüssel '+file+' muss 32 Bytes als Base64 enthalten.');
  return key;
}

// Eigener Schlüssel je Zweck, damit der Serverschlüssel selbst nie direkt verwendet wird.
export const serverSubkey=(key,purpose)=>Buffer.from(hkdfSync('sha256',key,Buffer.alloc(0),'praxisraum/v1/server/'+purpose,32));
