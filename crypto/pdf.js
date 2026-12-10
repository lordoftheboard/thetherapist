// Kennwortschutz für PDFs nach ISO 32000-2: AES-256, Revision 6.
//
// PDFKit beherrscht AES-256 nur in Revision 5. Dort prüft ein einziger
// SHA-256-Durchlauf das Kennwort, was sich sehr schnell durchprobieren lässt.
// Revision 6 verschlüsselt die Inhalte identisch (AESV3 mit einem zufälligen
// Dateischlüssel) und unterscheidet sich nur in der Ableitung aus dem
// Kennwort (Algorithmus 2.B, iteriert mit SHA-256/384/512 und AES-128).
// Deshalb lässt protectPdf PDFKit verschlüsseln und ersetzt vor dem Schreiben
// die kennwortabhängigen Einträge U, UE, O, OE und R durch die Werte nach
// Revision 6. Der Dateischlüssel bleibt derselbe.
import {createCipheriv, createHash, randomBytes} from 'node:crypto';

// Algorithmus 2.B (ISO 32000-2, 7.6.4.3.4).
export function hash2B(password,salt,userKey=Buffer.alloc(0)){
  let k=createHash('sha256').update(Buffer.concat([password,salt,userKey])).digest();
  for(let round=0;;round++){
    const block=Buffer.concat([password,k,userKey]);
    const k1=Buffer.concat(Array(64).fill(block));
    const cipher=createCipheriv('aes-128-cbc',k.subarray(0,16),k.subarray(16,32));
    cipher.setAutoPadding(false);
    const e=Buffer.concat([cipher.update(k1),cipher.final()]);
    let sum=0;
    for(let i=0;i<16;i++)sum+=e[i];
    k=createHash(['sha256','sha384','sha512'][sum%3]).update(e).digest();
    if(round>=63&&e[e.length-1]<=round-31)break;
  }
  return k.subarray(0,32);
}

// Kennwort als UTF-8 nach SASLprep, höchstens 127 Byte. Unsere Kennwörter
// bestehen nur aus ASCII, daher genügt NFKC.
export const passwordBytes=password=>Buffer.from(String(password).normalize('NFKC'),'utf8').subarray(0,127);

function aes256NoIv(key,data){
  const cipher=createCipheriv('aes-256-cbc',key,Buffer.alloc(16));
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(data),cipher.final()]);
}

export function r6Entries(fileKey,userPassword,ownerPassword){
  const user=passwordBytes(userPassword), owner=passwordBytes(ownerPassword);
  const userValidation=randomBytes(8), userKeySalt=randomBytes(8);
  const U=Buffer.concat([hash2B(user,userValidation),userValidation,userKeySalt]);
  const UE=aes256NoIv(hash2B(user,userKeySalt),fileKey);
  const ownerValidation=randomBytes(8), ownerKeySalt=randomBytes(8);
  const O=Buffer.concat([hash2B(owner,ownerValidation,U),ownerValidation,ownerKeySalt]);
  const OE=aes256NoIv(hash2B(owner,ownerKeySalt,U),fileKey);
  return {U,UE,O,OE};
}

// Optionen für new PDFDocument(...) und anschließend upgradeToR6(doc).
export function protectedPdfOptions(password){
  return {
    pdfVersion:'1.7ext3',
    userPassword:password,
    // Zufälliges Besitzerkennwort: Einschränkungen lassen sich nicht mit dem
    // Öffnungskennwort aufheben. Drucken und Kopieren bleiben erlaubt.
    ownerPassword:randomBytes(24).toString('base64url'),
    permissions:{printing:'highResolution',copying:true,modifying:false,annotating:false,fillingForms:false,contentAccessibility:true,documentAssembly:false}
  };
}

export function upgradeToR6(doc,options){
  const security=doc._security;
  const dict=security?.dictionary?.data;
  if(!dict||dict.V!==5||!security.encryptionKey)throw Error('PDF ist nicht mit AES-256 vorbereitet.');
  const fileKey=Buffer.from(security.encryptionKey);
  Object.assign(dict,r6Entries(fileKey,options.userPassword,options.ownerPassword),{R:6});
  // Kennzeichnung nach Adobe-Erweiterung 8 (AES-256 Revision 6 in PDF 1.7).
  doc._root.data.Extensions={ADBE:{BaseVersion:'1.7',ExtensionLevel:8}};
}

// Zufälliges Öffnungskennwort: 16 Kleinbuchstaben und Ziffern ohne l, o, 0, 1
// (32 Zeichen, 80 Bit), in Vierergruppen mit Bindestrich zum Diktieren.
const alphabet='abcdefghijkmnpqrstuvwxyz23456789';
export function newPdfPassword(){
  const bytes=randomBytes(16);
  let text='';
  for(const byte of bytes)text+=alphabet[byte&31];
  return text.match(/.{4}/g).join('-');
}
