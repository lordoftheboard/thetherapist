import nodemailer from 'nodemailer';
import {createInvoicePdf,invoicePresentation,sendInlinePdf} from './invoice-pdf.js';
import {isDraftInvoice} from './invoice-units.js';
import {allowedRecipients,cleanEmail,sameEmail,validEmail} from './mail-policy.js';
import {mail} from './db/mail.js';
import {randomBytes,createHash} from 'node:crypto';
import {patientSecrets,downloads} from './db/delivery.js';
import {newPdfPassword} from './crypto/pdf.js';

// Download-Links gelten 24 Stunden und für höchstens fünf Abrufe.
export const downloadLifetime=24*60*60*1000;
export const maxDownloads=5;
const hash=value=>createHash('sha256').update(value).digest('hex');
const expiryFormat=new Intl.DateTimeFormat('de-AT',{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/Vienna'});

// Kennwort des Patienten für Rechnungs-PDFs; wird beim ersten Bedarf erzeugt.
export function pdfPasswordFor(db,patient){
  const existing=patientSecrets.pdfPassword(db,patient);
  if(existing)return {password:existing,created:false};
  const password=newPdfPassword();
  patientSecrets.setPdfPassword(db,patient,password);
  return {password,created:true};
}

const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function smtpAccounts(raw){
  const accounts=new Map();
  if(!raw)return accounts;
  let configs;
  try{configs=JSON.parse(raw);}catch{throw Error('SMTP_ACCOUNTS muss ein JSON-Objekt sein.');}
  if(!configs||typeof configs!=='object'||Array.isArray(configs))throw Error('SMTP_ACCOUNTS muss ein JSON-Objekt sein.');
  for(const [slug,config] of Object.entries(configs)){
    const sender=cleanEmail(config?.from);
    const port=Number(config?.port||587);
    if(!config?.host||typeof config.host!=='string'||!config.user||typeof config.user!=='string'||!config.password||typeof config.password!=='string'||
      !Number.isInteger(port)||port<1||port>65535||!validEmail(sender)){
      throw Error('Ein SMTP-Zugang ist unvollständig oder ungültig.');
    }
    const transport=nodemailer.createTransport({host:config.host,port,secure:port===465,requireTLS:port!==465,
      auth:{user:config.user,pass:config.password},connectionTimeout:15000,greetingTimeout:15000,socketTimeout:30000,
      disableFileAccess:true,disableUrlAccess:true});
    accounts.set(slug,{sender,transport});
  }
  return accounts;
}

// linksAllowed: Download-Links erlaubt (nur Profil saas). Ein Anhang ist in
// jedem Profil kennwortgeschützt; wählbar ist der Schutz nur beim Link.
export function registerFakeMail(app,{get,setting,registry,publicUrl,linksAllowed=false}){
  const accounts=smtpAccounts(process.env.SMTP_ACCOUNTS);
  function context(req,invoice){
    const settings=invoicePresentation(req.db,req.account,setting);
    const smtp=req.account.demo?undefined:accounts.get(req.account.slug);
    const patient=get(req.db,'patients',invoice.patient);
    const recipients=allowedRecipients(patient);
    const sender=cleanEmail(settings.email);
    const mode=smtp?'smtp':'test';
    const reason=!recipients.length?'Für diesen Patienten fehlt eine dokumentierte E-Mail-Einwilligung.':
      !validEmail(sender)?'Bitte hinterlege zuerst die E-Mail-Adresse der Praxis in den Rechnungseinstellungen.':
      smtp&&!sameEmail(sender,smtp.sender)?'Die hinterlegte Praxisadresse stimmt nicht mit dem freigegebenen SMTP-Absender überein.':'';
    // Links brauchen eine öffentliche Adresse; im Testversand genügt die aktuelle.
    const linkBase=linksAllowed?publicUrl||(mode==='test'?req.protocol+'://'+req.get('host'):null):null;
    return {sender,name:settings.name,mode,reason,recipients,recipient:patient?.email||'',transport:smtp?.transport,linkBase,
      linksAllowed,linkAvailable:Boolean(linkBase),hasPassword:Boolean(patient&&patientSecrets.pdfPassword(req.db,patient.id)),
      downloadHours:downloadLifetime/3600000,maxDownloads};
  }
  app.get('/api/invoices/:id/email',(req,res)=>{
    const invoice=get(req.db,'invoices',req.params.id);
    if(!invoice||isDraftInvoice(invoice))return res.sendStatus(404);
    const {transport,linkBase,...info}=context(req,invoice);
    res.json(info);
  });
  app.post('/api/invoices/:id/email',async(req,res)=>{
    const {id,recipient,subject,body,mode}=req.body||{};
    const delivery=req.body?.delivery??'attachment', protect=req.body?.protect===true||delivery==='attachment';
    if(!['attachment','link'].includes(delivery))return res.status(400).json({error:'Unbekannte Versandart.'});
    const to=cleanEmail(recipient);
    const title=typeof subject==='string'&&subject.trim();
    const text=typeof body==='string'&&body.trim();
    if(typeof id!=='string'||!uuid.test(id)||!validEmail(to)||!title||title.length>200||/[\r\n]/.test(title)||!text||text.length>20000){
      return res.status(400).json({error:'Bitte eine gültige Empfängeradresse, einen Betreff und einen Nachrichtentext angeben.'});
    }
    const invoice=get(req.db,'invoices',req.params.id);
    if(!invoice)return res.sendStatus(404);
    if(isDraftInvoice(invoice))return res.status(409).json({error:'Bitte die Rechnung zuerst ausstellen.'});

    const find=id=>mail.find(req.db,id);
    const previous=find(id);
    const reply=message=>{
      if(message.invoice!==invoice.id||!sameEmail(message.recipient,to)||message.subject!==title||message.body!==text){
        return res.status(409).json({error:'Diese Nachricht wurde bereits erfasst. Öffne den Versanddialog für eine neue Nachricht erneut.'});
      }
      if(message.state==='sending')return res.status(409).json({error:'Die Übergabe läuft oder ihr Status ist unklar. Prüfe den Mail-Ausgang, bevor du erneut sendest.'});
      if(message.state==='failed')return res.status(502).json({error:'Der SMTP-Server hat die Nachricht nicht bestätigt.'});
      const {state,...details}=message;
      return res.json(details);
    };
    if(previous)return reply(previous);
    let sending=context(req,invoice);
    const authorized=()=>{
      if(sending.reason){res.status(403).json({error:sending.reason});return false;}
      if(!sending.recipients.some(address=>sameEmail(address,to))){
        res.status(403).json({error:'Für diese Empfängeradresse liegt keine dokumentierte Einwilligung vor.'});return false;
      }
      if(mode!==sending.mode){
        res.status(409).json({error:'Der Versandmodus hat sich geändert. Öffne den Versanddialog erneut.'});return false;
      }
      if(delivery==='link'&&!linksAllowed){
        res.status(409).json({error:'Download-Links gibt es nur im SaaS-Betrieb. Die Rechnung wird als geschütztes PDF angehängt.'});return false;
      }
      if(delivery==='link'&&!sending.linkBase){
        res.status(409).json({error:'Für Download-Links muss die öffentliche Adresse (PUBLIC_URL) eingerichtet sein.'});return false;
      }
      return true;
    };
    if(!authorized())return;
    const db=req.db;
    // Das Archiv erhält das ungeschützte PDF; es liegt ohnehin in der Praxisdatenbank.
    const pdf=await createInvoicePdf(db,invoice,req.account,{get,setting});
    if(!pdf)return res.sendStatus(404);
    const secret=protect?pdfPasswordFor(db,invoice.patient):null;
    const sent=protect?await createInvoicePdf(db,invoice,req.account,{get,setting},{password:secret.password}):pdf;
    sending=context(req,invoice);
    if(!authorized())return;
    let message=text, downloadUrl=null;
    db.exec('BEGIN IMMEDIATE');
    try{
      const inserted=mail.record(db,{id,invoice:invoice.id,number:invoice.number,recipient:to,subject:title,body:text,
        sentAt:new Date().toISOString(),filename:pdf.filename,pdf:pdf.bytes,sentPdf:protect?sent.bytes:null,delivery,protected:protect},{sender:sending.sender,mode:sending.mode,state:sending.transport?'sending':'sent'});
      if(!inserted){db.exec('ROLLBACK');return reply(find(id));}
      if(delivery==='link'){
        // Der Token steht nur in der Mail. Gespeichert werden sein Hash und
        // die mit einem daraus abgeleiteten Schlüssel verschlüsselte Datei.
        const token=randomBytes(32).toString('base64url'), tokenId=hash(token), expires=Date.now()+downloadLifetime;
        downloads.add(db,{id:tokenId,token,invoice:invoice.id,mail:id,filename:sent.filename,pdf:sent.bytes,protected:protect,expires,maxDownloads});
        registry.downloadTokens.create(tokenId,req.account.id,expires);
        downloadUrl=new URL('/rechnung#'+token,sending.linkBase).href;
        message=text+'\n\nIhre Rechnung können Sie bis '+expiryFormat.format(expires)+' Uhr hier herunterladen:\n'+downloadUrl;
      }
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
    const extras={...(secret?{password:secret.password,passwordCreated:secret.created}:{}),...(downloadUrl&&!sending.transport?{downloadUrl}:{})};
    if(sending.transport){
      try{
        const result=await sending.transport.sendMail({
          from:{name:sending.name,address:sending.sender},to:{address:to},subject:title,text:message,
          attachments:delivery==='attachment'?[{filename:sent.filename,content:sent.bytes,contentType:'application/pdf'}]:[]
        });
        if(!result.accepted?.length)throw Error('SMTP-Empfänger abgelehnt');
      }catch{
        mail.setState(db,id,'failed');
        downloads.removeForMail(db,id);
        return reply(find(id));
      }
      mail.setState(db,id,'sent');
    }
    const {state,...details}=find(id);
    res.json({...details,...extras});
  });
  app.get('/api/mail/sent',(req,res)=>{
    res.json(mail.delivered(req.db));
  });
  app.get('/api/mail/sent/:id',(req,res)=>{
    const message=mail.deliveredMessage(req.db,req.params.id);
    return message?res.json(message):res.sendStatus(404);
  });
  app.get('/api/mail/sent/:id/pdf',(req,res)=>{
    const file=mail.deliveredPdf(req.db,req.params.id);
    if(!file)return res.sendStatus(404);
    if(req.query.download==='1'){
      const bytes=file.sent_pdf||(file.protected?null:file.pdf);
      if(!bytes)return res.status(404).json({error:'Die geschützte Versanddatei wurde für diese Nachricht noch nicht archiviert.'});
      return res.attachment(file.filename).type('pdf').send(Buffer.from(bytes));
    }
    sendInlinePdf(res,file.filename,file.pdf);
  });
}
