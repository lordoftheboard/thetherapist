import {randomUUID} from 'node:crypto';
import {sessionDurations,isDocumentedSession} from './invoice-units.js';
import {therapyTypes,defaultTherapyType,houseVisitType} from './tariff-types.js';

export const tariffSchema=`
  CREATE TABLE IF NOT EXISTS billing_rates (
    id TEXT PRIMARY KEY, therapy TEXT NOT NULL, duration INTEGER NOT NULL, starts TEXT NOT NULL, cents INTEGER NOT NULL,
    UNIQUE(therapy,duration,starts)
  );
`;
export class TariffError extends Error{}
const initialRates=[
  ['preset-physio-30','physio',30,5000],
  ['preset-physio-45','physio',45,8000],
  ['preset-neuro-60','neuro',60,10000],
  ['preset-house','house',0,2500]
];

export function seedRates(db){
  const put=db.prepare("INSERT OR IGNORE INTO billing_rates VALUES (?,?,?,'2024-01-01',?)");
  for(const rate of initialRates)put.run(...rate);
}

const sameSessions=(ids,old)=>ids.length===(old?.sessionIds||[]).length&&ids.every(id=>old.sessionIds.includes(id));
export function retainedPositions(old,patient,ids){
  return old?.patient===patient&&old.status!=='Entwurf'&&sameSessions(ids,old)?old.positions:undefined;
}

export function legacyInvoiceAmount(old,patient,ids){
  if(old?.patient===patient&&old.status!=='Entwurf'&&!old.positions&&sameSessions(ids,old))return old.amount;
}

export function sessionPricer(db){
  const available=db.prepare('SELECT therapy,duration,starts,cents FROM billing_rates ORDER BY starts DESC').all();
  const lookup=(therapy,duration,date)=>available.find(rate=>rate.therapy===therapy&&rate.duration===duration&&rate.starts<=date);
  return session=>{
    const therapy=session.therapy||defaultTherapyType;
    if(!sessionDurations.includes(session.duration))throw new TariffError('Für die Sitzung vom '+session.date+' fehlt die Sitzungsdauer.');
    const base=lookup(therapy,session.duration,session.date);
    if(!base)throw new TariffError('Kein gültiger Tarif für '+therapyTypes[therapy]+' · '+session.duration+' min am '+session.date+'.');
    const house=session.houseVisit?lookup(houseVisitType,0,session.date):null;
    if(session.houseVisit&&!house)throw new TariffError('Zum Hausbesuch am '+session.date+' fehlt der gültige Hausbesuchszuschlag.');
    return {sessionId:session.id,date:session.date,duration:session.duration,therapy,priceCents:base.cents,houseCents:house?.cents||0};
  };
}

export function priceSessions(db,sessions){
  if(sessions.some(session=>!session))throw new TariffError('Mindestens eine ausgewählte Sitzung ist nicht mehr verfügbar.');
  const price=sessionPricer(db);
  const positions=[...sessions].sort((a,b)=>(a.date+(a.time||'')).localeCompare(b.date+(b.time||''))||a.id.localeCompare(b.id)).map(price);
  return {positions,totalCents:totalForPositions(positions)};
}
export const totalForPositions=positions=>positions.reduce((sum,unit)=>sum+unit.priceCents+unit.houseCents,0);

export function registerTariffs(app,get,today){
  app.get('/api/billing/rates',(req,res)=>{
    res.json(req.db.prepare('SELECT * FROM billing_rates ORDER BY starts DESC, therapy,duration').all());
  });
  app.post('/api/billing/rates',(req,res)=>{
    const db=req.db,{id,therapy,starts}=req.body||{};
    const duration=therapy===houseVisitType?0:Number(req.body?.duration);
    const cents=Math.round(Number(req.body?.amount)*100);
    const validDate=typeof starts==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(starts)&&Number.isFinite(Date.parse(starts))&&new Date(starts).toISOString().slice(0,10)===starts;
    if(!(therapy===houseVisitType||Object.hasOwn(therapyTypes,therapy))||(!sessionDurations.includes(duration)&&therapy!==houseVisitType)||!validDate||!Number.isSafeInteger(cents)||cents<=0||cents>10000000){
      return res.status(400).json({error:'Bitte Tarifart, Gültigkeitsbeginn und einen gültigen Preis angeben.'});
    }
    const current=id&&db.prepare('SELECT * FROM billing_rates WHERE id=?').get(id);
    if(id&&!current)return res.sendStatus(404);
    const key=db.prepare('SELECT id FROM billing_rates WHERE therapy=? AND duration=? AND starts=?').get(therapy,duration,starts);
    if(key&&key.id!==id)return res.status(409).json({error:'Für diese Leistung und dieses Datum ist bereits ein Tarif vorhanden.'});
    const rate={id:id||randomUUID(),therapy,duration,starts,cents};
    db.prepare(`INSERT INTO billing_rates VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      therapy=excluded.therapy,duration=excluded.duration,starts=excluded.starts,cents=excluded.cents`).run(rate.id,therapy,duration,starts,cents);
    res.json(rate);
  });
  app.post('/api/billing/quote',(req,res)=>{
    const {invoice,patient,sessionIds}=req.body||{};
    if(typeof patient!=='string'||!Array.isArray(sessionIds)||!sessionIds.length||sessionIds.some(id=>typeof id!=='string')||new Set(sessionIds).size!==sessionIds.length){
      return res.status(400).json({error:'Bitte gültige Sitzungen auswählen.'});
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
    if(sessions.some(session=>!isDocumentedSession(session,patient,date)))return res.status(400).json({error:'Bitte nur dokumentierte Sitzungen dieses Patienten auswählen.'});
    try{res.json(priceSessions(req.db,sessions));}
    catch(cause){
      if(!(cause instanceof TariffError))throw cause;
      res.status(422).json({error:cause.message});
    }
  });
}
