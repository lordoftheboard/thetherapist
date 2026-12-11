// Geschützter Rechnungsversand: Kennwörter je Patient und Download-Links.
import {openRow,sealValue} from './fields.js';
import {seal,open,context} from '../crypto/envelope.js';
import {downloadKey} from '../crypto/keys.js';

export const patientSecrets={
  pdfPassword:(db,patient)=>openRow(db,'patient_secrets',db.prepare('SELECT patient,pdf_password FROM patient_secrets WHERE patient=?').get(patient))?.pdf_password??null,
  setPdfPassword:(db,patient,password)=>db.prepare(`INSERT INTO patient_secrets (patient,pdf_password) VALUES (?,?)
    ON CONFLICT(patient) DO UPDATE SET pdf_password=excluded.pdf_password`).run(patient,sealValue(db,'patient_secrets','pdf_password',[patient],password))
};

// Schlüssel-ID 0 im Kopf kennzeichnet den Schlüssel aus dem Token.
const tokenKeyId=0;

export const downloads={
  add(db,{id,token,invoice,mail=null,filename,pdf,protected:isProtected,expires,maxDownloads}){
    const sealed=seal(downloadKey(token,db.tenant,id),tokenKeyId,pdf,context(db.tenant,'downloads','pdf',[id]));
    db.prepare(`INSERT INTO downloads (id,invoice,mail,filename,pdf,protected,created,expires,max_downloads)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(id,invoice,mail,filename,sealed,isProtected?1:0,Date.now(),expires,maxDownloads);
  },
  // Angaben ohne Datei, für die Seite vor dem Herunterladen.
  info(db,id,now=Date.now()){
    const row=db.prepare(`SELECT invoice,filename,protected,expires,max_downloads-downloads AS remaining FROM downloads
      WHERE id=? AND expires>? AND downloads<max_downloads`).get(id,now);
    return row?{...row,protected:row.protected===1}:null;
  },
  // Zählt einen Abruf und liefert die entschlüsselte Datei; null, wenn
  // abgelaufen, aufgebraucht oder der Token nicht passt.
  take(db,id,token,now=Date.now()){
    const row=db.prepare(`UPDATE downloads SET downloads=downloads+1 WHERE id=? AND expires>? AND downloads<max_downloads
      RETURNING invoice,filename,pdf`).get(id,now);
    if(!row)return null;
    const bytes=open(row.pdf,context(db.tenant,'downloads','pdf',[id]),keyId=>{
      if(keyId!==tokenKeyId)throw Error('Unerwarteter Schlüssel.');
      return downloadKey(token,db.tenant,id);
    });
    return {invoice:row.invoice,filename:row.filename,bytes};
  },
  forInvoice:(db,invoice)=>db.prepare('SELECT created,expires,max_downloads AS maxDownloads,downloads,protected FROM downloads WHERE invoice=? ORDER BY created DESC').all(invoice).map(row=>({...row,protected:row.protected===1})),
  // Link einer nicht zugestellten Nachricht ungültig machen.
  removeForMail:(db,mail)=>db.prepare('DELETE FROM downloads WHERE mail=?').run(mail).changes,
  prune:(db,now=Date.now())=>db.prepare('DELETE FROM downloads WHERE expires<=?').run(now).changes
};
