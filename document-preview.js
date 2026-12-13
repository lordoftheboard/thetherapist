// Vorschau für Dokumente, die der Browser nicht selbst darstellen kann
// (ARCHITEKTUR.md, Abschnitt 4).
//
// GET /api/documents/:id/preview liefert eines von:
//   application/pdf   Office-Dateien (Word, Excel, PowerPoint, OpenDocument,
//                     Pages, Numbers, Keynote, RTF …) über LibreOffice
//   image/png         HEIC/HEIF, TIFF, BMP und andere Bildformate;
//                     am Mac ohne LibreOffice auch die Quick-Look-Vorschau
//   text/html         am Mac ohne LibreOffice: Word/RTF/ODT über textutil
//   text/plain        alte Word-Dateien (.doc) ohne LibreOffice, Textdateien
// oder 415 mit einer Erklärung, wenn keine Vorschau möglich ist.
//
// Die Programme bekommen eine entschlüsselte Kopie in einem eigenen
// temporären Ordner (nur für diesen Benutzer lesbar), der danach sofort
// gelöscht wird. Ergebnisse werden kurz im Speicher gehalten, damit das
// Blättern zwischen Dokumenten nicht jedes Mal neu umwandelt.
import {execFile} from 'node:child_process';
import {mkdtemp,writeFile,readFile,readdir,rm,access} from 'node:fs/promises';
import {constants} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

const officeTypes=new Set(['doc','docx','docm','dot','dotx','rtf','odt','ott','fodt','wpd','wps','abw',
  'xls','xlsx','xlsm','xlsb','ods','fods','csv',
  'ppt','pptx','pps','ppsx','odp','fodp','odg',
  'pages','numbers','key','vsd','vsdx','pub','xps','sxw','sxc','sxi']);
const imageTypes=new Set(['heic','heif','tif','tiff','bmp','avif','ico','jp2','psd','svg']);
const textutilTypes=new Set(['doc','docx','rtf','odt','wordml','webarchive']);

const extension=name=>String(name).toLowerCase().match(/\.([a-z0-9]+)$/)?.[1]||'';
const run=(file,args,options={})=>new Promise((resolve,reject)=>execFile(file,args,{timeout:90_000,maxBuffer:64*1024*1024,windowsHide:true,...options},
  (error,stdout)=>error?reject(error):resolve(stdout)));
const exists=file=>access(file,constants.X_OK).then(()=>true,()=>false);

// LibreOffice: Umgebungsvariable, PATH oder die üblichen Installationsorte.
let officeLookup;
export function findOffice(){
  officeLookup??=(async()=>{
    const names=process.platform==='win32'?['soffice.exe']:['soffice','libreoffice'];
    const candidates=[process.env.PRAXISRAUM_SOFFICE,
      ...String(process.env.PATH||'').split(path.delimiter).filter(Boolean).flatMap(dir=>names.map(name=>path.join(dir,name))),
      '/Applications/LibreOffice.app/Contents/MacOS/soffice',
      'C:\\Program Files\\LibreOffice\\program\\soffice.exe','C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe'].filter(Boolean);
    for(const candidate of candidates)if(await exists(candidate))return candidate;
    return null;
  })();
  return officeLookup;
}
const onMac=process.platform==='darwin';

// Immer nur eine Umwandlung gleichzeitig: LibreOffice teilt sein Profil nicht.
let queue=Promise.resolve();
const serial=task=>{const result=queue.then(task,task);queue=result.catch(()=>{});return result;};

let profile;
async function withTemp(name,bytes,task){
  const dir=await mkdtemp(path.join(tmpdir(),'praxisraum-vorschau-'));
  try{
    const input=path.join(dir,'dokument.'+(extension(name)||'bin'));
    await writeFile(input,bytes,{mode:0o600});
    return await task(dir,input);
  }finally{await rm(dir,{recursive:true,force:true});}
}

// Wandelt mit LibreOffice um: als PDF (Vorschau) oder als Text (Verlaufsimport).
async function convertWithOffice(office,name,bytes,target,suffix){
  profile??=mkdtemp(path.join(tmpdir(),'praxisraum-office-'));
  const profileUrl='file://'+(process.platform==='win32'?'/':'')+(await profile).replaceAll('\\','/');
  return serial(()=>withTemp(name,bytes,async(dir,input)=>{
    const out=path.join(dir,'out');
    await run(office,['-env:UserInstallation='+profileUrl,'--headless','--norestore','--nolockcheck','--convert-to',target,'--outdir',out,input]);
    const file=(await readdir(out).catch(()=>[])).find(entry=>entry.endsWith(suffix));
    if(!file)throw Error('LibreOffice hat nichts erzeugt.');
    return readFile(path.join(out,file));
  }));
}
const viaOffice=async(office,name,bytes)=>({type:'application/pdf',body:await convertWithOffice(office,name,bytes,'pdf','.pdf')});

// Text eines Office-Dokuments über LibreOffice, oder null ohne LibreOffice.
export async function officeText(name,bytes){
  const office=await findOffice();
  if(!office)return null;
  return (await convertWithOffice(office,name,bytes,'txt:Text (encoded):UTF8','.txt')).toString('utf8').replace(/^\uFEFF/,'');
}

async function viaImage(name,bytes){
  const type=extension(name);
  if(type==='heic'||type==='heif'){
    try{
      const convert=(await import('heic-convert')).default;
      const png=await convert({buffer:bytes,format:'PNG'});
      return {type:'image/png',body:await sharp(Buffer.from(png)).resize(2400,2400,{fit:'inside',withoutEnlargement:true}).png().toBuffer()};
    }catch{/* z. B. AVIF in .heif: weiter mit sharp */}
  }
  return {type:'image/png',body:await sharp(bytes,{failOn:'none',limitInputPixels:100_000_000}).rotate()
    .resize(2400,2400,{fit:'inside',withoutEnlargement:true}).png().toBuffer()};
}

// macOS ohne LibreOffice: Bordmittel.
async function viaMac(name,bytes){
  const type=extension(name);
  if(textutilTypes.has(type))return withTemp(name,bytes,async(dir,input)=>({type:'text/html',
    body:Buffer.from(await run('/usr/bin/textutil',['-convert','html','-stdout','-noload','-nostore',input],{encoding:'buffer'}))}));
  if(imageTypes.has(type))return withTemp(name,bytes,async(dir,input)=>{
    const output=path.join(dir,'bild.png');
    await run('/usr/bin/sips',['-s','format','png',input,'--out',output]);
    return {type:'image/png',body:await readFile(output)};
  });
  // Quick Look: Bild der ersten Seite (Pages, Numbers, Keynote, Excel …).
  return withTemp(name,bytes,async(dir,input)=>{
    await run('/usr/bin/qlmanage',['-t','-s','1600','-o',dir,input]);
    const file=(await readdir(dir)).find(entry=>entry.endsWith('.png'));
    if(!file)throw Error('Quick Look hat keine Vorschau erzeugt.');
    return {type:'image/png',body:await readFile(path.join(dir,file)),note:'Quick-Look-Vorschau der ersten Seite. Für eine vollständige Vorschau LibreOffice installieren.'};
  });
}

async function viaWordExtractor(bytes){
  const {default:WordExtractor}=await import('word-extractor');
  const extracted=await new WordExtractor().extract(bytes);
  return {type:'text/plain',body:Buffer.from(extracted.getBody()),note:'Nur der Text, ohne Formatierung. Für eine originalgetreue Vorschau LibreOffice installieren.'};
}

// Sieht der Inhalt wie Text aus (kein Nullbyte, gültiges UTF-8 oder Windows-1252)?
export function looksLikeText(bytes){
  const head=bytes.subarray(0,8192);
  if(head.includes(0))return false;
  let control=0;
  for(const byte of head)if(byte<9||(byte>13&&byte<32))control++;
  return control<=head.length/100;
}

export async function makePreview(name,bytes,{office=findOffice,mac=onMac}={}){
  const type=extension(name);
  const soffice=await office();
  const attempts=[];
  if(imageTypes.has(type)&&type!=='svg')attempts.push(()=>viaImage(name,bytes));
  if(soffice&&officeTypes.has(type))attempts.push(()=>viaOffice(soffice,name,bytes));
  if(mac&&(officeTypes.has(type)||imageTypes.has(type)||textutilTypes.has(type)))attempts.push(()=>viaMac(name,bytes));
  if(soffice&&imageTypes.has(type))attempts.push(()=>viaOffice(soffice,name,bytes));
  if(type==='doc')attempts.push(()=>viaWordExtractor(bytes));
  // Office-Formate als Rohtext wären unlesbar (RTF zeigt der Browser selbst lesbar an).
  if(!officeTypes.has(type)&&looksLikeText(bytes))attempts.push(async()=>({type:'text/plain',body:bytes}));
  for(const attempt of attempts){
    try{return await attempt();}catch{/* nächste Möglichkeit */}
  }
  return null;
}

// Hinweis, wenn keine Vorschau möglich ist.
export async function missingPreviewReason(name){
  if(officeTypes.has(extension(name))&&!await findOffice())
    return 'Für eine Vorschau dieses Dateityps muss auf dem Praxisrechner LibreOffice installiert sein (kostenlos, libreoffice.org).';
  return 'Für diesen Dateityp gibt es keine Vorschau.';
}

// Kleiner Zwischenspeicher, Schlüssel: Dokument-ID (zufällig, über alle Praxen eindeutig).
const cache=new Map(), cacheLimit=64*1024*1024;
let cached=0;
export async function cachedPreview(document,bytes,make=makePreview){
  const key=document.id; // Dokumente ändern sich nie, nur löschen.
  if(cache.has(key)){const hit=cache.get(key);cache.delete(key);cache.set(key,hit);return hit;}
  const result=await make(document.name,bytes);
  if(result&&result.body.length<cacheLimit/4){
    cache.set(key,result);cached+=result.body.length;
    for(const [old,value] of cache){if(cached<=cacheLimit)break;cache.delete(old);cached-=value.body.length;}
  }
  return result;
}
export function forgetPreview(id){
  for(const [key,value] of cache)if(id===undefined||key===id){cache.delete(key);cached-=value.body.length;}
}
