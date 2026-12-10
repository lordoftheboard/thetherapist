import nodemailer from 'nodemailer';
import {createInvoicePdf,invoicePresentation,sendInlinePdf} from './invoice-pdf.js';
import {isDraftInvoice} from './invoice-units.js';
import {allowedRecipients,cleanEmail,sameEmail,validEmail} from './mail-policy.js';
import {mail} from './db/mail.js';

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

export function registerFakeMail(app,{get,setting}){
  const accounts=smtpAccounts(process.env.SMTP_ACCOUNTS);
  function context(req,invoice){
    const settings=invoicePresentation(req.db,req.account,setting);
    const smtp=req.account.hash?accounts.get(req.account.slug):undefined;
    const patient=get(req.db,'patients',invoice.patient);
    const recipients=allowedRecipients(patient);
    const sender=cleanEmail(settings.email);
    const mode=smtp?'smtp':'test';
    const reason=!recipients.length?'Für diesen Patienten fehlt eine dokumentierte E-Mail-Einwilligung.':
      !validEmail(sender)?'Bitte hinterlege zuerst die E-Mail-Adresse der Praxis in den Rechnungseinstellungen.':
      smtp&&!sameEmail(sender,smtp.sender)?'Die hinterlegte Praxisadresse stimmt nicht mit dem freigegebenen SMTP-Absender überein.':'';
    return {sender,name:settings.name,mode,reason,recipients,recipient:patient?.email||'',transport:smtp?.transport};
  }
  app.get('/api/invoices/:id/email',(req,res)=>{
    const invoice=get(req.db,'invoices',req.params.id);
    if(!invoice||isDraftInvoice(invoice))return res.sendStatus(404);
    const {transport,...info}=context(req,invoice);
    res.json(info);
  });
  app.post('/api/invoices/:id/email',async(req,res)=>{
    const {id,recipient,subject,body,mode}=req.body||{};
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
      return true;
    };
    if(!authorized())return;
    const pdf=await createInvoicePdf(req.db,invoice,req.account,{get,setting});
    if(!pdf)return res.sendStatus(404);
    sending=context(req,invoice);
    if(!authorized())return;
    const db=req.db;
    db.exec('BEGIN IMMEDIATE');
    try{
      const inserted=mail.record(db,{id,invoice:invoice.id,number:invoice.number,recipient:to,subject:title,body:text,
        sentAt:new Date().toISOString(),filename:pdf.filename,pdf:pdf.bytes},{sender:sending.sender,mode:sending.mode,state:sending.transport?'sending':'sent'});
      if(!inserted){db.exec('ROLLBACK');return reply(find(id));}
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
    if(sending.transport){
      try{
        const result=await sending.transport.sendMail({
          from:{name:sending.name,address:sending.sender},to:{address:to},subject:title,text,
          attachments:[{filename:pdf.filename,content:pdf.bytes,contentType:'application/pdf'}]
        });
        if(!result.accepted?.length)throw Error('SMTP-Empfänger abgelehnt');
      }catch{
        mail.setState(db,id,'failed');
        return reply(find(id));
      }
      mail.setState(db,id,'sent');
    }
    reply(find(id));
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
    sendInlinePdf(res,file.filename,file.pdf);
  });
}
