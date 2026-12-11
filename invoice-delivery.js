// Geschützter Rechnungsversand (ARCHITEKTUR.md, Abschnitt 7):
// Öffnungskennwort je Patient, öffentliche Download-Links und der Export
// der Rechnungsliste für Steuerberatung und Aufbewahrung.
import {createHash} from 'node:crypto';
import {patientSecrets,downloads} from './db/delivery.js';
import {audit} from './db/audit.js';
import {newPdfPassword} from './crypto/pdf.js';
import {pdfPasswordFor} from './fake-mail.js';
import {isDraftInvoice} from './invoice-units.js';
import {invoicePresentation} from './invoice-pdf.js';

const hash=value=>createHash('sha256').update(value).digest('hex');
const downloadToken=req=>(req.get('X-Download-Code')||'').match(/^[A-Za-z0-9_-]{43}$/)?.[0];

// Öffentlich erreichbar, ohne Anmeldung. Der Token ist der einzige Ausweis.
export function registerPublicDownloads(app,{registry,database,setting}){
  function lookup(req,res){
    const token=downloadToken(req);
    const id=token&&hash(token);
    const tenant=id&&registry.downloadTokens.tenant(id);
    if(!tenant){res.status(410).json({error:'Dieser Link ist abgelaufen oder ungültig.'});return null;}
    return {token,id,tenant,db:database(tenant)};
  }
  const log=(db,req,target,status)=>audit.log(db,{method:req.method,route:'/public-download',target,status});
  app.get('/api/public-download',(req,res)=>{
    const found=lookup(req,res);
    if(!found)return;
    const info=downloads.info(found.db,found.id);
    if(!info)return res.status(410).json({error:'Dieser Link ist abgelaufen oder wurde zu oft verwendet.'});
    const account=registry.accounts.get(found.tenant);
    const shown=invoicePresentation(found.db,account,setting);
    res.json({practice:shown.practiceName||shown.name||account?.name||'',filename:info.filename,expires:info.expires,remaining:info.remaining,protected:info.protected});
  });
  // POST, damit Vorschaudienste von Mailprogrammen keinen Abruf verbrauchen.
  app.post('/api/public-download',(req,res)=>{
    const found=lookup(req,res);
    if(!found)return;
    const file=downloads.take(found.db,found.id,found.token);
    if(!file){
      log(found.db,req,null,410);
      return res.status(410).json({error:'Dieser Link ist abgelaufen oder wurde zu oft verwendet.'});
    }
    log(found.db,req,file.invoice,200);
    res.set({'Content-Disposition':'attachment; filename="'+file.filename+'"','Cache-Control':'no-store','Referrer-Policy':'no-referrer'})
      .type('pdf').send(Buffer.from(file.bytes));
  });
}

// Löscht abgelaufene Dateien und Tokens.
export function pruneDownloads({registry,database},now=Date.now()){
  for(const tenant of registry.downloadTokens.expiredTenants(now))downloads.prune(database(tenant),now);
  registry.downloadTokens.prune(now);
}

const csvCell=value=>{
  let text=String(value??'');
  // Schutz vor Formeln beim Öffnen in einer Tabellenkalkulation.
  if(/^[=+\-@\t\r]/.test(text))text="'"+text;
  return /[;"\n\r]/.test(text)?'"'+text.replaceAll('"','""')+'"':text;
};
const euro=amount=>new Intl.NumberFormat('de-AT',{minimumFractionDigits:2,maximumFractionDigits:2,useGrouping:false}).format(amount);

export function registerInvoiceDelivery(app,{get,records}){
  app.get('/api/patients/:id/pdf-password',(req,res)=>{
    if(!get(req.db,'patients',req.params.id))return res.sendStatus(404);
    res.json({password:patientSecrets.pdfPassword(req.db,req.params.id)});
  });
  // Erzeugt das Kennwort oder auf Wunsch ein neues.
  app.post('/api/patients/:id/pdf-password',(req,res)=>{
    if(!get(req.db,'patients',req.params.id))return res.sendStatus(404);
    if(req.body?.renew===true){
      const password=newPdfPassword();
      patientSecrets.setPdfPassword(req.db,req.params.id,password);
      return res.json({password,created:true});
    }
    res.json(pdfPasswordFor(req.db,req.params.id));
  });
  // Rechnungsliste im Klartext für Steuerberatung und Aufbewahrung.
  app.get('/api/invoices/export.csv',(req,res)=>{
    const year=/^\d{4}$/.test(String(req.query.year||''))?String(req.query.year):null;
    const patients=new Map(records(req.db,'patients').map(patient=>[patient.id,patient.name]));
    const rows=records(req.db,'invoices').filter(invoice=>!isDraftInvoice(invoice)&&invoice.number&&(!year||invoice.date?.startsWith(year)))
      .sort((a,b)=>a.number.localeCompare(b.number));
    const lines=[['Rechnungsnummer','Rechnungsdatum','Patient','Titel','Betrag (EUR)','Status','Bezug','Storniert am'],
      ...rows.map(invoice=>[invoice.number,invoice.date,patients.get(invoice.patient)||'',invoice.title,euro(invoice.amount),invoice.status,
        invoice.referenceNumber||'',invoice.cancelledOn||''])];
    res.set({'Content-Disposition':'attachment; filename="Rechnungen'+(year?'-'+year:'')+'.csv"','Cache-Control':'no-store'})
      .type('text/csv; charset=utf-8').send('﻿'+lines.map(line=>line.map(csvCell).join(';')).join('\r\n')+'\r\n');
  });
}
