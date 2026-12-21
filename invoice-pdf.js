import {prescriptionReferences} from './prescriptions.js';
import {cleanEmail,validEmail} from './mail-policy.js';
import {invoiceTitle,isDraftInvoice} from './invoice-units.js';
import PDFDocument from 'pdfkit';
import sharp from 'sharp';
import {normalizeIban,validIban} from './banking.js';
import {invoiceDisplayRows} from './tariff-types.js';
import {invoiceDocuments,invoiceNumbering,formatInvoiceNumber} from './db/billing.js';
import {protectedPdfOptions,upgradeToR6} from './crypto/pdf.js';
import QRCode from 'qrcode';
import {epcPayload,paymentReference} from './payment-qr.js';

const settingsKey='invoice-presentation';
const formatDate=date=>date?.split('-').reverse().join('.')||'';
const money=cents=>new Intl.NumberFormat('de-AT',{style:'currency',currency:'EUR'}).format(cents/100);
const defaults=account=>({name:account.user,practiceName:account.name,greeting:'Mit freundlichen Grüßen',paymentDueDays:14,iban:'',accountHolder:'',therapistAddress:'',practiceAddress:'',email:''});

export function invoicePresentation(db,account,setting){
  return {...defaults(account),...JSON.parse(setting(db,settingsKey)||'{}')};
}

export function registerInvoicePdf(app,{get,setting,set}){
  const read=req=>invoicePresentation(req.db,req.account,setting);
  const summary=({signature,logo,...details})=>({...details,hasSignature:!!signature,hasLogo:!!logo});
  app.get('/api/invoice-settings',(req,res)=>res.json(summary(read(req))));
  app.post('/api/invoice-settings',async(req,res)=>{
    const previous=read(req);
    const {name,greeting,iban,signature,logo}=req.body||{};
    const practiceName=req.body?.practiceName??previous.practiceName;
    const therapistAddress=req.body?.therapistAddress??previous.therapistAddress;
    const practiceAddress=req.body?.practiceAddress??previous.practiceAddress;
    const email=cleanEmail(req.body?.email??previous.email);
    const accountHolder=req.body?.accountHolder??previous.accountHolder??'';
    const bank=normalizeIban(iban);
    const paymentDueDays=req.body?.paymentDueDays??previous.paymentDueDays;
    if(!Number.isInteger(paymentDueDays)||paymentDueDays<0||paymentDueDays>365){
      return res.status(400).json({error:'Bitte ein Zahlungsziel zwischen 0 und 365 Tagen eingeben.'});
    }
    if(typeof name!=='string'||!name.trim()||name.trim().length>150||/[\r\n]/.test(name)||
      typeof practiceName!=='string'||!practiceName.trim()||practiceName.trim().length>150||/[\r\n]/.test(practiceName)||
      typeof greeting!=='string'||greeting.trim().length>500||(bank&&!validIban(bank))||
      [therapistAddress,practiceAddress].some(address=>typeof address!=='string'||address.trim().length>350||address.trim().split(/\n/).length>5)||
      (email&&!validEmail(email))||typeof accountHolder!=='string'||accountHolder.trim().length>70||/[\r\n]/.test(accountHolder)){
      return res.status(400).json({error:'Bitte prüfe Praxisname, Name, Anschriften, E-Mail-Adresse, Grußformel, Kontoinhaber und IBAN.'});
    }
    let images;
    try{
      images=await Promise.all([
        prepareSettingsImage(signature,'Unterschrift',4,800,320),
        prepareSettingsImage(logo,'Praxislogo',1,720,360)
      ]);
    }catch(error){return res.status(400).json({error:error.message});}
    const current=read(req);
    const updated={name:name.trim(),practiceName:practiceName.trim(),greeting:greeting.trim(),paymentDueDays,iban:bank,accountHolder:accountHolder.trim(),email,therapistAddress:therapistAddress.trim(),
      practiceAddress:practiceAddress.trim(),signature:images[0]===undefined?current.signature:images[0],logo:images[1]===undefined?current.logo:images[1]};
    set(req.db,settingsKey,JSON.stringify(updated));
    res.json(summary(updated));
  });
  // Nächste Rechnungsnummer im laufenden Jahr, z. B. beim Umstieg aus einem
  // anderen Programm. Kleiner als eine schon vergebene Nummer geht nicht.
  const numberingView=(db,year,adjusted=false)=>{
    const next=invoiceNumbering.next(db,year);
    const used=invoiceNumbering.used(db,year);
    return {year,next,nextNumber:formatInvoiceNumber(year,next),lastIssued:used?formatInvoiceNumber(year,used):null,adjusted};
  };
  const currentYear=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin'}).format(new Date()).slice(0,4);
  app.get('/api/invoice-numbering',(req,res)=>res.json(numberingView(req.db,currentYear())));
  app.put('/api/invoice-numbering',(req,res)=>{
    const next=Number(req.body?.next);
    if(!Number.isSafeInteger(next)||next<1||next>999999)return res.status(400).json({error:'Bitte eine ganze Zahl zwischen 1 und 999999 eingeben.'});
    const year=currentYear();
    req.db.exec('BEGIN IMMEDIATE');
    let effective;
    try{effective=invoiceNumbering.setNext(req.db,year,next);req.db.exec('COMMIT');}
    catch(error){req.db.exec('ROLLBACK');throw error;}
    res.json(numberingView(req.db,year,effective!==next));
  });
  app.get('/api/invoice-settings/:asset',(req,res,next)=>{
    const {asset}=req.params;
    if(!['signature','logo'].includes(asset))return next();
    const image=read(req)[asset];
    if(!image)return res.sendStatus(404);
    res.type('png').send(Buffer.from(image,'base64'));
  });
  app.get('/api/invoices/:id/pdf',async(req,res)=>{
    const invoice=get(req.db,'invoices',req.params.id);
    if(!invoice)return res.sendStatus(404);
    const pdf=await createInvoicePdf(req.db,invoice,req.account,{get,setting});
    if(!pdf)return res.sendStatus(404);
    sendInlinePdf(res,pdf.filename,pdf.bytes);
  });
}

async function prepareSettingsImage(value,label,maxMb,width,height){
  if(value===undefined||value===null)return value;
  const encoded=typeof value==='string'&&value.match(/^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/);
  if(!encoded)throw Error(label+' muss als PNG, JPEG oder WebP vorliegen.');
  const bytes=Buffer.from(encoded[1],'base64');
  if(bytes.length>maxMb*1024*1024)throw Error(label+' darf höchstens '+maxMb+' MB groß sein.');
  try{
    return (await sharp(bytes,{limitInputPixels:20_000_000})
      .rotate().resize(width,height,{fit:'inside',withoutEnlargement:true}).png().toBuffer()).toString('base64');
  }catch{throw Error(label+' konnte nicht als Bild gelesen werden.');}
}

// Mit password entsteht ein mit AES-256 (Revision 6) geschütztes PDF.
export function createInvoicePdf(db,invoice,account,{get,setting},{password}={}){
  const presentation=invoiceDocuments.get(db,invoice.id)||{
    patient:get(db,'patients',invoice.patient),practice:account.name,settings:invoicePresentation(db,account,setting),
    prescriptions:isDraftInvoice(invoice)?prescriptionReferences(db,invoice):[]
  };
  if(!presentation.patient)return null;
  const prescriptions=presentation.prescriptions||(presentation.prescription?[presentation.prescription]:[]);
  const filename=(isDraftInvoice(invoice)?'Rechnungsentwurf':invoice.number).replace(/[^a-zA-Z0-9_-]/g,'-')+'.pdf';
  const payment=paymentDetails(invoice,presentation.patient,presentation.settings);
  const qr=payment?.payload?QRCode.toBuffer(payment.payload,{errorCorrectionLevel:'M',margin:4,scale:8}):Promise.resolve(null);
  return qr.then(png=>new Promise((resolve,reject)=>{
    const protection=password?protectedPdfOptions(password):{};
    const doc=new PDFDocument({size:'A4',margin:48,info:{Title:invoiceTitle(invoice)},...protection});
    if(password)upgradeToR6(doc,protection);
    const chunks=[];
    doc.on('data',chunk=>chunks.push(chunk));
    doc.once('error',reject);
    doc.once('end',()=>resolve({filename,bytes:Buffer.concat(chunks)}));
    renderInvoice(doc,invoice,presentation.patient,presentation.settings,presentation.settings.practiceName||presentation.practice,payment&&{...payment,png},prescriptions);
    doc.end();
  }));
}

// Überweisungsangaben für Entwürfe und Rechnungen mit IBAN der Praxis.
// Empfänger im QR-Code ist der Kontoinhaber, sonst der Name des Therapeuten.
export function paymentDetails(invoice,patient,settings){
  const iban=invoice.paymentIban||settings.iban;
  if(!iban||invoice.creditFor||invoice.status==='Storniert')return null;
  const reference=invoice.paymentReference||paymentReference(patient,isDraftInvoice(invoice)?null:invoice);
  const payload=epcPayload({name:settings.accountHolder||settings.name,iban,
    cents:Math.round(invoice.amount*100),reference});
  const due=new Date(invoice.date+'T00:00:00Z');
  const dueDate=Number.isInteger(settings.paymentDueDays)&&Number.isFinite(due.getTime())
    ?new Date(due.getTime()+settings.paymentDueDays*86400000).toISOString().slice(0,10)
    :null;
  return {iban,reference,payload,dueDate};
}

const referenceIntro='Zahlungsreferenz: ';
const spacedIban=iban=>iban.replace(/.{4}(?=.)/g,'$& ');

function transferSentence(payment){
  const iban=spacedIban(payment.iban);
  return payment.dueDate
    ?'Bitte um Überweisung auf Konto '+iban+' bis spätestens '+formatDate(payment.dueDate)
    :'Ich bitte um rasche Überweisung auf folgendes Konto: '+iban;
}

export function defaultPaymentText(invoice,patient,settings){
  const payment=paymentDetails(invoice,patient,settings);
  if(!payment)return '';
  return [transferSentence(payment),payment.reference&&referenceIntro+payment.reference].filter(Boolean).join('\n');
}

export function sendInlinePdf(res,filename,bytes){
  res.type('pdf').set('Content-Disposition','inline; filename="'+filename+'"').send(Buffer.from(bytes));
}

function renderInvoice(doc,invoice,patient,settings,practice,payment,prescriptions){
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
  const senderX=left+width*0.59;
  const senderWidth=width*0.41;
  const senderStyle={width:senderWidth,align:'right'};
  if(settings.logo)doc.image(Buffer.from(settings.logo,'base64'),senderX,52,{fit:[senderWidth,50],align:'right'});
  bold().fontSize(12).text(practice,senderX,settings.logo?109:52,senderStyle);
  normal();
  if(settings.practiceAddress)doc.text(settings.practiceAddress,senderX,doc.y+3,senderStyle);
  if(settings.name&&settings.name!==practice)doc.text(settings.name,senderX,doc.y+5,senderStyle);
  if(settings.therapistAddress&&settings.therapistAddress!==settings.practiceAddress)doc.text(settings.therapistAddress,senderX,doc.y,senderStyle);
  if(settings.email)doc.text(settings.email,senderX,doc.y+3,senderStyle);
  const top=Math.max(addressEnd,doc.y,94)+27;
  bold().fontSize(23).text(header,left,top,{width});
  normal().text('Rechnungsdatum  '+formatDate(invoice.date),left,doc.y+6,{width});
  if(invoice.referenceNumber)normal().text('Bezug: Rechnung '+invoice.referenceNumber,left,doc.y+4,{width});
  if(invoice.status==='Storniert')bold().fontSize(11).text('STORNIERT',left,doc.y+4,{width});
  bold().fontSize(13).text(invoice.title,left,doc.y+18,{width});
  let y=doc.y+18;
  const prescribed=invoice.positions?.some(unit=>unit.quantity);
  const columns=prescribed
    ?[['Verordnete Leistung',252],['Dauer',53],['Anz.',37],['Einzelpreis',76],['Betrag',width-418]]
    :[['Leistung',151],['Datum',101],['Dauer',53],['Anz.',37],['Einzelpreis',76],['Betrag',width-418]];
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
      doc.text(value,x+7,y+7,{width:cell-14,align:i>=columns.length-3?'right':'left'});
      x+=cell;
    });
    doc.moveTo(left,y+height).lineTo(left+width,y+height).lineWidth(0.5).stroke('#dedbea');
    y+=height;
  }
  tableRow(columns.map(([label])=>label),'header');
  const rows=invoice.positions?.length||invoice.editedRows?invoiceDisplayRows(invoice):[];
  if(!rows.length)tableRow([invoice.title,'','','','',money(Math.round(invoice.amount*100))]);
  rows.forEach((row,index)=>{
    const style=index%2?'stripe':'';
    if(prescribed){
      tableRow([row.label,row.duration?row.duration+' min':'–',String(row.quantity),money(row.priceCents),money(row.totalCents)],style);
      return;
    }
    for(let offset=0;offset<Math.max(1,row.dates.length);offset+=8){
      const dates=row.dates.slice(offset,offset+8).map(formatDate).join(', ');
      tableRow(offset?[row.label,dates,'','','','']:[row.label,dates,row.duration?row.duration+' min':'–',String(row.quantity),money(row.priceCents),money(row.totalCents)],style);
    }
  });
  const notes=[];
  if(prescribed){
    const dates=[...new Set(rows.flatMap(row=>row.dates).filter(Boolean))].sort().map(formatDate);
    if(dates.length)notes.push('Behandlungen am '+new Intl.ListFormat('de-AT').format(dates));
  }
  for(const {date,doctor} of prescriptions){
    if(date||doctor)notes.push('Überweisung'+(date?' vom '+formatDate(date):'')+(doctor?' · '+doctor:''));
  }
  if(invoice.footerText)notes.push(invoice.footerText);
  if(invoice.paymentTerms)notes.push('Zahlungsziel: '+invoice.paymentTerms);
  for(const text of notes){
    if(y+10+normal().heightOfString(text,{width})>bottom){doc.addPage();y=52;}
    normal().text(text,left,y+10,{width});
    y=doc.y;
  }
  normal();
  const greetingHeight=doc.heightOfString(settings.greeting,{width});
  // Mit Ruhezone (vier Module weißer Rand), wie der QR-Standard sie verlangt.
  const qrSize=104;
  const space=100+greetingHeight+(payment?(payment.png?qrSize+30:60):0)+(settings.signature?66:0);
  if(y+space>bottom){doc.addPage();y=52;}
  bold().fontSize(14).text('Rechnungsbetrag  '+money(Math.round(invoice.amount*100)),left,y+16,{width,align:'right'});
  normal();
  if(payment){
    const top=doc.y+24;
    const textWidth=payment.png?width-qrSize-24:width;
    if(!invoice.customPaymentText)doc.text(transferSentence(payment),left,top,{width:textWidth});
    if(settings.accountHolder)doc.text('Kontoinhaber: '+settings.accountHolder,left,invoice.customPaymentText?top:doc.y+3,{width:textWidth});
    if(!invoice.customPaymentText&&payment.reference){
      doc.text(referenceIntro,left,doc.y+3,{width:textWidth,continued:true});
      bold().text(payment.reference);
      normal();
    }
    if(payment.png){
      const x=left+width-qrSize+8;
      doc.image(payment.png,x,top-8,{width:qrSize,height:qrSize});
      doc.fontSize(8).fillColor('#65647a').text('Mit der Banking-App scannen',x-30,top+qrSize-2,{width:qrSize+30-8,align:'right'});
      normal();
      doc.y=Math.max(doc.y,top+qrSize+14);
    }
  }
  normal();
  if(settings.greeting)doc.text(settings.greeting,left,doc.y+24,{width});
  bold().fontSize(11).text(settings.name,left,doc.y+(settings.greeting?5:24),{width});
  if(settings.signature)doc.image(Buffer.from(settings.signature,'base64'),left,doc.y+8,{fit:[145,54]});
}
