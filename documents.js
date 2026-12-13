// Dokumente in der Patientenakte und Import von Patientenordnern
// (ARCHITEKTUR.md, Abschnitt 4).
//
// Der Import läuft im Browser: Die Praxisleitung wählt einen Ordner, die
// Oberfläche erkennt die Patienten aus den Unterordnern und lädt jede Datei
// einzeln hoch. Der Server legt fehlende Patienten an, speichert die Dateien
// verschlüsselt und merkt sich den Importlauf, damit er sich rückgängig machen
// lässt. Fotos kommen zu den Sitzungsfotos, alles andere zu den Dokumenten.
// Mit „Verlauf extrahieren“ werden Textdokumente zusätzlich gelesen und je
// Datumsblock ein Verlaufseintrag angelegt (history-blocks.js).
import express from 'express';
import {randomUUID,createHash} from 'node:crypto';
import {patientDocuments,imports,importedPhotos} from './db/documents.js';
import {sessionPhotos} from './db/tenant.js';
import {historyEntries,isTextDocument} from './history-blocks.js';
import {extractText} from './document-text.js';
import {isPhoto,galleryPhoto,photoDate} from './import-media.js';
import {savepoint} from './db/transaction.js';
import {maxDocumentBytes} from './patient-import.js';
import {cachedPreview,forgetPreview,missingPreviewReason} from './document-preview.js';

// Im Browser angezeigt werden nur Bilder und PDF; alles andere wird
// heruntergeladen, damit keine hochgeladene Datei als Seite von Praxisraum läuft.
const inlineTypes=new Set(['image/jpeg','image/png','image/gif','image/webp','application/pdf']);
const typesByExtension={
  jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',gif:'image/gif',webp:'image/webp',heic:'image/heic',heif:'image/heif',tif:'image/tiff',tiff:'image/tiff',bmp:'image/bmp',
  pdf:'application/pdf',txt:'text/plain',rtf:'application/rtf',csv:'text/csv',
  doc:'application/msword',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls:'application/vnd.ms-excel',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  odt:'application/vnd.oasis.opendocument.text',ods:'application/vnd.oasis.opendocument.spreadsheet',
  pages:'application/vnd.apple.pages',numbers:'application/vnd.apple.numbers',key:'application/vnd.apple.keynote'
};

// Dateityp aus der Endung; bei Bildern und PDF muss der Inhalt passen.
export function documentType(name,bytes){
  const extension=String(name).toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  const type=typesByExtension[extension]||'application/octet-stream';
  const starts=(hex,offset=0)=>bytes.subarray(offset,offset+hex.length/2).equals(Buffer.from(hex,'hex'));
  const checks={
    'image/jpeg':()=>starts('ffd8ff'),
    'image/png':()=>starts('89504e470d0a1a0a'),
    'image/gif':()=>starts('474946383'),
    'image/webp':()=>bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP',
    'application/pdf':()=>bytes.subarray(0,1024).includes(Buffer.from('%PDF-'))
  };
  return checks[type]&&!checks[type]()?'application/octet-stream':type;
}

function cleanName(value){
  const name=String(value||'').normalize('NFC').replace(/[\u0000-\u001f\u007f\\]/g,'').replace(/\/+/g,'/').replace(/^\/|\/$/g,'').trim();
  return name.length>0&&name.length<=500&&!name.split('/').some(part=>part==='..'||part==='.')?name:null;
}
const validDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&!isNaN(Date.parse(value));

const disposition=(kind,name)=>{
  const base=name.split('/').pop();
  const ascii=base.normalize('NFD').replace(/[^\x20-\x7e]/g,'').replace(/["\\]/g,'')||'Dokument';
  return kind+'; filename="'+ascii+'"; filename*=UTF-8\'\''+encodeURIComponent(base);
};

const view=document=>({id:document.id,patient:document.patient,name:document.name,mime:document.mime,size:document.size,
  modified:document.modified,created:document.created,imported:Boolean(document.import),inline:inlineTypes.has(document.mime)});

const raw=express.raw({type:()=>true,limit:maxDocumentBytes});

export function registerDocuments(app,{records,get,today}){
  // Liest Name, Änderungsdatum und Inhalt einer hochgeladenen Datei; bei
  // ungültigen Angaben antwortet es selbst und liefert null.
  function readUpload(req,res){
    const name=cleanName(req.query.name);
    const modified=req.query.modified?String(req.query.modified):null;
    if(!name){res.status(400).json({error:'Ungültiger Dateiname.'});return null;}
    if(modified&&!validDate(modified)){res.status(400).json({error:'Ungültiges Änderungsdatum.'});return null;}
    const bytes=Buffer.isBuffer(req.body)?req.body:Buffer.alloc(0);
    if(!bytes.length){res.status(400).json({error:'Die Datei ist leer.'});return null;}
    return {name,modified,bytes,sha256:createHash('sha256').update(bytes).digest('hex')};
  }
  // Legt die Datei als Dokument ab; null, wenn sie beim Patienten schon liegt.
  function addDocument(db,patient,importId,{name,modified,bytes,sha256}){
    if(patientDocuments.hashes(db,patient).has(sha256))return null;
    const document={id:randomUUID(),patient,name,mime:documentType(name,bytes),size:bytes.length,modified,created:Date.now(),importId,sha256,bytes};
    patientDocuments.add(db,document);
    return view({...document,import:importId});
  }
  function store(req,res,patient){
    const upload=readUpload(req,res);
    if(!upload)return;
    const document=addDocument(req.db,patient,null,upload);
    if(!document)return res.json({skipped:true,reason:'Schon vorhanden'});
    res.status(201).json(document);
  }

  // Verlaufsnotiz, die ein Import anlegt (nicht verrechenbar, keine Sitzung).
  function addNote(db,importId,patient,{date,title,notes},role){ // role: history, preamble, photos
    const finding={id:randomUUID(),patient,kind:'note',title,date,notes,created:Date.now()};
    records.save(db,'findings',finding);
    imports.addFinding(db,importId,finding.id,role);
    return finding.id;
  }

  app.get('/api/patients/:id/documents',(req,res)=>{
    if(!get(req.db,'patients',req.params.id))return res.sendStatus(404);
    res.json(patientDocuments.forPatient(req.db,req.params.id).map(view));
  });
  app.post('/api/patients/:id/documents',raw,(req,res)=>{
    if(!get(req.db,'patients',req.params.id))return res.sendStatus(404);
    store(req,res,req.params.id);
  });
  app.get('/api/documents/:id',(req,res)=>{
    const document=patientDocuments.get(req.db,req.params.id);
    if(!document)return res.sendStatus(404);
    const inline=inlineTypes.has(document.mime)&&req.query.download===undefined;
    res.set({'Content-Disposition':disposition(inline?'inline':'attachment',document.name),'Referrer-Policy':'no-referrer'});
    res.type(inline?document.mime:'application/octet-stream').send(Buffer.from(document.bytes));
  });
  // Umgewandelte Vorschau (document-preview.js). Wird wie ein Download
  // ausgeliefert, damit der Browser sie nie als Seite von Praxisraum öffnet.
  app.get('/api/documents/:id/preview',async(req,res,next)=>{
    try{
      const document=patientDocuments.get(req.db,req.params.id);
      if(!document)return res.sendStatus(404);
      const preview=await cachedPreview(document,Buffer.from(document.bytes));
      // Keine Vorschau ist kein Fehler: 200 mit Begründung statt 4xx.
      if(!preview)return res.set('Cache-Control','no-store').json({preview:false,reason:await missingPreviewReason(document.name)});
      res.set({'Content-Disposition':'attachment; filename="vorschau"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
      if(preview.note)res.set('X-Preview-Note',encodeURIComponent(preview.note));
      res.type(preview.type).send(preview.body);
    }catch(error){next(error);}
  });
  app.delete('/api/documents/:id',(req,res)=>{
    if(!patientDocuments.delete(req.db,req.params.id))return res.sendStatus(404);
    forgetPreview(req.params.id);
    res.json({ok:true});
  });

  // --- Import ---

  app.get('/api/imports',(req,res)=>res.json(imports.list(req.db)));

  app.post('/api/imports',(req,res)=>{
    const id=randomUUID();
    imports.create(req.db,{id,user:req.user?.id,userName:req.user?.display_name});
    res.status(201).json({id});
  });

  const openImport=(req,res)=>{
    const run=imports.get(req.db,req.params.id);
    if(!run){res.sendStatus(404);return null;}
    if(run.undone){res.status(409).json({error:'Dieser Import wurde bereits rückgängig gemacht.'});return null;}
    return run;
  };

  // Legt einen Patienten aus einem Ordner an. Gibt es inzwischen eine Akte mit
  // gleichem Namen, wird sie nur verwendet, wenn der Client das ausdrücklich will.
  app.post('/api/imports/:id/patients',(req,res)=>{
    if(!openImport(req,res))return;
    const name=String(req.body?.name||'').replace(/\s+/g,' ').trim();
    const birth=req.body?.birth?String(req.body.birth):'';
    if(!name||name.length>150)return res.status(400).json({error:'Bitte einen Namen mit höchstens 150 Zeichen angeben.'});
    if(birth&&!validDate(birth))return res.status(400).json({error:'Ungültiges Geburtsdatum.'});
    const patient={id:randomUUID(),name,email:'',phone:'',birth,sms:false,iban:'',street:'',postcode:'',city:'',country:'',
      emailConsentAddress:'',emailAlternate:'',date:today()};
    savepoint(req.db,()=>{
      records.save(req.db,'patients',patient);
      imports.addPatient(req.db,req.params.id,patient.id);
    });
    res.status(201).json(patient);
  });

  // Eine Datei des Imports. Antwort: {kind:'photo'|'document', skipped?,
  // entries (angelegte Verlaufseinträge), history ('read'|'empty'|'unreadable')}.
  app.post('/api/imports/:id/documents',raw,async(req,res,next)=>{
    try{
      if(!openImport(req,res))return;
      const patient=String(req.query.patient||'');
      if(!get(req.db,'patients',patient))return res.status(404).json({error:'Patient nicht gefunden.'});
      const upload=readUpload(req,res);
      if(!upload)return;
      const importId=req.params.id, day=today();

      // Fotos zu den Sitzungsfotos, an einen Verlaufseintrag des Aufnahmetags.
      if(isPhoto(upload.name)){
        if(importedPhotos.hashes(req.db,patient).has(upload.sha256))return res.json({kind:'photo',skipped:true,reason:'Schon vorhanden'});
        const photo=await galleryPhoto(upload.name,upload.bytes).catch(()=>null);
        if(photo){
          const date=photoDate(upload.bytes,day)||(upload.modified&&upload.modified<=day?upload.modified:day);
          const id=randomUUID();
          savepoint(req.db,()=>{
            const entry=imports.findingOn(req.db,importId,patient,date)??addNote(req.db,importId,patient,{date,title:'Fotos (Import)',notes:''},'photos');
            sessionPhotos.add(req.db,{id,type:'findings',entry,...photo});
            importedPhotos.add(req.db,{photo:id,importId,patient,sha256:upload.sha256});
          });
          return res.status(201).json({kind:'photo',id,date});
        }
        // Nicht lesbares Bild: unverändert zu den Dokumenten.
      }

      const wantHistory=req.query.history==='1'&&isTextDocument(upload.name);
      if(patientDocuments.hashes(req.db,patient).has(upload.sha256))return res.json({kind:'document',skipped:true,reason:'Schon vorhanden'});
      const text=wantHistory?await extractText(upload.name,upload.bytes):null;
      const entries=text?historyEntries(text,{name:upload.name,modified:upload.modified,today:day}):[];
      let document=null;
      savepoint(req.db,()=>{
        document=addDocument(req.db,patient,importId,upload);
        if(document)for(const entry of entries)addNote(req.db,importId,patient,entry,entry.preamble?'preamble':'history');
      });
      if(!document)return res.json({kind:'document',skipped:true,reason:'Schon vorhanden'});
      res.status(201).json({kind:'document',...document,entries:entries.length,
        history:wantHistory?(text?(entries.length?'read':'empty'):'unreadable'):undefined});
    }catch(error){next(error);}
  });

  // Rückgängig: entfernt die importierten Dateien, Fotos und Verlaufseinträge
  // und die vom Import angelegten Patienten, sofern bei ihnen inzwischen
  // nichts anderes erfasst wurde.
  app.delete('/api/imports/:id',(req,res)=>{
    if(!openImport(req,res))return;
    const result={documents:0,entries:0,photos:0,patients:0,kept:[]};
    savepoint(req.db,()=>{
      result.photos=req.db.prepare('SELECT COUNT(*) AS n FROM imported_photos WHERE import=?').get(req.params.id).n;
      // Verlaufseinträge des Imports, mitsamt ihren Fotos.
      for(const finding of imports.findings(req.db,req.params.id)){
        if(req.db.prepare("SELECT role FROM import_findings WHERE finding=?").get(finding).role!=='photos')result.entries++;
        records.remove(req.db,'findings',finding);
      }
      result.documents=imports.deleteDocuments(req.db,req.params.id);
      forgetPreview();
      for(const patient of imports.createdPatients(req.db,req.params.id)){
        const other=req.db.prepare(`SELECT 1 FROM findings WHERE patient=? UNION ALL SELECT 1 FROM invoices WHERE patient=?
          UNION ALL SELECT 1 FROM appointments WHERE patient=? UNION ALL SELECT 1 FROM patient_documents WHERE patient=?
          UNION ALL SELECT 1 FROM questionnaire_responses WHERE patient=? LIMIT 1`).get(patient,patient,patient,patient,patient);
        if(other){result.kept.push(get(req.db,'patients',patient)?.name||patient);continue;}
        records.remove(req.db,'patients',patient);
        result.patients++;
      }
      imports.markUndone(req.db,req.params.id);
    });
    res.json(result);
  });
}
