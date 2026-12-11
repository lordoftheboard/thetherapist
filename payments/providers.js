// Anbindung von Kartenterminals: Stripe Terminal, Viva (Cloud Terminal API)
// und SumUp (Cloud API für Solo-Terminals). Der Server startet die Zahlung am
// Terminal und fragt den Stand ab (Polling). Webhooks sind nicht nötig, darum
// funktioniert das auch in den Profilen local und lan ohne öffentliche Adresse.
//
// Jeder Anbieter hat dieselbe Schnittstelle:
//   fields                              Felder für die Einstellungen
//   readers(config,secret)              Terminals des Kontos: [{id,label,online}]
//   start(config,secret,payment)        startet die Zahlung: {external,details}
//   status(config,secret,payment)       {status:'pending'|'succeeded'|'failed'|'cancelled',message?}
//   cancel(config,secret,payment)       bricht die Zahlung am Terminal ab
//
// payment: {id,cents,description,reference,external,details,created}
//
// Die Basisadressen lassen sich für Tests umlenken (STRIPE_API_URL,
// SUMUP_API_URL, VIVA_API_URL, VIVA_ACCOUNTS_URL).
import {randomUUID} from 'node:crypto';

export class ProviderError extends Error{
  constructor(message,status=502){super(message);this.status=status;}
}

const timeout=()=>AbortSignal.timeout(15000);

async function call(provider,url,options={}){
  let response;
  try{response=await fetch(url,{...options,signal:timeout()});}
  catch{throw new ProviderError(provider+' ist nicht erreichbar.');}
  const text=await response.text();
  let body=null;
  try{body=text?JSON.parse(text):null;}catch{body={raw:text.slice(0,200)};}
  return {status:response.status,ok:response.ok,body};
}

function fail(provider,result,fallback){
  const detail=result.body?.error?.message||result.body?.message||result.body?.detail||result.body?.title||
    result.body?.errors?.[0]?.message||(typeof result.body?.error==='string'?result.body.error:'');
  if(result.status===401||result.status===403)throw new ProviderError(provider+' lehnt die Zugangsdaten ab. Bitte die Einstellungen prüfen.',502);
  throw new ProviderError(provider+': '+(detail||fallback||'Fehler '+result.status)+'.',502);
}

const text=(value,max=200)=>String(value??'').trim().slice(0,max);

// --- Stripe Terminal (server-driven) ---------------------------------------
// PaymentIntent mit card_present anlegen, mit process_payment_intent an das
// Terminal schicken, Stand über PaymentIntent und reader.action abfragen.
const stripeBase=()=>process.env.STRIPE_API_URL||'https://api.stripe.com';
const stripe={
  label:'Stripe',
  fields:[
    {name:'secretKey',label:'Geheimer API-Schlüssel (sk_live_… oder sk_test_…)',secret:true,required:true},
    {name:'reader',label:'Terminal',reader:true,required:true}
  ],
  request(secret,method,path,form,idempotency){
    const headers={Authorization:'Bearer '+secret};
    if(form)headers['Content-Type']='application/x-www-form-urlencoded';
    if(idempotency)headers['Idempotency-Key']=idempotency;
    return call('Stripe',stripeBase()+path,{method,headers,body:form?new URLSearchParams(form):undefined});
  },
  async readers(config,secret){
    const result=await this.request(secret,'GET','/v1/terminal/readers?limit=100');
    if(!result.ok)fail('Stripe',result);
    return (result.body?.data||[]).map(reader=>({id:reader.id,label:[reader.label||reader.device_type,reader.serial_number].filter(Boolean).join(' · '),online:reader.status==='online'}));
  },
  async start(config,secret,payment){
    const intent=await this.request(secret,'POST','/v1/payment_intents',{
      amount:String(payment.cents),currency:'eur','payment_method_types[]':'card_present',capture_method:'automatic',
      description:payment.description,'metadata[invoice]':payment.reference,'metadata[praxisraum_payment]':payment.id
    },payment.id+':intent');
    if(!intent.ok)fail('Stripe',intent);
    const process=await this.request(secret,'POST','/v1/terminal/readers/'+encodeURIComponent(config.reader)+'/process_payment_intent',
      {payment_intent:intent.body.id},payment.id+':process');
    if(!process.ok){
      await this.request(secret,'POST','/v1/payment_intents/'+encodeURIComponent(intent.body.id)+'/cancel',{}).catch(()=>{});
      fail('Stripe',process,'Das Terminal hat die Zahlung nicht angenommen');
    }
    return {external:intent.body.id,details:{reader:config.reader}};
  },
  async status(config,secret,payment){
    const intent=await this.request(secret,'GET','/v1/payment_intents/'+encodeURIComponent(payment.external));
    if(!intent.ok)fail('Stripe',intent);
    if(intent.body.status==='succeeded')return {status:'succeeded'};
    if(intent.body.status==='canceled')return {status:'cancelled'};
    // Falls das Konto manuelles Erfassen erzwingt: sofort erfassen.
    if(intent.body.status==='requires_capture'){
      const capture=await this.request(secret,'POST','/v1/payment_intents/'+encodeURIComponent(payment.external)+'/capture',{},payment.id+':capture');
      if(!capture.ok)fail('Stripe',capture);
      return {status:capture.body.status==='succeeded'?'succeeded':'pending'};
    }
    const reader=await this.request(secret,'GET','/v1/terminal/readers/'+encodeURIComponent(payment.details.reader));
    if(!reader.ok)fail('Stripe',reader);
    const action=reader.body.action;
    if(action?.type==='process_payment_intent'&&action.process_payment_intent?.payment_intent===payment.external&&action.status==='failed'){
      return {status:'failed',message:action.failure_message||action.failure_code||'Die Zahlung wurde abgelehnt.'};
    }
    return {status:'pending'};
  },
  async cancel(config,secret,payment){
    await this.request(secret,'POST','/v1/terminal/readers/'+encodeURIComponent(payment.details.reader)+'/cancel_action',{});
    const result=await this.request(secret,'POST','/v1/payment_intents/'+encodeURIComponent(payment.external)+'/cancel',{});
    // Bereits bezahlt: nicht als abgebrochen werten.
    if(!result.ok&&result.body?.error?.payment_intent?.status==='succeeded')return {status:'succeeded'};
    return {status:'cancelled'};
  }
};

// --- SumUp Cloud API (Solo-Terminals) --------------------------------------
const sumupBase=()=>process.env.SUMUP_API_URL||'https://api.sumup.com';
const sumupStatus={successful:'succeeded',failed:'failed',cancelled:'cancelled',pending:'pending',
  SUCCESSFUL:'succeeded',FAILED:'failed',CANCELLED:'cancelled',PENDING:'pending'};
const sumup={
  label:'SumUp',
  fields:[
    {name:'apiKey',label:'API-Schlüssel (sup_sk_…)',secret:true,required:true},
    {name:'merchantCode',label:'Händlercode (z. B. MH4H92C7)',required:true,pattern:'^[A-Za-z0-9]{2,20}$'},
    {name:'reader',label:'Terminal',reader:true,required:true}
  ],
  request(secret,method,path,json){
    const headers={Authorization:'Bearer '+secret};
    if(json)headers['Content-Type']='application/json';
    return call('SumUp',sumupBase()+path,{method,headers,body:json?JSON.stringify(json):undefined});
  },
  merchant:config=>'/v0.1/merchants/'+encodeURIComponent(config.merchantCode),
  async readers(config,secret){
    const result=await this.request(secret,'GET',this.merchant(config)+'/readers');
    if(!result.ok)fail('SumUp',result);
    return (result.body?.items||[]).map(reader=>({id:reader.id,label:[reader.name,reader.device?.model].filter(Boolean).join(' · '),online:['paired','online'].includes(String(reader.status).toLowerCase())}));
  },
  async start(config,secret,payment){
    const result=await this.request(secret,'POST',this.merchant(config)+'/readers/'+encodeURIComponent(config.reader)+'/checkout',
      {total_amount:{currency:'EUR',value:payment.cents},description:payment.description});
    if(!result.ok)fail('SumUp',result,'Das Terminal hat die Zahlung nicht angenommen');
    const data=result.body?.data||{};
    if(!data.checkout_id&&!data.client_transaction_id)throw new ProviderError('SumUp hat keine Zahlungsnummer geliefert.');
    return {external:data.checkout_id||data.client_transaction_id,
      details:{reader:config.reader,merchantCode:config.merchantCode,checkout:data.checkout_id||null,transaction:data.client_transaction_id||null}};
  },
  async status(config,secret,payment){
    const {details}=payment;
    if(details.checkout){
      const result=await this.request(secret,'GET','/v0.1/merchants/'+encodeURIComponent(details.merchantCode)+'/readers/'+encodeURIComponent(details.reader)+'/checkout/'+encodeURIComponent(details.checkout));
      if(!result.ok)fail('SumUp',result);
      const data=result.body?.data||{};
      return {status:sumupStatus[data.status]||'pending',message:data.payment_failure_reason||undefined};
    }
    const result=await this.request(secret,'GET','/v2.1/merchants/'+encodeURIComponent(details.merchantCode)+'/transactions?client_transaction_id='+encodeURIComponent(details.transaction));
    if(result.status===404)return {status:'pending'};
    if(!result.ok)fail('SumUp',result);
    return {status:sumupStatus[result.body?.status]||'pending'};
  },
  async cancel(config,secret,payment){
    const {details}=payment;
    const result=await this.request(secret,'POST','/v0.1/merchants/'+encodeURIComponent(details.merchantCode)+'/readers/'+encodeURIComponent(details.reader)+'/terminate');
    if(!result.ok&&result.status!==404)fail('SumUp',result);
    // Der Abbruch wirkt nur, solange niemand bezahlt hat: Stand nachprüfen.
    const state=await this.status(config,secret,payment).catch(()=>({status:'cancelled'}));
    return {status:state.status==='succeeded'?'succeeded':'cancelled'};
  }
};

// --- Viva Cloud Terminal API -------------------------------------------------
// Nicht gegen die aktuelle Dokumentation geprüft (siehe ARCHITEKTUR.md):
// OAuth mit den POS-API-Zugangsdaten, Verkauf über ecr/v1/transactions:sale,
// Ergebnis über ecr/v1/sessions/{sessionId}.
const vivaHosts={
  live:{api:'https://api.vivapayments.com',accounts:'https://accounts.vivapayments.com'},
  demo:{api:'https://demo-api.vivapayments.com',accounts:'https://demo-accounts.vivapayments.com'}
};
const vivaBase=config=>({
  api:process.env.VIVA_API_URL||vivaHosts[config.environment==='demo'?'demo':'live'].api,
  accounts:process.env.VIVA_ACCOUNTS_URL||vivaHosts[config.environment==='demo'?'demo':'live'].accounts
});
const viva={
  label:'Viva',
  fields:[
    {name:'environment',label:'Umgebung',options:[['live','Live'],['demo','Demo (Testkonto)']],required:true},
    {name:'clientId',label:'POS-API Client-ID',required:true},
    {name:'clientSecret',label:'POS-API Client-Secret',secret:true,required:true},
    {name:'cashRegisterId',label:'Kassen-ID (frei wählbar, z. B. PRAXIS1)',required:true,pattern:'^[A-Za-z0-9_-]{1,50}$'},
    {name:'reader',label:'Terminal',reader:true,required:true}
  ],
  async token(config,secret){
    const result=await call('Viva',vivaBase(config).accounts+'/connect/token',{method:'POST',
      headers:{Authorization:'Basic '+Buffer.from(config.clientId+':'+secret).toString('base64'),'Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({grant_type:'client_credentials'})});
    if(!result.ok||!result.body?.access_token)fail('Viva',result,'Anmeldung fehlgeschlagen');
    return result.body.access_token;
  },
  async request(config,secret,method,path,json){
    const token=await this.token(config,secret);
    const headers={Authorization:'Bearer '+token};
    if(json)headers['Content-Type']='application/json';
    return call('Viva',vivaBase(config).api+path,{method,headers,body:json?JSON.stringify(json):undefined});
  },
  async readers(config,secret){
    const result=await this.request(config,secret,'POST','/ecr/v1/devices:search',{});
    if(!result.ok)fail('Viva',result);
    const list=Array.isArray(result.body)?result.body:result.body?.devices||[];
    return list.map(device=>({id:String(device.terminalId),label:[device.terminalId,device.sourceCode||device.virtualTerminalId].filter(Boolean).join(' · '),online:device.statusId===undefined||device.statusId===1}));
  },
  async start(config,secret,payment){
    const sessionId=randomUUID();
    const result=await this.request(config,secret,'POST','/ecr/v1/transactions:sale',{
      sessionId,terminalId:config.reader,cashRegisterId:config.cashRegisterId,amount:payment.cents,currencyCode:'978',
      merchantReference:payment.reference,customerTrn:payment.description,preauth:false,maxInstalments:0,tipAmount:0
    });
    if(!result.ok)fail('Viva',result,'Das Terminal hat die Zahlung nicht angenommen');
    return {external:sessionId,details:{reader:config.reader,cashRegisterId:config.cashRegisterId}};
  },
  async status(config,secret,payment){
    const result=await this.request(config,secret,'GET','/ecr/v1/sessions/'+encodeURIComponent(payment.external));
    // Solange das Terminal arbeitet, gibt es noch kein Ergebnis.
    if(result.status===404||result.status===202||result.body?.success==null)return {status:'pending'};
    if(!result.ok)fail('Viva',result);
    if(result.body.success===true)return {status:'succeeded'};
    return {status:'failed',message:result.body.message||'Die Zahlung wurde abgelehnt.'};
  },
  async cancel(config,secret,payment){
    const result=await this.request(config,secret,'DELETE','/ecr/v1/sessions/'+encodeURIComponent(payment.external)+'?cashRegisterId='+encodeURIComponent(payment.details.cashRegisterId));
    if(!result.ok&&result.status!==404)fail('Viva',result);
    const state=await this.status(config,secret,payment).catch(()=>({status:'cancelled'}));
    return {status:state.status==='succeeded'?'succeeded':'cancelled'};
  }
};

// --- Demo-Terminal ----------------------------------------------------------
// Nur in der Demo-Praxis: bestätigt jede Zahlung nach wenigen Sekunden.
const demo={
  label:'Demo-Terminal',
  demoOnly:true,
  fields:[],
  async readers(){return [{id:'demo',label:'Demo-Terminal',online:true}];},
  async start(){return {external:'demo-'+randomUUID(),details:{reader:'demo'}};},
  async status(config,secret,payment){return {status:Date.now()-payment.created>=4000?'succeeded':'pending'};},
  async cancel(){return {status:'cancelled'};}
};

export const providers={stripe,viva,sumup,demo};

// Prüft und bereinigt die Einstellungen eines Anbieters. Geheime Felder
// kommen getrennt zurück; leer heißt: gespeichertes Geheimnis behalten.
export function parseConfig(name,input={},{hasSecret=false,requireReader=true}={}){
  const provider=providers[name];
  if(!provider)throw new ProviderError('Unbekannter Anbieter.',400);
  const config={}, secrets={};
  for(const field of provider.fields){
    const value=text(input[field.name],field.secret?500:100);
    if(field.secret){
      if(value)secrets[field.name]=value;
      else if(field.required&&!hasSecret)throw new ProviderError('Bitte „'+field.label+'“ angeben.',400);
      continue;
    }
    if(field.reader&&!requireReader)continue;
    if(field.required&&!value)throw new ProviderError('Bitte „'+field.label+'“ angeben.',400);
    if(field.options&&value&&!field.options.some(([option])=>option===value))throw new ProviderError('Ungültige Angabe bei „'+field.label+'“.',400);
    if(field.pattern&&value&&!new RegExp(field.pattern).test(value))throw new ProviderError('Ungültige Angabe bei „'+field.label+'“.',400);
    if(field.reader&&!/^[A-Za-z0-9_.:-]{1,100}$/.test(value))throw new ProviderError('Ungültiges Terminal.',400);
    config[field.name]=value;
  }
  return {config,secret:Object.values(secrets)[0]??null};
}

// Felder für die Oberfläche, ohne Geheimnisse.
export const providerList=demoAccount=>Object.entries(providers)
  .filter(([,provider])=>demoAccount?provider.demoOnly:!provider.demoOnly)
  .map(([id,provider])=>({id,label:provider.label,fields:provider.fields.map(({name,label,secret,required,options,reader})=>({name,label,secret:!!secret,required:!!required,options,reader:!!reader}))}));
