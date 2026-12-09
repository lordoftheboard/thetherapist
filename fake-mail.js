import nodemailer from 'nodemailer';
import {createInvoicePdf,invoicePresentation,sendInlinePdf} from './invoice-pdf.js';
import {isDraftInvoice} from './invoice-units.js';
import {allowedRecipients,cleanEmail,sameEmail,validEmail} from './mail-policy.js';

export const fakeMailSchema=`
  CREATE TABLE IF NOT EXISTS sent_mail (
    id TEXT PRIMARY KEY, invoice TEXT NOT NULL, number TEXT NOT NULL,
    recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
    sentAt TEXT NOT NULL, filename TEXT NOT NULL, pdf BLOB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sent_mail_order ON sent_mail(sentAt DESC);
  CREATE TABLE IF NOT EXISTS mail_delivery (
    id TEXT PRIMARY KEY REFERENCES sent_mail(id) ON DELETE CASCADE,
    sender TEXT NOT NULL, mode TEXT NOT NULL, state TEXT NOT NULL
  );
`;

const metadata='m.id,m.invoice,m.number,m.recipient,m.subject,m.sentAt,m.filename,d.sender,COALESCE(d.mode,\'test\') AS mode';
const outbox='FROM sent_mail m LEFT JOIN mail_delivery d ON d.id=m.id';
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

    const find=req.db.prepare('SELECT '+metadata+',m.body,d.state '+outbox+' WHERE m.id=?');
    const previous=find.get(id);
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
      const inserted=db.prepare(`INSERT INTO sent_mail (id,invoice,number,recipient,subject,body,sentAt,filename,pdf)
        VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
        .run(id,invoice.id,invoice.number,to,title,text,new Date().toISOString(),pdf.filename,pdf.bytes).changes;
      if(!inserted){db.exec('ROLLBACK');return reply(find.get(id));}
      db.prepare('INSERT INTO mail_delivery VALUES (?,?,?,?)').run(id,sending.sender,sending.mode,sending.transport?'sending':'sent');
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
        db.prepare("UPDATE mail_delivery SET state='failed' WHERE id=?").run(id);
        return reply(find.get(id));
      }
      db.prepare("UPDATE mail_delivery SET state='sent' WHERE id=?").run(id);
    }
    reply(find.get(id));
  });
  app.get('/api/mail/sent',(req,res)=>{
    res.json(req.db.prepare('SELECT '+metadata+' '+outbox+" WHERE d.state IS NULL OR d.state='sent' ORDER BY m.sentAt DESC,m.rowid DESC").all());
  });
  app.get('/api/mail/sent/:id',(req,res)=>{
    const message=req.db.prepare('SELECT '+metadata+',m.body '+outbox+" WHERE m.id=? AND (d.state IS NULL OR d.state='sent')").get(req.params.id);
    return message?res.json(message):res.sendStatus(404);
  });
  app.get('/api/mail/sent/:id/pdf',(req,res)=>{
    const file=req.db.prepare("SELECT m.filename,m.pdf "+outbox+" WHERE m.id=? AND (d.state IS NULL OR d.state='sent')").get(req.params.id);
    if(!file)return res.sendStatus(404);
    sendInlinePdf(res,file.filename,file.pdf);
  });
}
