// Speicherformat verschlüsselter Felder (ARCHITEKTUR.md, Abschnitt 5).
//
// Ein verschlüsselter Wert ist ein BLOB mit diesem Aufbau:
//
//   magic    4 Byte  00 50 52 58 ("\0PRX")
//   version  1 Byte  1
//   mode     1 Byte  1 = aead (AES-256-GCM mit Datenschlüssel)
//                    2 = inbox (X25519 + HKDF-SHA-256 + AES-256-GCM, nur Empfänger kann lesen)
//   type     1 Byte  0 = Text (UTF-8), 1 = Bytes
//   key      4 Byte  ID des Schlüssels in practice_keys (Big Endian)
//   [inbox]  32 Byte flüchtiger öffentlicher X25519-Schlüssel des Absenders
//   nonce    12 Byte zufällig
//   payload  Chiffrat, danach 16 Byte GCM-Tag (wie bei WebCrypto)
//
// Zusätzlich authentifiziert sind der gesamte Kopf und der Kontext
// (Praxis, Tabelle, Spalte, Zeile). Ein Wert lässt sich daher nicht
// unbemerkt in eine andere Zeile, Spalte oder Praxis kopieren.
//
// Werte ohne diesen Kopf sind Klartext (Modus none). Bilder und PDFs beginnen
// nie mit einem Nullbyte gefolgt von "PRX", Text wird nie als BLOB gespeichert.
//
// Alle Verfahren gibt es auch in WebCrypto, damit ein Client das Format später
// selbst lesen kann. Der Server nutzt node:crypto synchron, weil die
// Speicherschicht innerhalb synchroner SQLite-Transaktionen arbeitet.
import {createCipheriv, createDecipheriv, randomBytes, generateKeyPairSync, createPublicKey, createPrivateKey, diffieHellman, hkdfSync} from 'node:crypto';

const magic=Buffer.from([0x00,0x50,0x52,0x58]);
export const formatVersion=1;
export const modes={aead:1,inbox:2};
const types={text:0,bytes:1};
const fixedHeader=magic.length+1+1+1+4;
const nonceLength=12, tagLength=16, publicLength=32;

export class EnvelopeError extends Error{}

export function isSealed(value){
  return value instanceof Uint8Array&&value.length>=fixedHeader+nonceLength+tagLength&&
    value[0]===0&&value[1]===0x50&&value[2]===0x52&&value[3]===0x58;
}

// Kontext als zusätzliche authentifizierte Daten.
export function context(tenant,table,column,key){
  return [tenant,table,column,...[key].flat().map(String)].join('\u001f');
}

function header(mode,type,keyId,extra=Buffer.alloc(0)){
  const head=Buffer.alloc(fixedHeader);
  magic.copy(head,0);
  head[4]=formatVersion;head[5]=mode;head[6]=type;
  head.writeUInt32BE(keyId,7);
  return Buffer.concat([head,extra]);
}

function plain(value){
  if(typeof value==='string')return {type:types.text,bytes:Buffer.from(value,'utf8')};
  if(value instanceof Uint8Array)return {type:types.bytes,bytes:Buffer.from(value.buffer,value.byteOffset,value.byteLength)};
  throw new EnvelopeError('Nur Text und Bytes können verschlüsselt werden.');
}

function gcmSeal(key,head,aad,bytes){
  const nonce=randomBytes(nonceLength);
  const cipher=createCipheriv('aes-256-gcm',key,nonce);
  cipher.setAAD(Buffer.concat([head,nonce,Buffer.from(aad,'utf8')]));
  return Buffer.concat([head,nonce,cipher.update(bytes),cipher.final(),cipher.getAuthTag()]);
}

function gcmOpen(key,head,nonce,aad,body){
  try{
    const decipher=createDecipheriv('aes-256-gcm',key,nonce);
    decipher.setAAD(Buffer.concat([head,nonce,Buffer.from(aad,'utf8')]));
    decipher.setAuthTag(body.subarray(body.length-tagLength));
    return Buffer.concat([decipher.update(body.subarray(0,body.length-tagLength)),decipher.final()]);
  }catch{
    throw new EnvelopeError('Ein verschlüsselter Wert ist beschädigt oder gehört nicht an diese Stelle.');
  }
}

function result(type,bytes){
  if(type===types.text)return bytes.toString('utf8');
  if(type===types.bytes)return new Uint8Array(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  throw new EnvelopeError('Unbekannter Werttyp.');
}

// Liest den Kopf, ohne zu entschlüsseln.
export function inspect(value){
  if(!isSealed(value))return null;
  const buffer=Buffer.from(value.buffer,value.byteOffset,value.byteLength);
  if(buffer[4]!==formatVersion)throw new EnvelopeError('Unbekannte Formatversion '+buffer[4]+'.');
  return {mode:buffer[5],type:buffer[6],keyId:buffer.readUInt32BE(7),buffer};
}

export function seal(key,keyId,value,aad){
  const {type,bytes}=plain(value);
  return gcmSeal(key,header(modes.aead,type,keyId),aad,bytes);
}

// keys(keyId) liefert den Datenschlüssel bzw. für Inbox-Werte den privaten Schlüssel.
export function open(value,aad,keys){
  const info=inspect(value);
  if(!info)return value;
  const {mode,type,keyId,buffer}=info;
  if(mode===modes.aead){
    const head=buffer.subarray(0,fixedHeader);
    const nonce=buffer.subarray(fixedHeader,fixedHeader+nonceLength);
    return result(type,gcmOpen(keys(keyId,'data'),head,nonce,aad,buffer.subarray(fixedHeader+nonceLength)));
  }
  if(mode===modes.inbox){
    const head=buffer.subarray(0,fixedHeader+publicLength);
    const ephemeral=buffer.subarray(fixedHeader,fixedHeader+publicLength);
    const nonce=buffer.subarray(fixedHeader+publicLength,fixedHeader+publicLength+nonceLength);
    const privateKey=keys(keyId,'inbox');
    const key=inboxKey(privateKey,rawPublic(createPublicKey(privateKey)),ephemeral,'open');
    return result(type,gcmOpen(key,head,nonce,aad,buffer.subarray(fixedHeader+publicLength+nonceLength)));
  }
  throw new EnvelopeError('Unbekannter Verschlüsselungsmodus.');
}

// --- Inbox: verschlüsseln nur mit dem öffentlichen Schlüssel der Praxis ---

const rawPublic=key=>Buffer.from(key.export({format:'jwk'}).x,'base64url');
const publicFromRaw=raw=>createPublicKey({key:{kty:'OKP',crv:'X25519',x:Buffer.from(raw).toString('base64url')},format:'jwk'});

export function inboxKeyPair(){
  const {publicKey,privateKey}=generateKeyPairSync('x25519');
  return {publicKey:rawPublic(publicKey),privateKey:privateKey.export({format:'der',type:'pkcs8'})};
}
export const inboxPrivateKey=der=>createPrivateKey({key:Buffer.from(der),format:'der',type:'pkcs8'});

function inboxKey(privateKey,recipientPublic,ephemeralPublic,direction){
  const peer=direction==='seal'?publicFromRaw(recipientPublic):publicFromRaw(ephemeralPublic);
  const shared=diffieHellman({privateKey,publicKey:peer});
  return Buffer.from(hkdfSync('sha256',shared,Buffer.concat([ephemeralPublic,recipientPublic]),'praxisraum/inbox/v1',32));
}

export function sealForInbox(recipientPublic,keyId,value,aad){
  const {type,bytes}=plain(value);
  const ephemeral=generateKeyPairSync('x25519');
  const ephemeralPublic=rawPublic(ephemeral.publicKey);
  const key=inboxKey(ephemeral.privateKey,Buffer.from(recipientPublic),ephemeralPublic,'seal');
  return gcmSeal(key,header(modes.inbox,type,keyId,ephemeralPublic),aad,bytes);
}
