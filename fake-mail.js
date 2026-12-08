import {createInvoicePdf,sendInlinePdf} from './invoice-pdf.js';
import {isDraftInvoice} from './invoice-units.js';

export const fakeMailSchema=`
  CREATE TABLE IF NOT EXISTS sent_mail (
    id TEXT PRIMARY KEY, invoice TEXT NOT NULL, number TEXT NOT NULL,
    recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
    sentAt TEXT NOT NULL, filename TEXT NOT NULL, pdf BLOB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sent_mail_order ON sent_mail(sentAt DESC);
`;

const metadata='id,invoice,number,recipient,subject,sentAt,filename';
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function registerFakeMail(app,{get,setting}){
  app.post('/api/invoices/:id/email',async(req,res)=>{
    const {id,recipient,subject,body}=req.body||{};
    const to=typeof recipient==='string'&&recipient.trim();
    const title=typeof subject==='string'&&subject.trim();
    const text=typeof body==='string'&&body.trim();
    if(typeof id!=='string'||!uuid.test(id)||!to||to.length>254||!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(to)||
      !title||title.length>200||/[\r\n]/.test(title)||!text||text.length>20000){
      return res.status(400).json({error:'Bitte eine gültige Empfängeradresse, einen Betreff und einen Nachrichtentext angeben.'});
    }
    const invoice=get(req.db,'invoices',req.params.id);
    if(!invoice)return res.sendStatus(404);
    if(isDraftInvoice(invoice))return res.status(409).json({error:'Bitte die Rechnung zuerst ausstellen.'});

    const find=req.db.prepare('SELECT '+metadata+',body FROM sent_mail WHERE id=?');
    if(!find.get(id)){
      const pdf=await createInvoicePdf(req.db,invoice,req.account,{get,setting});
      if(!pdf)return res.sendStatus(404);
      req.db.prepare(`INSERT INTO sent_mail (id,invoice,number,recipient,subject,body,sentAt,filename,pdf)
        VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
        .run(id,invoice.id,invoice.number,to,title,text,new Date().toISOString(),pdf.filename,pdf.bytes);
    }
    const message=find.get(id);
    if(message.invoice!==invoice.id||message.recipient!==to||message.subject!==title||message.body!==text){
      return res.status(409).json({error:'Diese Nachricht wurde bereits gespeichert. Öffne den Versanddialog erneut, um eine neue Nachricht zu erstellen.'});
    }
    res.json(message);
  });
  app.get('/api/mail/sent',(req,res)=>{
    res.json(req.db.prepare('SELECT '+metadata+' FROM sent_mail ORDER BY sentAt DESC,rowid DESC').all());
  });
  app.get('/api/mail/sent/:id',(req,res)=>{
    const message=req.db.prepare('SELECT '+metadata+',body FROM sent_mail WHERE id=?').get(req.params.id);
    return message?res.json(message):res.sendStatus(404);
  });
  app.get('/api/mail/sent/:id/pdf',(req,res)=>{
    const file=req.db.prepare('SELECT filename,pdf FROM sent_mail WHERE id=?').get(req.params.id);
    if(!file)return res.sendStatus(404);
    sendInlinePdf(res,file.filename,file.pdf);
  });
}
