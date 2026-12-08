import {randomUUID} from 'node:crypto';
import {isDraftInvoice,isIssuedInvoice,invoicedSessionIds,isDocumentedSession} from './invoice-units.js';
import {priceSessions,TariffError} from './tariffs.js';
import {invoicePresentation} from './invoice-pdf.js';

export const invoiceLifecycleSchema=`
  CREATE TABLE IF NOT EXISTS invoice_sequences (year TEXT PRIMARY KEY, last INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS invoice_documents (id TEXT PRIMARY KEY, presentation TEXT NOT NULL);
`;

function nextNumber(db,date){
  const year=date.slice(0,4);
  const {last}=db.prepare(`INSERT INTO invoice_sequences (year,last)
    SELECT ?,COALESCE(MAX(CAST(substr(json_extract(body,'$.number'),9) AS INTEGER)),0)+1
    FROM records WHERE type='invoices' AND json_extract(body,'$.number') GLOB ?
    ON CONFLICT(year) DO UPDATE SET last=invoice_sequences.last+1 RETURNING last`).get(year,'RE-'+year+'-[0-9]*');
  return 'RE-'+year+'-'+String(last).padStart(4,'0');
}

function snapshot(db,invoice,patient,account,setting){
  const {name,street,postcode,city,country}=patient;
  const presentation={patient:{name,street,postcode,city,country},practice:account.name,settings:invoicePresentation(db,account,setting)};
  db.prepare('INSERT OR IGNORE INTO invoice_documents VALUES (?,?)').run(invoice.id,JSON.stringify(presentation));
}

export function snapshotLegacyInvoices(req,{get,records,setting,set}){
  if(setting(req.db,'invoice-documents-v1'))return;
  req.db.exec('BEGIN IMMEDIATE');
  try{
    for(const invoice of records(req.db,'invoices').filter(item=>!isDraftInvoice(item))){
      const patient=get(req.db,'patients',invoice.patient);
      if(patient)snapshot(req.db,invoice,patient,req.account,setting);
    }
    set(req.db,'invoice-documents-v1','1');
    req.db.exec('COMMIT');
  }catch(error){req.db.exec('ROLLBACK');throw error;}
}

class InvoiceActionError extends Error{
  constructor(message,status=409){super(message);this.status=status;}
}

export function registerInvoiceLifecycle(app,{get,save,records,setting,today}){
  app.post('/api/invoices/:id/:action',(req,res,next)=>{
    const {action,id}=req.params;
    if(!['issue','cancel','credit'].includes(action))return next();
    const db=req.db;
    db.exec('BEGIN IMMEDIATE');
    try{
      const current=get(db,'invoices',id);
      if(!current)throw new InvoiceActionError('Rechnung nicht gefunden.',404);
      const invoices=records(db,'invoices');
      const date=today();
      const patient=get(db,'patients',current.patient);
      let result;
      if(action==='issue'){
        if(!isDraftInvoice(current))throw new InvoiceActionError('Diese Rechnung wurde bereits ausgestellt.');
        const ids=current.sessionIds||[];
        const assigned=invoicedSessionIds(invoices,current.patient,current.id);
        const sessions=ids.map(session=>get(db,'findings',session));
        if(sessions.some(session=>!isDocumentedSession(session,current.patient,date)))throw new InvoiceActionError('Mindestens eine ausgewählte Sitzung ist nicht mehr verfügbar.');
        if(ids.some(session=>assigned.has(session)))throw new InvoiceActionError('Mindestens eine Sitzung wurde bereits verrechnet.');
        const priced=ids.length?priceSessions(db,sessions):null;
        const amount=priced?priced.totalCents/100:current.amount;
        if(!Number.isFinite(amount)||amount<=0||amount>1000000)throw new InvoiceActionError('Der Rechnungsbetrag ist ungültig.',422);
        if(!patient)throw new InvoiceActionError('Die Patientenakte ist nicht mehr verfügbar.');
        result={...current,date,amount,status:'Offen',number:nextNumber(db,date)};
        if(priced)result.positions=priced.positions;
        snapshot(db,result,patient,req.account,setting);
      }else{
        if(!isIssuedInvoice(current))throw new InvoiceActionError('Diese Aktion ist nur für ausgestellte, aktive Belege verfügbar.');
        const activeCredit=invoices.some(item=>item.creditFor===id&&isIssuedInvoice(item));
        if(activeCredit)throw new InvoiceActionError('Für diese Rechnung gibt es bereits eine aktive Gutschrift.');
        if(action==='cancel'){
          if(current.creditFor){
            const original=get(db,'invoices',current.creditFor);
            const billed=invoicedSessionIds(invoices,current.patient);
            if(original?.sessionIds?.some(session=>billed.has(session))){
              throw new InvoiceActionError('Die Gutschrift kann erst storniert werden, wenn die erneute Verrechnung dieser Sitzungen aufgehoben wurde.');
            }
          }
          result={...current,status:'Storniert',cancelledOn:date};
        }else{
          if(current.creditFor)throw new InvoiceActionError('Eine Gutschrift kann nur storniert werden.');
          if(!patient)throw new InvoiceActionError('Die Patientenakte ist nicht mehr verfügbar.');
          const positions=current.positions?.map(unit=>({...unit,priceCents:-unit.priceCents,houseCents:-unit.houseCents}));
          result={id:randomUUID(),patient:current.patient,date,title:current.title,amount:-current.amount,
            status:'Offen',sessionIds:[],positionMode:current.positionMode,positions,number:nextNumber(db,date),creditFor:id,referenceNumber:current.number};
          snapshot(db,result,patient,req.account,setting);
        }
      }
      save(db,'invoices',result);
      db.exec('COMMIT');
      return res.json(result);
    }catch(error){
      db.exec('ROLLBACK');
      if(error instanceof InvoiceActionError||error instanceof TariffError)return res.status(error.status||422).json({error:error.message});
      throw error;
    }
  });
}
