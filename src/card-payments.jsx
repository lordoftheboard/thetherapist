// Kartenzahlung am Terminal: Einrichtung unter Einstellungen und Kassieren in
// der Rechnung. Der Server spricht mit Stripe, Viva oder SumUp; die Oberfläche
// fragt nur den Stand ab.
import React,{useEffect,useRef,useState} from 'react';
import {CreditCard, RefreshCw} from 'lucide-react';
import {formatCents} from './banking.jsx';

const statusText={starting:'Wird gestartet',pending:'Am Terminal',succeeded:'Bezahlt',failed:'Fehlgeschlagen',cancelled:'Abgebrochen'};
const running=payment=>payment&&['starting','pending'].includes(payment.status);
const dateTime=value=>new Intl.DateTimeFormat('de-AT',{dateStyle:'short',timeStyle:'short'}).format(value);

export function CardPaymentSettings({api,onSaved}){
  const [data,setData]=useState(null), [form,setForm]=useState({provider:'',config:{}});
  const [readers,setReaders]=useState(null), [busy,setBusy]=useState(false), [error,setError]=useState(''), [message,setMessage]=useState('');
  useEffect(()=>{
    api('card-payments/settings').then(value=>{setData(value);setForm({provider:value.provider,config:value.config||{}});}).catch(cause=>setError(cause.message));
  },[api]);
  const provider=data?.providers.find(item=>item.id===form.provider);
  const sameProvider=data&&form.provider===data.provider;
  const change=(name,value)=>{setMessage('');setForm(previous=>({...previous,config:{...previous.config,[name]:value}}));};
  async function perform(task){
    setBusy(true);setError('');setMessage('');
    try{await task();}catch(cause){setError(cause.message);}finally{setBusy(false);}
  }
  const loadReaders=()=>perform(async()=>{
    const list=await api('card-payments/readers','POST',form);
    setReaders(list);
    if(!list.length)setMessage('Im Konto ist noch kein Terminal registriert.');
    else if(!form.config.reader)change('reader',list[0].id);
  });
  const save=event=>{
    event.preventDefault();
    perform(async()=>{
      const value=await api('card-payments/settings','PUT',form);
      setData(value);setForm({provider:value.provider,config:value.config||{}});
      setMessage(value.provider?'Kartenzahlung gespeichert.':'Kartenzahlung ausgeschaltet.');
      onSaved?.();
    });
  };
  const field=item=>{
    const value=form.config[item.name]||'';
    if(item.reader){
      const options=readers||[];
      return <div key={item.name} className="cardReaderField">
        <label>{item.label}
          {options.length?<select required value={value} onChange={event=>change(item.name,event.target.value)}>
            {!options.some(reader=>reader.id===value)&&value&&<option value={value}>{value}</option>}
            {options.map(reader=><option key={reader.id} value={reader.id}>{reader.label||reader.id}{reader.online?'':' (offline)'}</option>)}
          </select>:<input required value={value} spellCheck={false} placeholder="Über „Terminals laden“ auswählen" onChange={event=>change(item.name,event.target.value)}/>}
        </label>
        <button type="button" className="outline small" disabled={busy} onClick={loadReaders}><RefreshCw size={15}/> Terminals laden</button>
      </div>;
    }
    if(item.options)return <label key={item.name}>{item.label}<select required={item.required} value={value||item.options[0][0]} onChange={event=>change(item.name,event.target.value)}>
      {item.options.map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>;
    return <label key={item.name}>{item.label}<input type={item.secret?'password':'text'} autoComplete="off" spellCheck={false} value={value}
      required={item.required&&!(item.secret&&sameProvider&&data.hasSecret)}
      placeholder={item.secret&&sameProvider&&data.hasSecret?'gespeichert, leer lassen zum Behalten':''}
      onChange={event=>change(item.name,event.target.value)}/></label>;
  };
  // Auswahlfelder ohne Änderung tragen ihren ersten Wert.
  useEffect(()=>{
    if(!provider)return;
    for(const item of provider.fields)if(item.options&&!form.config[item.name])change(item.name,item.options[0][0]);
  },[form.provider]);
  return <section className="panel cardPaymentSettings" aria-label="Kartenzahlung">
    <div className="panelHead"><div className="bankHeading"><span className="metricIcon mint"><CreditCard size={21}/></span><div><h2>Kartenzahlung</h2>
      <p>Kassiere offene Rechnungen direkt am Kartenterminal. Praxisraum sendet den Betrag an das Terminal und markiert die Rechnung nach erfolgreicher Zahlung als bezahlt.</p></div></div>
    </div>
    {error&&<p className="error bankMessage" role="alert">{error}</p>}
    {message&&<p className="bankMessage" role="status">{message}</p>}
    {data&&<form className="recordForm" onSubmit={save}>
      <label>Anbieter<select value={form.provider} onChange={event=>{setReaders(null);setMessage('');
        setForm({provider:event.target.value,config:event.target.value===data.provider?data.config:{}});}}>
        <option value="">Keine Kartenzahlung</option>
        {data.providers.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}
      </select></label>
      {provider?.fields.map(field)}
      {form.provider==='viva'&&<p className="hint">Die Kassen-ID kennzeichnet Praxisraum gegenüber Viva. Die Anbindung an Viva ist noch nicht mit einem echten Terminal erprobt.</p>}
      <div className="therapyEntryActions"><button className="primary small" disabled={busy}>Speichern</button></div>
    </form>}
  </section>;
}

// Kassieren in der Rechnungsansicht.
export function CardPayment({api,invoice,configured,payable,onPaid}){
  const [payments,setPayments]=useState(null), [error,setError]=useState(''), [warning,setWarning]=useState(''), [busy,setBusy]=useState(false);
  const active=payments?.find(running);
  const paidHandled=useRef(new Set());
  useEffect(()=>{
    api('invoices/'+invoice.id+'/card-payments').then(setPayments).catch(cause=>setError(cause.message));
  },[api,invoice.id]);
  const replace=payment=>setPayments(previous=>[payment,...(previous||[]).filter(item=>item.id!==payment.id)]);
  // Stand alle zwei Sekunden abfragen, solange eine Zahlung läuft.
  useEffect(()=>{
    if(!active)return;
    let stop=false;
    const timer=setInterval(async()=>{
      try{
        const payment=await api('card-payments/'+active.id);
        if(stop)return;
        setWarning(payment.warning||'');
        replace(payment);
      }catch(cause){if(!stop)setWarning(cause.message);}
    },2000);
    return ()=>{stop=true;clearInterval(timer);};
  },[active?.id]);
  useEffect(()=>{
    const paid=payments?.find(item=>item.status==='succeeded'&&!paidHandled.current.has(item.id));
    if(!paid)return;
    paidHandled.current.add(paid.id);
    if(Date.now()-(paid.finished||0)<60000)onPaid?.(paid);
  },[payments]);
  async function start(){
    setBusy(true);setError('');setWarning('');
    try{replace(await api('invoices/'+invoice.id+'/card-payment','POST',{}));}
    catch(cause){
      setError(cause.message);
      if(cause.result?.payment)replace(cause.result.payment);
      api('invoices/'+invoice.id+'/card-payments').then(setPayments).catch(()=>{});
    }finally{setBusy(false);}
  }
  async function cancel(){
    setBusy(true);setError('');
    try{replace(await api('card-payments/'+active.id,'DELETE'));}catch(cause){setError(cause.message);}finally{setBusy(false);}
  }
  if(!payments||(!configured&&!payments.length))return null;
  const last=payments[0];
  return <section className="cardPayment" aria-label="Kartenzahlung">
    {active?<div className="cardPaymentActive" role="status">
      <span className="cardPaymentPulse" aria-hidden="true"><CreditCard size={20}/></span>
      <div><b>{formatCents(active.cents)} am Terminal ({active.label})</b>
        <p>{active.status==='starting'?'Die Zahlung wird an das Terminal gesendet …':'Bitte die Karte an das Terminal halten oder einstecken.'}</p>
        {warning&&<p className="error">{warning}</p>}</div>
      <button type="button" className="outline small" disabled={busy} onClick={cancel}>Abbrechen</button>
    </div>:<>
      {last&&last.status!=='succeeded'&&<p className={last.status==='failed'?'error':'hint'} role="status">
        Letzter Versuch {dateTime(last.created)}: {statusText[last.status]}{last.message?' – '+last.message:''}</p>}
      {configured&&payable&&<button type="button" className="primary" disabled={busy} onClick={start}><CreditCard size={16}/> Mit Karte kassieren ({configured.label})</button>}
    </>}
    {error&&<p className="error" role="alert">{error}</p>}
    {payments.some(item=>item.status==='succeeded')&&<ul className="cardPaymentList">
      {payments.filter(item=>item.status==='succeeded').map(item=><li key={item.id}>Mit Karte bezahlt am {dateTime(item.finished||item.created)} · {formatCents(item.cents)} · {item.label}</li>)}
    </ul>}
  </section>;
}
