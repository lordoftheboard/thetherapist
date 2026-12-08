import {invoiceTitle,isDraftInvoice} from './invoice-units.js';
import PDFDocument from 'pdfkit';
import sharp from 'sharp';
import {normalizeIban,validIban} from './banking.js';
import {invoicePositions} from './tariff-types.js';

const settingsKey='invoice-presentation';
const formatDate=date=>date?.split('-').reverse().join('.')||'';
const money=cents=>new Intl.NumberFormat('de-AT',{style:'currency',currency:'EUR'}).format(cents/100);
const defaults=user=>({name:user,greeting:'Mit freundlichen Grüßen',iban:''});

export function invoicePresentation(db,account,setting){
  return {...defaults(account.user),...JSON.parse(setting(db,settingsKey)||'{}')};
}

export function registerInvoicePdf(app,{get,setting,set}){
  const read=req=>invoicePresentation(req.db,req.account,setting);
  const summary=({signature,...details})=>({...details,hasSignature:!!signature});
  app.get('/api/invoice-settings',(req,res)=>res.json(summary(read(req))));
  app.post('/api/invoice-settings',async(req,res)=>{
    const {name,greeting,iban,signature}=req.body||{};
    const bank=normalizeIban(iban);
    if(typeof name!=='string'||!name.trim()||name.trim().length>150||typeof greeting!=='string'||greeting.trim().length>500||(bank&&!validIban(bank))){
      return res.status(400).json({error:'Bitte prüfe Name, Grußformel und IBAN.'});
    }
    let image;
    if(signature!==undefined&&signature!==null){
      const encoded=typeof signature==='string'&&signature.match(/^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/);
      if(!encoded||encoded[1].length>5_600_000)return res.status(400).json({error:'Bitte eine PNG-, JPEG- oder WebP-Datei bis 4 MB auswählen.'});
      try{
        image=(await sharp(Buffer.from(encoded[1],'base64'),{limitInputPixels:20_000_000})
          .rotate().resize(800,320,{fit:'inside',withoutEnlargement:true}).png().toBuffer()).toString('base64');
      }catch{return res.status(400).json({error:'Die Unterschrift konnte nicht als Bild gelesen werden.'});}
    }
    const updated={name:name.trim(),greeting:greeting.trim(),iban:bank,signature:signature===null?null:image??read(req).signature};
    set(req.db,settingsKey,JSON.stringify(updated));
    res.json(summary(updated));
  });
  app.get('/api/invoice-settings/signature',(req,res)=>{
    const {signature}=read(req);
    if(!signature)return res.sendStatus(404);
    res.type('png').send(Buffer.from(signature,'base64'));
  });
  app.get('/api/invoices/:id/pdf',async(req,res)=>{
    const invoice=get(req.db,'invoices',req.params.id);
    if(!invoice)return res.sendStatus(404);
    const pdf=await createInvoicePdf(req.db,invoice,req.account,{get,setting});
    if(!pdf)return res.sendStatus(404);
    sendInlinePdf(res,pdf.filename,pdf.bytes);
  });
}

export function createInvoicePdf(db,invoice,account,{get,setting}){
  const stored=db.prepare('SELECT presentation FROM invoice_documents WHERE id=?').get(invoice.id);
  const presentation=stored?JSON.parse(stored.presentation):{
    patient:get(db,'patients',invoice.patient),practice:account.name,settings:invoicePresentation(db,account,setting)
  };
  if(!presentation.patient)return null;
  if(isDraftInvoice(invoice))presentation.settings={...presentation.settings,signature:null};
  const filename=(isDraftInvoice(invoice)?'Rechnungsentwurf':invoice.number).replace(/[^a-zA-Z0-9_-]/g,'-')+'.pdf';
  return new Promise((resolve,reject)=>{
    const doc=new PDFDocument({size:'A4',margin:48,info:{Title:invoiceTitle(invoice)}});
    const chunks=[];
    doc.on('data',chunk=>chunks.push(chunk));
    doc.once('error',reject);
    doc.once('end',()=>resolve({filename,bytes:Buffer.concat(chunks)}));
    renderInvoice(doc,invoice,presentation.patient,presentation.settings,presentation.practice);
    doc.end();
  });
}

export function sendInlinePdf(res,filename,bytes){
  res.type('pdf').set('Content-Disposition','inline; filename="'+filename+'"').send(Buffer.from(bytes));
}

function renderInvoice(doc,invoice,patient,settings,practice){
  const left=48;
  const width=doc.page.width-left*2;
  const bottom=doc.page.height-48;
  const ink='#242338';
  const accent='#403383';
  const normal=()=>doc.font('Helvetica').fontSize(10).fillColor(ink);
  const bold=()=>doc.font('Helvetica-Bold').fillColor(ink);
  const header=invoiceTitle(invoice);
  bold().fontSize(11).text(patient.name,left,52,{width:width*0.57});
  normal();
  for(const line of [patient.street,[patient.postcode,patient.city].filter(Boolean).join(' '),patient.country]){
    if(line)doc.text(line,left,doc.y,{width:width*0.57});
  }
  const addressEnd=doc.y;
  bold().fontSize(12).text(practice,left+width*0.59,52,{width:width*0.41,align:'right'});
  const top=Math.max(addressEnd,doc.y,94)+27;
  bold().fontSize(23).text(header,left,top,{width});
  normal().text('Rechnungsdatum  '+formatDate(invoice.date),left,doc.y+6,{width});
  if(invoice.referenceNumber)normal().text('Bezug: Rechnung '+invoice.referenceNumber,left,doc.y+4,{width});
  if(invoice.status==='Storniert')bold().fontSize(11).text('STORNIERT',left,doc.y+4,{width});
  bold().fontSize(13).text(invoice.title,left,doc.y+18,{width});
  let y=doc.y+18;
  const columns=[['Leistung',151],['Datum',101],['Dauer',53],['Anz.',37],['Einzelpreis',76],['Betrag',width-418]];
  function tableRow(values,style){
    const isHeader=style==='header';
    doc.font(isHeader?'Helvetica-Bold':'Helvetica').fontSize(isHeader?9:10);
    const height=Math.max(26,...values.map((value,i)=>doc.heightOfString(value,{width:columns[i][1]-14})+14));
    if(y+height>bottom){
      doc.addPage();
      bold().fontSize(12).text(header,left,50);
      y=76;
      tableRow(columns.map(([label])=>label),'header');
      normal();
    }
    doc.rect(left,y,width,height).fill(isHeader?accent:style==='stripe'?'#f4f3fa':'#ffffff');
    doc.fillColor(isHeader?'#ffffff':ink);
    let x=left;
    values.forEach((value,i)=>{
      const cell=columns[i][1];
      doc.text(value,x+7,y+7,{width:cell-14,align:i>=3?'right':'left'});
      x+=cell;
    });
    doc.moveTo(left,y+height).lineTo(left+width,y+height).lineWidth(0.5).stroke('#dedbea');
    y+=height;
  }
  tableRow(columns.map(([label])=>label),'header');
  const rows=invoicePositions(invoice.positions||[],invoice.positionMode);
  if(!rows.length)tableRow([invoice.title,'','','','',money(Math.round(invoice.amount*100))]);
  rows.forEach((row,index)=>{
    const style=index%2?'stripe':'';
    for(let offset=0;offset<row.dates.length;offset+=8){
      const dates=row.dates.slice(offset,offset+8).map(formatDate).join(', ');
      tableRow(offset?[row.label,dates,'','','','']:[row.label,dates,row.duration?row.duration+' min':'–',String(row.dates.length),money(row.priceCents),money(row.totalCents)],style);
    }
  });
  normal();
  const greetingHeight=doc.heightOfString(settings.greeting,{width});
  const space=100+greetingHeight+(settings.iban?45:0)+(settings.signature?66:0);
  if(y+space>bottom){doc.addPage();y=52;}
  bold().fontSize(14).text('Rechnungsbetrag  '+money(Math.round(invoice.amount*100)),left,y+16,{width,align:'right'});
  normal();
  if(settings.iban&&!invoice.creditFor&&invoice.status!=='Storniert'){
    doc.text('Ich bitte um rasche Überweisung auf folgendes Konto:',left,doc.y+24,{width});
    bold().fontSize(11).text(settings.iban.replace(/.{4}(?=.)/g,'$& '),left,doc.y+3,{width});
  }
  normal();
  if(settings.greeting)doc.text(settings.greeting,left,doc.y+24,{width});
  bold().fontSize(11).text(settings.name,left,doc.y+(settings.greeting?5:24),{width});
  if(settings.signature)doc.image(Buffer.from(settings.signature,'base64'),left,doc.y+8,{fit:[145,54]});
}
