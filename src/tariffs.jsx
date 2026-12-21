import React,{useEffect,useState} from 'react';
import {tariffTherapyTypes,houseVisitType,houseVisitLabel,invoicePositions} from '../tariff-types.js';
import {formatCents} from './banking.jsx';

const rateTypes={...tariffTherapyTypes,[houseVisitType]:houseVisitLabel};
const dateLabel=date=>date.split('-').reverse().join('.');

export function TariffSettings({api,today,onSaved}){
  const defaults={therapy:'physio',duration:30,starts:today,amount:''};
  const [form,setForm]=useState(defaults);
  const [rates,setRates]=useState(null);
  const [error,setError]=useState('');
  const [saving,setSaving]=useState(false);
  useEffect(()=>{api('billing/rates').then(setRates).catch(cause=>setError(cause.message));},[api]);
  const change=(key,value)=>setForm(previous=>({...previous,[key]:value}));
  return <>
    <div className="pageHead"><div><h1>Tarifverwaltung</h1><p>Für die Rechnung gilt der Tarif am Tag der Behandlung.</p></div></div>
    <section className="panel tariffPanel">
      <h2>{form.id?'Tarif bearbeiten':'Neuer Tarif'}</h2>
      <form className="recordForm" onSubmit={async event=>{
        event.preventDefault();
        setError('');
        setSaving(true);
        try{
          const saved=await api('billing/rates','POST',form);
          setRates(previous=>[saved,...(previous||[]).filter(rate=>rate.id!==saved.id)].sort((a,b)=>b.starts.localeCompare(a.starts)||a.therapy.localeCompare(b.therapy)||a.duration-b.duration));
          setForm(defaults);
          await onSaved();
        }catch(cause){setError(cause.message);}
        finally{setSaving(false);}
      }}>
        <div className="formGrid">
          <label>Leistung<select value={form.therapy} onChange={event=>change('therapy',event.target.value)}>{Object.entries(rateTypes).filter(([key])=>key!=='neuropsychology'||form.therapy===key).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
          {form.therapy!==houseVisitType&&<label>Dauer (Min.)<input type="number" min="1" max="480" required value={form.duration} onChange={event=>change('duration',event.target.value)}/></label>}
          <label>Gültig ab<input type="date" required value={form.starts} onChange={event=>change('starts',event.target.value)}/></label>
          <label>Preis (€)<input type="number" min="0.01" max="100000" step="0.01" required value={form.amount} onChange={event=>change('amount',event.target.value)}/></label>
        </div>
        {error&&<p className="error" role="alert">{error}</p>}
        <div className="sectionActions">
          <button type="submit" className="primary" disabled={saving}>Tarif speichern</button>
          {form.id&&<button type="button" className="outline" disabled={saving} onClick={()=>{setForm(defaults);setError('');}}>Abbrechen</button>}
        </div>
      </form>
    </section>
    <section className="panel tariffPanel">
      <h2>Tarife</h2>
      <div className="tableWrap"><table><thead><tr><th>Leistung</th><th>Dauer</th><th>Gültig ab</th><th>Preis</th><th aria-label="Aktionen"/></tr></thead>
        <tbody>{rates?.map(rate=><tr key={rate.id}><td>{rateTypes[rate.therapy]}</td><td>{rate.duration?rate.duration+' min':'–'}</td><td>{dateLabel(rate.starts)}</td><td>{formatCents(rate.cents)}</td><td><button className="outline small" disabled={saving} onClick={()=>{setForm({...rate,duration:rate.duration||30,amount:rate.cents/100});setError('');}}>Bearbeiten</button></td></tr>)}</tbody>
      </table></div>
    </section>
  </>;
}

export function InvoicePositionTable({positions,mode,editedRows}){
  const rows=editedRows?JSON.parse(editedRows):invoicePositions(positions||[],mode);
  if(!rows.length)return null;
  return <div className="invoicePositions"><table>
    <thead><tr><th>Leistung</th><th>Datum</th><th>Dauer</th><th>Anzahl</th><th>Einzelpreis</th><th>Betrag</th></tr></thead>
    <tbody>{rows.map((row,index)=><tr key={index}><td>{row.label}</td><td>{row.dates.map(dateLabel).join(', ')}</td><td>{row.duration?row.duration+' min':'–'}</td><td>{row.quantity}</td><td>{formatCents(row.priceCents)}</td><td>{formatCents(row.totalCents)}</td></tr>)}</tbody>
  </table></div>;
}

export function InvoiceDraftNotes({positions=[],prescription,sessionIds=[],findings,prescriptions,editedRows}){
  const ids=new Set(prescription?[prescription]:findings.filter(item=>item.prescription&&sessionIds.includes(item.id)).map(item=>item.prescription));
  const treatmentDates=prescription&&editedRows
    ?JSON.parse(editedRows).flatMap(row=>row.dates)
    :positions.flatMap(item=>item.treatmentDates?JSON.parse(item.treatmentDates):[]);
  const dates=[...new Set(treatmentDates)].sort().map(dateLabel);
  return <>
    {dates.length>0&&<p>Behandlungen am {new Intl.ListFormat('de-AT').format(dates)}</p>}
    {prescriptions.filter(entry=>ids.has(entry.id)&&(entry.date||entry.doctor)).map(entry=><p key={entry.id}>
      Überweisung{entry.date?' vom '+dateLabel(entry.date):''}{entry.doctor?' · '+entry.doctor:''}
    </p>)}
  </>;
}

export function InvoiceQuote({api,invoice,patient,sessionIds,prescription,mode,findings,prescriptions}){
  const [result,setResult]=useState({});
  const selection=JSON.stringify(sessionIds);
  const key=JSON.stringify([invoice,patient,selection,prescription]);
  useEffect(()=>{
    if(!patient||(!prescription&&selection==='[]'))return;
    let active=true;
    api('billing/quote','POST',{invoice,patient,sessionIds:JSON.parse(selection),prescription}).then(
      quote=>{if(active)setResult({key,quote});},
      cause=>{if(active)setResult({key,error:cause.message});}
    );
    return ()=>{active=false;};
  },[api,invoice,key,patient,prescription,selection]);
  if(!patient||(!prescription&&!sessionIds.length))return null;
  if(result.key!==key)return <p role="status">Rechnungsbetrag wird berechnet …</p>;
  if(result.error)return <p role="alert" className="error">{result.error}</p>;
  return <section aria-label="Rechnungspositionen">
    <InvoicePositionTable positions={result.quote.positions} mode={mode}/>
    <InvoiceDraftNotes positions={result.quote.positions} prescription={prescription} sessionIds={sessionIds} findings={findings} prescriptions={prescriptions}/>
    <p><strong>Rechnungsbetrag {formatCents(result.quote.totalCents)}</strong></p>
  </section>;
}
