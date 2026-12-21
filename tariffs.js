import {randomUUID} from 'node:crypto';
import {sessionDurations,isBillableSession} from './invoice-units.js';
import {pricePrescription,PrescriptionBillingError} from './prescription-billing.js';
import {can} from './auth/roles.js';
import {tariffTherapyTypes,defaultTherapyType,houseVisitType} from './tariff-types.js';
import {rates} from './db/billing.js';

export class TariffError extends Error{}
const sameSessions=(ids,old)=>ids.length===(old?.sessionIds||[]).length&&ids.every(id=>old.sessionIds.includes(id));
export function retainedPositions(old,patient,ids){
  return old?.patient===patient&&old.status!=='Entwurf'&&sameSessions(ids,old)?old.positions:undefined;
}

export function legacyInvoiceAmount(old,patient,ids){
  if(old?.patient===patient&&old.status!=='Entwurf'&&!old.positions&&sameSessions(ids,old))return old.amount;
}

export function sessionPricer(db){
  const available=rates.forPricing(db);
  const lookup=(therapy,duration,date)=>available.find(rate=>rate.therapy===therapy&&rate.duration===duration&&rate.starts<=date);
  return session=>{
    const therapy=session.therapy||defaultTherapyType;
    if(!sessionDurations.includes(session.duration))throw new TariffError('Für die Behandlung vom '+session.date+' fehlt die Behandlungsdauer.');
    const base=lookup(therapy,session.duration,session.date);
    if(!base)throw new TariffError('Kein gültiger Tarif für '+tariffTherapyTypes[therapy]+' · '+session.duration+' min am '+session.date+'.');
    const house=session.houseVisit?lookup(houseVisitType,0,session.date):null;
    if(session.houseVisit&&!house)throw new TariffError('Zum Hausbesuch am '+session.date+' fehlt der gültige Hausbesuchszuschlag.');
    return {sessionId:session.id,date:session.date,duration:session.duration,therapy,priceCents:base.cents,houseCents:house?.cents||0};
  };
}

export function priceSessions(db,sessions){
  if(sessions.some(session=>!session))throw new TariffError('Mindestens eine ausgewählte Behandlung ist nicht mehr verfügbar.');
  const price=sessionPricer(db);
  const positions=[...sessions].sort((a,b)=>(a.date+(a.time||'')).localeCompare(b.date+(b.time||''))||a.id.localeCompare(b.id)).map(price);
  return {positions,totalCents:totalForPositions(positions)};
}
export const totalForPositions=positions=>positions.reduce((sum,unit)=>sum+(unit.quantity||1)*(unit.priceCents+unit.houseCents),0);

export function registerTariffs(app,get,today){
  app.get('/api/billing/rates',(req,res)=>{
    res.json(rates.list(req.db));
  });
  app.post('/api/billing/rates',(req,res)=>{
    const db=req.db,{id,therapy,starts}=req.body||{};
    const duration=therapy===houseVisitType?0:Number(req.body?.duration);
    const cents=Math.round(Number(req.body?.amount)*100);
    const validDate=typeof starts==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(starts)&&Number.isFinite(Date.parse(starts))&&new Date(starts).toISOString().slice(0,10)===starts;
    if(!(therapy===houseVisitType||Object.hasOwn(tariffTherapyTypes,therapy))||(!sessionDurations.includes(duration)&&!(Number.isInteger(duration)&&duration>=1&&duration<=480))||!validDate||!Number.isSafeInteger(cents)||cents<=0||cents>10000000){
      return res.status(400).json({error:'Bitte Tarifart, Gültigkeitsbeginn und einen gültigen Preis angeben.'});
    }
    const current=id&&rates.get(db,id);
    if(id&&!current)return res.sendStatus(404);
    const existing=rates.idFor(db,therapy,duration,starts);
    if(existing&&existing!==id)return res.status(409).json({error:'Für diese Leistung und dieses Datum ist bereits ein Tarif vorhanden.'});
    const rate={id:id||randomUUID(),therapy,duration,starts,cents};
    rates.put(db,rate);
    res.json(rate);
  });
  app.post('/api/billing/quote',(req,res)=>{
    const {invoice,patient,sessionIds,prescription}=req.body||{};
    if(prescription){
      if(!can(req.user.role,'clinical'))return res.sendStatus(403);
      if(typeof prescription!=='string'||typeof patient!=='string')return res.sendStatus(400);
      try{return res.json(pricePrescription(req.db,{id:invoice,patient,prescription},today()));}
      catch(cause){
        if(!(cause instanceof PrescriptionBillingError))throw cause;
        return res.status(422).json({error:cause.message});
      }
    }
    if(typeof patient!=='string'||!Array.isArray(sessionIds)||!sessionIds.length||sessionIds.some(id=>typeof id!=='string')||new Set(sessionIds).size!==sessionIds.length){
      return res.status(400).json({error:'Bitte gültige Behandlungen auswählen.'});
    }
    const old=invoice&&get(req.db,'invoices',invoice);
    const retained=retainedPositions(old,patient,sessionIds);
    if(retained)return res.json({positions:retained,totalCents:totalForPositions(retained)});
    const legacyAmount=legacyInvoiceAmount(old,patient,sessionIds);
    if(legacyAmount!==undefined){
      return res.json({positions:[],totalCents:Math.round(legacyAmount*100),legacy:true});
    }
    const sessions=sessionIds.map(id=>get(req.db,'findings',id));
    const date=today();
    if(sessions.some(session=>!isBillableSession(session,patient,date)))return res.status(400).json({error:'Bitte nur dokumentierte Behandlungen dieses Patienten auswählen.'});
    try{res.json(priceSessions(req.db,sessions));}
    catch(cause){
      if(!(cause instanceof TariffError))throw cause;
      res.status(422).json({error:cause.message});
    }
  });
}
