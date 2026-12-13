import {isDraftInvoice} from '../invoice-units.js';
import React,{useEffect,useState} from 'react';
import {therapyTypes} from '../tariff-types.js';
import {formatCents} from './banking.jsx';

const rules={
  all:'Alle unverrechneten Leistungen',
  monthly:'Einmal monatlich',
  five:'5 Einheiten gemeinsam',
  ten:'10 Einheiten gemeinsam',
  amount:'Ab einem Eurobetrag'
};

export function BillingScheduleSettings({api}){
  const [form,setForm]=useState(null);
  const [saving,setSaving]=useState(false);
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');
  useEffect(()=>{
    let active=true;
    api('billing/schedule').then(rule=>{
      if(active)setForm({mode:rule.mode,amount:rule.thresholdCents?rule.thresholdCents/100:''});
    }).catch(cause=>{if(active)setError(cause.message);});
    return ()=>{active=false;};
  },[api]);
  const change=(key,value)=>{setMessage('');setError('');setForm(old=>({...old,[key]:value}));};
  return <section className="panel integration">
    <h2>Abrechnungsrhythmus</h2>
    {form&&<form className="recordForm" onSubmit={async event=>{
      event.preventDefault();
      setSaving(true);setError('');setMessage('');
      try{
        await api('billing/schedule','POST',form);
        setMessage('Abrechnungsrhythmus gespeichert.');
      }catch(cause){setError(cause.message);}
      finally{setSaving(false);}
    }}>
      <label>Anzeige unverrechneter Leistungen<select disabled={saving} value={form.mode} onChange={event=>change('mode',event.target.value)}>
        {Object.entries(rules).map(([key,label])=><option key={key} value={key}>{label}</option>)}
      </select></label>
      {form.mode==='amount'&&<label>Mindestbetrag in Euro<input type="number" min="0.01" max="1000000" step="0.01" required disabled={saving} value={form.amount}
        onChange={event=>change('amount',event.target.value)}/></label>}
      {form.mode==='monthly'&&<p>Die Liste zeigt Patienten mit unverrechneten Behandlungen aus abgeschlossenen Kalendermonaten.</p>}
      {['five','ten'].includes(form.mode)&&<p>Für die Anzeige zählt der nächste geplante Termin mit. Die Rechnungsauswahl enthält die bereits erfolgten Behandlungen.</p>}
      <div className="sectionActions"><button className="primary" disabled={saving}>Abrechnungsrhythmus speichern</button></div>
    </form>}
    {error&&<p className="error" role="alert">{error}</p>}
    {message&&<p role="status">{message}</p>}
  </section>;
}

export function UnbilledServices({api,revision,createInvoice,openInvoice}){
  const [data,setData]=useState(null);
  const [error,setError]=useState('');
  useEffect(()=>{
    let active=true;
    const load=()=>api('billing/unbilled').then(result=>{
      if(active){setData(result);setError('');}
    }).catch(cause=>{if(active)setError(cause.message);});
    load();
    const timer=setInterval(load,60000);
    return ()=>{active=false;clearInterval(timer);};
  },[api,revision]);
  return <section className="panel unbilledServices" aria-label="Nicht verrechnete Leistungen">
    <div className="panelHead"><div>
      <h2>Nicht verrechnete Leistungen {data&&<span className="count">{data.rows.length}</span>}</h2>
      {data&&data.rule.mode!=='all'&&<p>{data.rule.mode==='amount'?'Ab '+formatCents(data.rule.thresholdCents):rules[data.rule.mode]}</p>}
    </div></div>
    {error?<p role="alert" className="error">{error}</p>:!data?<p className="empty" role="status">Leistungen werden geladen …</p>:data.rows.length?
      <ul className="unbilledPatientList">{data.rows.map(item=>{
        const drafts=revision.invoices.filter(invoice=>invoice.patient===item.id&&isDraftInvoice(invoice)
          &&invoice.sessionIds?.some(id=>item.sessionIds.includes(id)));
        const reserved=new Set(drafts.flatMap(invoice=>invoice.sessionIds));
        const available=item.sessionIds.filter(id=>!reserved.has(id));
        return <li key={item.id}>
        <div>
          <a className="patientLink" href={'#patients/'+item.id}>{item.name}</a>
          <ul className="unbilledTypes">{item.groups.map(group=><li key={group.therapy+'-'+group.duration}>{group.count} × {therapyTypes[group.therapy]||group.therapy} · {group.duration?group.duration+' Min.':'Dauer fehlt'}</li>)}</ul>
          {item.next&&<small>Mit dem nächsten Termin am {item.next.date.split('-').reverse().join('.')} um {item.next.time} Uhr wird die Anzahl erreicht.</small>}
          {item.missingRates>0&&<small>{item.missingRates===1?'Für eine Einheit fehlt ein Tarif.':'Für '+item.missingRates+' Einheiten fehlen Tarife.'}</small>}
          {item.totalCents>0&&<small>{item.missingRates?'Bewertete Leistungen ':'Betrag '}{formatCents(item.totalCents)}</small>}
        </div>
        <div className="sectionActions">
          {drafts.map((invoice,index)=><button key={invoice.id} type="button" className="outline small" onClick={()=>openInvoice(invoice)}>
            {drafts.length>1?'Entwurf '+(index+1)+' öffnen':'Entwurf öffnen'}
          </button>)}
          {!!available.length&&<button type="button" className="outline small" onClick={()=>createInvoice({...item,sessionIds:available})}>Rechnung erstellen</button>}
        </div>
      </li>;})}</ul>:<p className="empty">Keine Leistungen für den eingestellten Abrechnungsrhythmus.</p>}
  </section>;
}
