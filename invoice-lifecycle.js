import {prepareInvoiceRows} from './tariff-types.js';
import {randomUUID} from 'node:crypto';
import {isDraftInvoice,isIssuedInvoice,invoicedSessionIds,isBillableSession} from './invoice-units.js';
import {prescriptionReferences} from './prescriptions.js';
import {pricePrescription,PrescriptionBillingError} from './prescription-billing.js';
import {priceSessions,TariffError} from './tariffs.js';
import {defaultPaymentText,invoicePresentation} from './invoice-pdf.js';
import {nextInvoiceNumber as nextNumber,invoiceDocuments} from './db/billing.js';

function snapshot(db,invoice,patient,account,setting){
  const {name,street,postcode,city,country,number}=patient;
  const presentation={patient:{name,street,postcode,city,country,number},practice:account.name,settings:invoicePresentation(db,account,setting)};
  if(invoice.creditFor){
    const original=invoiceDocuments.get(db,invoice.creditFor);
    presentation.prescriptions=original?.prescriptions||(original?.prescription?[original.prescription]:[]);
  }else{
    presentation.prescriptions=prescriptionReferences(db,invoice);
  }
  invoiceDocuments.add(db,invoice.id,presentation);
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
  app.get('/api/invoices/:id/draft-layout',(req,res)=>{
    const current=get(req.db,'invoices',req.params.id);
    if(!current||!isDraftInvoice(current))return res.sendStatus(404);
    const patient=get(req.db,'patients',current.patient);
    const paymentText=current.customPaymentText?'':defaultPaymentText(current,patient,invoicePresentation(req.db,req.account,setting));
    res.json({paymentText});
  });
  app.post('/api/invoices/:id/draft-layout',(req,res)=>{
    const db=req.db;
    db.exec('BEGIN IMMEDIATE');
    try{
      const current=get(db,'invoices',req.params.id);
      if(!current)throw new InvoiceActionError('Rechnung nicht gefunden.',404);
      if(!isDraftInvoice(current))throw new InvoiceActionError('Nur Entwürfe können bearbeitet werden.');
      if(req.body?.revision!==current.revision)throw new InvoiceActionError('Der Entwurf wurde inzwischen geändert. Bitte öffne ihn erneut.');
      const {rows,footerText,customPaymentText=current.customPaymentText??false}=req.body;
      const edited=prepareInvoiceRows(current,rows);
      if(!edited||typeof footerText!=='string'||footerText.length>4000||typeof customPaymentText!=='boolean'){
        throw new InvoiceActionError('Bitte Positionen, Behandlungstage und Zusatztext prüfen.',422);
      }
      const result={...current,editedRows:JSON.stringify(edited.rows),footerText:footerText.trim(),customPaymentText,amount:edited.totalCents/100};
      save(db,'invoices',result,{expectedRevision:current.revision});
      db.exec('COMMIT');
      return res.json(result);
    }catch(error){
      db.exec('ROLLBACK');
      if(error instanceof InvoiceActionError)return res.status(error.status).json({error:error.message});
      throw error;
    }
  });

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
        let ids=current.sessionIds||[];
        let priced;
        if(current.prescription){
          priced=pricePrescription(db,current,date);
          ids=priced.sessionIds;
        }else{
          const assigned=invoicedSessionIds(invoices,current.patient,current.id);
          const sessions=ids.map(session=>get(db,'findings',session));
          if(sessions.some(session=>!isBillableSession(session,current.patient,date)))throw new InvoiceActionError('Mindestens eine ausgewählte Behandlung ist nicht mehr verfügbar.');
          if(ids.some(session=>assigned.has(session)))throw new InvoiceActionError('Mindestens eine Behandlung wurde bereits verrechnet.');
          priced=ids.length?priceSessions(db,sessions):null;
        }
        const edited=current.editedRows&&prepareInvoiceRows({...current,positions:priced?.positions||current.positions},JSON.parse(current.editedRows));
        if(current.editedRows&&!edited)throw new InvoiceActionError('Die Behandlungsgrundlage wurde geändert. Prüfe bitte die Positionen im Entwurf erneut.');
        const amount=edited?edited.totalCents/100:priced?priced.totalCents/100:current.amount;
        if(!Number.isFinite(amount)||amount<=0||amount>1000000)throw new InvoiceActionError('Der Rechnungsbetrag ist ungültig.',422);
        if(!patient)throw new InvoiceActionError('Die Patientenakte ist nicht mehr verfügbar.');
        result={...current,date,amount,sessionIds:ids,status:'Offen',number:nextNumber(db,date)};
        if(priced)result.positions=priced.positions;
      }else{
        if(!isIssuedInvoice(current))throw new InvoiceActionError('Diese Aktion ist nur für ausgestellte, aktive Belege verfügbar.');
        const activeCredit=invoices.some(item=>item.creditFor===id&&isIssuedInvoice(item));
        if(activeCredit)throw new InvoiceActionError('Für diese Rechnung gibt es bereits eine aktive Gutschrift.');
        if(action==='cancel'){
          if(current.creditFor){
            const original=get(db,'invoices',current.creditFor);
            const billed=invoicedSessionIds(invoices,current.patient);
            if(original?.sessionIds?.some(session=>billed.has(session))||
              (original?.prescription&&invoices.some(invoice=>invoice.id!==original.id&&invoice.prescription===original.prescription&&isIssuedInvoice(invoice)&&!invoices.some(credit=>credit.creditFor===invoice.id&&isIssuedInvoice(credit))))){
              throw new InvoiceActionError('Die Gutschrift kann erst storniert werden, wenn die erneute Verrechnung dieser Behandlungen aufgehoben wurde.');
            }
          }
          result={...current,status:'Storniert',cancelledOn:date};
        }else{
          if(current.creditFor)throw new InvoiceActionError('Eine Gutschrift kann nur storniert werden.');
          if(!patient)throw new InvoiceActionError('Die Patientenakte ist nicht mehr verfügbar.');
          const positions=current.positions?.map(unit=>({...unit,priceCents:-unit.priceCents,houseCents:-unit.houseCents}));
          const editedRows=current.editedRows&&JSON.stringify(JSON.parse(current.editedRows).map(row=>({...row,priceCents:-row.priceCents,totalCents:-row.totalCents})));
          result={editedRows,footerText:current.customPaymentText?undefined:current.footerText,id:randomUUID(),patient:current.patient,date,title:current.title,amount:-current.amount,
            status:'Offen',sessionIds:[],positionMode:current.positionMode,positions,number:nextNumber(db,date),creditFor:id,referenceNumber:current.number};
        }
      }
      save(db,'invoices',result);
      // Ausgestellte Belege erhalten ihr eingefrorenes Dokument erst nach dem
      // Speichern, weil es per Fremdschlüssel auf die Rechnung verweist.
      if(action!=='cancel')snapshot(db,result,patient,req.account,setting);
      db.exec('COMMIT');
      return res.json(result);
    }catch(error){
      db.exec('ROLLBACK');
      if(error instanceof InvoiceActionError||error instanceof TariffError||error instanceof PrescriptionBillingError)return res.status(error.status||422).json({error:error.message});
      throw error;
    }
  });
}
