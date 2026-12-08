import {draftSessionIds,invoicedSessionIds,isDocumentedSession} from './invoice-units.js';
import {defaultTherapyType} from './tariff-types.js';
import {sessionPricer,TariffError} from './tariffs.js';

const settingsKey='billing-schedule';
const modes=['all','monthly','five','ten','amount'];

function schedule(db,setting){
  return JSON.parse(setting(db,settingsKey)||'{"mode":"all","thresholdCents":null}');
}

export function registerBillingSchedule(app,{records,setting,set,today,timestamp}){
  app.get('/api/billing/schedule',(req,res)=>res.json(schedule(req.db,setting)));
  app.post('/api/billing/schedule',(req,res)=>{
    const {mode,amount}=req.body||{};
    const thresholdCents=mode==='amount'?Math.round(Number(amount)*100):null;
    if(!modes.includes(mode)||(mode==='amount'&&(!Number.isSafeInteger(thresholdCents)||thresholdCents<1||thresholdCents>100000000))){
      return res.status(400).json({error:'Bitte eine Abrechnungsregel und bei einer Betragsgrenze einen gültigen Eurobetrag angeben.'});
    }
    const value={mode,thresholdCents};
    set(req.db,settingsKey,JSON.stringify(value));
    res.json(value);
  });
  app.get('/api/billing/unbilled',(req,res)=>{
    const db=req.db;
    const rule=schedule(db,setting);
    const date=today();
    const now=Date.now();
    const invoices=records(db,'invoices');
    const byPatient=new Map();
    for(const session of records(db,'findings')){
      if(!isDocumentedSession(session,session.patient,date))continue;
      if(session.date===date&&session.time&&timestamp(session.date,session.time)>now)continue;
      if(!byPatient.has(session.patient))byPatient.set(session.patient,[]);
      byPatient.get(session.patient).push(session);
    }
    const nextByPatient=new Map();
    if(rule.mode==='five'||rule.mode==='ten'){
      for(const appointment of records(db,'appointments')){
        if(appointment.status==='Abgesagt'||appointment.date<date)continue;
        const start=timestamp(appointment.date,appointment.time);
        if(start>now&&start<(nextByPatient.get(appointment.patient)?.start??Infinity)){
          nextByPatient.set(appointment.patient,{date:appointment.date,time:appointment.time,start});
        }
      }
    }
    const rows=[];
    const price=sessionPricer(db);
    for(const patient of records(db,'patients')){
      const sessions=byPatient.get(patient.id);
      if(!sessions?.length)continue;
      const billed=invoicedSessionIds(invoices,patient.id);
      const drafted=draftSessionIds(invoices,patient.id);
      const remaining=sessions.filter(session=>!billed.has(session.id)&&!drafted.has(session.id));
      if(!remaining.length)continue;
      const next=nextByPatient.get(patient.id);
      const target=rule.mode==='five'?5:10;
      const qualifiesWithNext=(rule.mode==='five'||rule.mode==='ten')&&remaining.length<target&&next&&remaining.length+1>=target;
      if((rule.mode==='five'||rule.mode==='ten')&&remaining.length<target&&!qualifiesWithNext)continue;
      if(rule.mode==='monthly'&&!remaining.some(session=>session.date.slice(0,7)<date.slice(0,7)))continue;

      const groups=new Map();
      let totalCents=0;
      let missingRates=0;
      for(const session of remaining){
        const therapy=session.therapy||defaultTherapyType;
        const duration=session.duration||null;
        const key=therapy+'-'+duration;
        if(!groups.has(key))groups.set(key,{therapy,duration,count:0});
        groups.get(key).count++;
        try{
          const position=price(session);
          totalCents+=position.priceCents+position.houseCents;
        }catch(error){
          if(!(error instanceof TariffError))throw error;
          missingRates++;
        }
      }
      if(rule.mode==='amount'&&totalCents<rule.thresholdCents)continue;
      rows.push({id:patient.id,name:patient.name,groups:[...groups.values()],sessionIds:remaining.map(session=>session.id),
        next:qualifiesWithNext?{date:next.date,time:next.time}:null,totalCents,missingRates});
    }
    rows.sort((a,b)=>a.name.localeCompare(b.name,'de'));
    res.json({rule,rows});
  });
}
