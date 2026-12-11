// Nachbildung der Terminal-APIs von Stripe, SumUp und Viva für die Tests.
// Bildet nur ab, was payments/providers.js verwendet. Ob eine Zahlung gelingt,
// legt der Test mit outcome() fest.
import {createServer} from 'node:http';

export async function startPaymentMock(){
  const requests=[];
  const state={stripe:{},sumup:{},viva:{},outcome:{stripe:'pending',sumup:'pending',viva:'pending'}};
  let counter=0;
  const server=createServer(async(req,res)=>{
    const chunks=[];
    for await(const chunk of req)chunks.push(chunk);
    const raw=Buffer.concat(chunks).toString();
    const url=new URL(req.url,'http://mock');
    const type=req.headers['content-type']||'';
    const body=type.includes('json')&&raw?JSON.parse(raw):type.includes('urlencoded')?Object.fromEntries(new URLSearchParams(raw)):raw;
    requests.push({method:req.method,path:url.pathname,query:Object.fromEntries(url.searchParams),body,auth:req.headers.authorization,idempotency:req.headers['idempotency-key']});
    const send=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(value===undefined?'':JSON.stringify(value));};
    const path=url.pathname;
    let match;

    // --- Stripe ---
    if(path.startsWith('/v1/')){
      if(req.headers.authorization!=='Bearer sk_test_mock')return send(401,{error:{message:'Invalid API Key provided'}});
      if(req.method==='GET'&&path==='/v1/terminal/readers')return send(200,{data:[{id:'tmr_empfang',label:'Empfang',device_type:'bbpos_wisepos_e',serial_number:'WSC1',status:'online'}]});
      if(req.method==='POST'&&path==='/v1/payment_intents'){
        const intent={id:'pi_'+(++counter),amount:Number(body.amount),currency:body.currency,status:'requires_payment_method',body};
        state.stripe[intent.id]=intent;
        return send(200,intent);
      }
      if((match=path.match(/^\/v1\/terminal\/readers\/([^/]+)\/process_payment_intent$/))){
        state.stripe.reader={id:match[1],action:{type:'process_payment_intent',status:'in_progress',process_payment_intent:{payment_intent:body.payment_intent}}};
        return send(200,state.stripe.reader);
      }
      if((match=path.match(/^\/v1\/terminal\/readers\/([^/]+)\/cancel_action$/))){
        if(state.stripe.reader)state.stripe.reader.action=null;
        return send(200,state.stripe.reader||{});
      }
      if((match=path.match(/^\/v1\/terminal\/readers\/([^/]+)$/))){
        const reader=state.stripe.reader||{id:match[1],action:null};
        if(reader.action&&state.outcome.stripe==='failed')reader.action={...reader.action,status:'failed',failure_code:'card_declined',failure_message:'Karte abgelehnt'};
        return send(200,reader);
      }
      if((match=path.match(/^\/v1\/payment_intents\/([^/]+)\/cancel$/))){
        const intent=state.stripe[match[1]];
        if(intent.status==='succeeded')return send(400,{error:{message:'already succeeded',payment_intent:{status:'succeeded'}}});
        intent.status='canceled';
        return send(200,intent);
      }
      if((match=path.match(/^\/v1\/payment_intents\/([^/]+)$/))){
        const intent=state.stripe[match[1]];
        if(!intent)return send(404,{error:{message:'No such payment_intent'}});
        if(state.outcome.stripe==='succeeded'&&intent.status!=='canceled')intent.status='succeeded';
        return send(200,intent);
      }
    }

    // --- SumUp ---
    if((match=path.match(/^\/v0\.1\/merchants\/([^/]+)\/readers(.*)$/))){
      if(req.headers.authorization!=='Bearer sup_sk_mock')return send(401,{detail:'Unauthorized'});
      const [,merchant,rest]=match;
      if(merchant!=='MC12345')return send(404,{detail:'Merchant not found'});
      if(req.method==='GET'&&rest==='')return send(200,{items:[{id:'rdr_solo',name:'Solo Empfang',status:'paired',device:{identifier:'S1',model:'solo'}}]});
      if(req.method==='POST'&&(match=rest.match(/^\/([^/]+)\/checkout$/))){
        const id='chk_'+(++counter);
        state.sumup[id]={reader:match[1],status:'pending',body};
        return send(201,{data:{checkout_id:id,client_transaction_id:'ctx_'+counter}});
      }
      if(req.method==='GET'&&(match=rest.match(/^\/([^/]+)\/checkout\/([^/]+)$/))){
        const checkout=state.sumup[match[2]];
        if(checkout.status==='pending'&&state.outcome.sumup!=='pending')checkout.status=state.outcome.sumup;
        return send(200,{data:{checkout_id:match[2],status:checkout.status,payment_failure_reason:checkout.status==='failed'?'card_declined':null,total_amount:checkout.body.total_amount}});
      }
      if(req.method==='POST'&&(match=rest.match(/^\/([^/]+)\/terminate$/))){
        for(const checkout of Object.values(state.sumup))if(checkout.reader===match[1]&&checkout.status==='pending')checkout.status='cancelled';
        return send(202);
      }
    }

    // --- Viva ---
    if(path==='/connect/token'){
      const expected='Basic '+Buffer.from('viva-client:viva-secret').toString('base64');
      if(req.headers.authorization!==expected||body.grant_type!=='client_credentials')return send(400,{error:'invalid_client'});
      return send(200,{access_token:'viva-token',expires_in:3600,token_type:'Bearer'});
    }
    if(path.startsWith('/ecr/v1/')){
      if(req.headers.authorization!=='Bearer viva-token')return send(401,{message:'Unauthorized'});
      if(req.method==='POST'&&path==='/ecr/v1/devices:search')return send(200,[{terminalId:16009999,statusId:1,sourceCode:'Default'}]);
      if(req.method==='POST'&&path==='/ecr/v1/transactions:sale'){
        state.viva[body.sessionId]={status:'pending',body};
        return send(200,{});
      }
      if((match=path.match(/^\/ecr\/v1\/sessions\/([^/]+)$/))){
        const session=state.viva[match[1]];
        if(!session)return send(404,{message:'Session not found'});
        if(req.method==='DELETE'){if(session.status==='pending')session.status='cancelled';return send(200,{});}
        if(session.status==='pending'&&state.outcome.viva!=='pending')session.status=state.outcome.viva;
        if(session.status==='pending')return send(404,{message:'Session not found'});
        if(session.status==='cancelled')return send(200,{success:false,message:'Transaction aborted'});
        return send(200,{success:session.status==='succeeded',message:session.status==='succeeded'?'Transaction successful':'Card declined'});
      }
    }
    send(404,{error:{message:'Unknown mock route '+req.method+' '+path}});
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  const base='http://127.0.0.1:'+server.address().port;
  return {
    base,requests,state,
    outcome:(provider,value)=>{state.outcome[provider]=value;},
    env:{STRIPE_API_URL:base,SUMUP_API_URL:base,VIVA_API_URL:base,VIVA_ACCOUNTS_URL:base},
    stop:()=>new Promise(done=>server.close(done))
  };
}
