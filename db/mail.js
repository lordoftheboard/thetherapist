// Mail-Ausgang für Rechnungen: Archiv (sent_mail) und Zustellstatus (mail_delivery).
import {openRow,sealValue} from './fields.js';

const opened=db=>row=>openRow(db,'sent_mail',row);

const metadata='m.id,m.invoice,m.number,m.recipient,m.subject,m.sentAt,m.filename,COALESCE(m.delivery,\'attachment\') AS delivery,COALESCE(m.protected,0) AS protected,d.sender,COALESCE(d.mode,\'test\') AS mode,(m.sent_pdf IS NOT NULL OR COALESCE(m.protected,0)=0) AS downloadAvailable';
const outbox='FROM sent_mail m LEFT JOIN mail_delivery d ON d.id=m.id';
const delivered="(d.state IS NULL OR d.state='sent')";

export const mail={
  // Nachricht mit Text und Zustellstatus, unabhängig vom Status.
  find:(db,id)=>opened(db)(db.prepare('SELECT '+metadata+',m.body,d.state '+outbox+' WHERE m.id=?').get(id)),
  // Legt Nachricht und Zustellstatus an; false, wenn die ID schon vergeben ist.
  record(db,{id,invoice,number,recipient,subject,body,sentAt,filename,pdf,sentPdf=null,delivery='attachment',protected:isProtected=false},{sender,mode,state}){
    const inserted=db.prepare(`INSERT INTO sent_mail (id,invoice,number,recipient,subject,body,sentAt,filename,pdf,sent_pdf,delivery,protected)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
      .run(id,invoice,number,...['recipient','subject','body'].map((column,index)=>sealValue(db,'sent_mail',column,[id],[recipient,subject,body][index])),
        sentAt,sealValue(db,'sent_mail','filename',[id],filename),sealValue(db,'sent_mail','pdf',[id],pdf),sealValue(db,'sent_mail','sent_pdf',[id],sentPdf),delivery,isProtected?1:0).changes>0;
    if(inserted)db.prepare('INSERT INTO mail_delivery VALUES (?,?,?,?)').run(id,sender,mode,state);
    return inserted;
  },
  setDownloadUrl:(db,id,url)=>db.prepare('UPDATE sent_mail SET download_url=? WHERE id=?')
    .run(sealValue(db,'sent_mail','download_url',[id],url),id),
  setState:(db,id,state)=>db.prepare('UPDATE mail_delivery SET state=? WHERE id=?').run(state,id),
  delivered:db=>db.prepare('SELECT '+metadata+' '+outbox+' WHERE '+delivered+' ORDER BY m.sentAt DESC,m.rowid DESC').all().map(opened(db)),
  deliveredMessage:(db,id)=>opened(db)(db.prepare('SELECT '+metadata+',m.body,m.download_url AS download_url '+outbox+' WHERE m.id=? AND '+delivered).get(id)),
  deliveredPdf:(db,id)=>openRow(db,'sent_mail',db.prepare('SELECT m.filename,m.pdf,m.sent_pdf,m.protected '+outbox+' WHERE m.id=? AND '+delivered).get(id),[id])
};
