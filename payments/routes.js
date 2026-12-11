// Routen für Kartenzahlungen am Terminal. Einrichtung unter Einstellungen
// (Berechtigung settings), Kassieren in der Rechnung (Berechtigung billing).
import {randomUUID} from 'node:crypto';
import {providers,parseConfig,providerList,ProviderError} from './providers.js';
import {cardPayments} from '../db/payments.js';
import {settings,secrets} from '../db/tenant.js';
import {reportsFor} from '../banking.js';
import {isIssuedInvoice} from '../invoice-units.js';

const settingKey='card-payments';
const secretKey='card-payments';
// Nach dieser Zeit ohne Ergebnis bricht Praxisraum die Zahlung am Terminal ab.
const pendingLimit=10*60*1000;
const startingLimit=2*60*1000;

function stored(db){
  try{return JSON.parse(settings.get(db,settingKey)||'null');}catch{return null;}
}

// Aktive Einrichtung samt Geheimnis, nur wenn der Anbieter zum Konto passt.
function active(req){
  const entry=stored(req.db);
  const provider=entry&&providers[entry.provider];
  if(!provider||!!provider.demoOnly!==!!req.account.demo)return null;
  return {name:entry.provider,provider,config:entry.config||{},secret:provider.fields.some(field=>field.secret)?secrets.get(req.db,secretKey):null};
}

export const cardPaymentSummary=req=>{
  const setup=active(req);
  return setup?{provider:setup.name,label:setup.provider.label}:null;
};

const view=payment=>payment&&({id:payment.id,invoice:payment.invoice,provider:payment.provider,label:providers[payment.provider]?.label||payment.provider,
  cents:payment.cents,status:payment.status,message:payment.message,created:payment.created,finished:payment.finished});

function settingsView(req){
  const entry=stored(req.db);
  const provider=entry&&providers[entry.provider];
  const usable=provider&&!!provider.demoOnly===!!req.account.demo;
  return {providers:providerList(req.account.demo),provider:usable?entry.provider:'',config:usable?entry.config:{},hasSecret:usable&&secrets.has(req.db,secretKey)};
}

const sendError=(res,error)=>{
  if(error instanceof ProviderError)return res.status(error.status).json({error:error.message});
  throw error;
};

export function registerCardPayments(app,{records,get}){
  app.get('/api/card-payments/settings',(req,res)=>res.json(settingsView(req)));

  app.put('/api/card-payments/settings',(req,res)=>{
    const name=String(req.body?.provider||'');
    if(!name){
      settings.set(req.db,settingKey,'null');
      secrets.delete(req.db,secretKey);
      return res.json(settingsView(req));
    }
    const provider=providers[name];
    if(!provider||!!provider.demoOnly!==!!req.account.demo)return res.status(400).json({error:'Unbekannter Anbieter.'});
    const previous=stored(req.db);
    const sameProvider=previous?.provider===name&&secrets.has(req.db,secretKey);
    try{
      const {config,secret}=parseConfig(name,req.body?.config,{hasSecret:sameProvider});
      settings.set(req.db,settingKey,JSON.stringify({provider:name,config}));
      if(secret)secrets.set(req.db,secretKey,secret);
      else if(!provider.fields.some(field=>field.secret))secrets.delete(req.db,secretKey);
      res.json(settingsView(req));
    }catch(error){sendError(res,error);}
  });

  // Terminals des Kontos, zum Auswählen in den Einstellungen. Nimmt die
  // eingegebenen Werte; ein leeres Geheimnis heißt: das gespeicherte.
  app.post('/api/card-payments/readers',async(req,res)=>{
    const name=String(req.body?.provider||'');
    const provider=providers[name];
    if(!provider||!!provider.demoOnly!==!!req.account.demo)return res.status(400).json({error:'Unbekannter Anbieter.'});
    try{
      const sameProvider=stored(req.db)?.provider===name&&secrets.has(req.db,secretKey);
      const {config,secret}=parseConfig(name,req.body?.config,{hasSecret:sameProvider,requireReader:false});
      res.json(await provider.readers(config,secret??(sameProvider?secrets.get(req.db,secretKey):null)));
    }catch(error){sendError(res,error);}
  });

  app.get('/api/invoices/:id/card-payments',(req,res)=>res.json(cardPayments.forInvoice(req.db,req.params.id).map(view)));

  app.post('/api/invoices/:id/card-payment',async(req,res)=>{
    const setup=active(req);
    if(!setup)return res.status(409).json({error:'Unter Einstellungen ist noch kein Kartenterminal eingerichtet.'});
    const invoice=get(req.db,'invoices',req.params.id);
    if(!invoice)return res.status(404).json({error:'Rechnung nicht gefunden.'});
    if(!isIssuedInvoice(invoice)||invoice.status!=='Offen'||invoice.creditFor)return res.status(409).json({error:'Kassieren ist nur für ausgestellte, offene Rechnungen möglich.'});
    const report=reportsFor(req.db,records).reports.get(invoice.patient);
    const cents=report?.invoices.find(item=>item.id===invoice.id)?.openCents||0;
    if(cents<=0)return res.status(409).json({error:'Für diese Rechnung ist nichts mehr offen.'});
    const id=randomUUID();
    try{cardPayments.begin(req.db,{id,invoice:invoice.id,provider:setup.name,cents,user:req.user.id});}
    catch(error){
      if(!/UNIQUE/.test(error.message))throw error;
      return res.status(409).json({error:'Für diese Rechnung läuft bereits eine Kartenzahlung.',payment:view(cardPayments.running(req.db,invoice.id))});
    }
    const payment=cardPayments.get(req.db,id);
    try{
      // Neutral: der Text erscheint beim Anbieter und auf dem Terminal.
      const started=await setup.provider.start(setup.config,setup.secret,{...payment,description:'Rechnung '+invoice.number,reference:invoice.number});
      cardPayments.started(req.db,id,started);
      res.status(201).json(view(cardPayments.get(req.db,id)));
    }catch(error){
      cardPayments.finish(req.db,id,'failed',error instanceof ProviderError?error.message:'Start fehlgeschlagen.');
      sendError(res,error);
    }
  });

  // Stand abfragen; die Oberfläche ruft das alle zwei Sekunden auf.
  app.get('/api/card-payments/:id',async(req,res)=>{
    let payment=cardPayments.get(req.db,req.params.id);
    if(!payment)return res.sendStatus(404);
    const age=Date.now()-payment.created;
    if(payment.status==='starting'&&age>startingLimit){
      cardPayments.finish(req.db,payment.id,'failed','Der Start am Terminal wurde nicht bestätigt.');
    }else if(payment.status==='pending'){
      const setup=active(req);
      if(!setup||setup.name!==payment.provider){
        return res.json({...view(payment),warning:'Der Anbieter wurde in den Einstellungen geändert. Bitte den Stand direkt beim Anbieter prüfen.'});
      }
      try{
        let result=await setup.provider.status(setup.config,setup.secret,payment);
        if(result.status==='pending'&&age>pendingLimit){
          result=await setup.provider.cancel(setup.config,setup.secret,payment);
          if(result.status!=='succeeded')result={status:'failed',message:'Keine Rückmeldung vom Terminal. Die Zahlung wurde abgebrochen.'};
        }
        if(result.status!=='pending')cardPayments.finish(req.db,payment.id,result.status,result.message||null);
      }catch(error){
        if(!(error instanceof ProviderError))throw error;
        return res.json({...view(payment),warning:error.message});
      }
    }
    payment=cardPayments.get(req.db,payment.id);
    res.json(view(payment));
  });

  app.delete('/api/card-payments/:id',async(req,res)=>{
    const payment=cardPayments.get(req.db,req.params.id);
    if(!payment)return res.sendStatus(404);
    if(payment.status==='starting'){
      cardPayments.finish(req.db,payment.id,'cancelled','Abgebrochen.');
    }else if(payment.status==='pending'){
      const setup=active(req);
      if(!setup||setup.name!==payment.provider)return res.status(409).json({error:'Der Anbieter wurde geändert. Bitte die Zahlung direkt beim Anbieter abbrechen.'});
      try{
        const result=await setup.provider.cancel(setup.config,setup.secret,payment);
        cardPayments.finish(req.db,payment.id,result.status==='succeeded'?'succeeded':'cancelled',result.status==='succeeded'?null:'Abgebrochen.');
      }catch(error){return sendError(res,error);}
    }
    res.json(view(cardPayments.get(req.db,payment.id)));
  });
}
