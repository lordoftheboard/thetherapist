import React,{useEffect,useState} from 'react';
import {invoiceDisplayRows,isPastTreatmentDate} from '../tariff-types.js';

const dateLabel=date=>date.split('-').reverse().join('.');
const money=new Intl.NumberFormat('de-AT',{style:'currency',currency:'EUR'});

export function InvoiceDraftEditor({invoice,api,onSaved,onDirty,children}){
  const [rows,setRows]=useState(()=>invoiceDisplayRows(invoice).map(row=>({...row,dates:[...new Set(row.dates)],price:(row.priceCents/100).toFixed(2)})));
  const [footerText,setFooterText]=useState(invoice.footerText||'');
  const [paymentText,setPaymentText]=useState(null);
  const draftLayout='invoices/'+encodeURIComponent(invoice.id)+'/draft-layout';
  const [working,setWorking]=useState(false);
  const [error,setError]=useState('');
  const [enteredDates,setEnteredDates]=useState({});
  const [dateErrors,setDateErrors]=useState({});
  const [confirmedDates,setConfirmedDates]=useState({});
  useEffect(()=>{
    let active=true;
    api(draftLayout).then(({paymentText})=>{
      if(!active)return;
      setPaymentText(paymentText);
      if(paymentText)setFooterText(previous=>[previous,paymentText].filter(Boolean).join('\n\n'));
    }).catch(cause=>{if(active)setError(cause.message);});
    return ()=>{active=false;};
  },[api,draftLayout]);

  const original=invoiceDisplayRows({...invoice,editedRows:null});
  const total=rows.reduce((sum,row)=>sum+Number(row.quantity)*Math.round(Number(row.price)*100),0);

  function change(index,values){
    onDirty();
    setRows(items=>items.map((item,position)=>position===index?{...item,...values}:item));
  }

  function addTreatmentDate(index){
    const date=enteredDates[index];
    if(!confirmedDates[index]||!isPastTreatmentDate(date)){
      setDateErrors(previous=>({...previous,[index]:'Gib einen gültigen Behandlungstag bis einschließlich heute ein und bestätige die Durchführung.'}));
      return;
    }
    const row=rows[index];
    if(!row.dates.includes(date)){
      const addedDates=original[index].dates.includes(date)?row.addedDates||[]:[...(row.addedDates||[]),date];
      change(index,{dates:[...row.dates,date].sort(),addedDates});
    }
    setEnteredDates(previous=>({...previous,[index]:''}));
    setConfirmedDates(previous=>({...previous,[index]:false}));
    setDateErrors(previous=>({...previous,[index]:''}));
  }

  async function submit(event){
    event.preventDefault();
    setWorking(true);
    setError('');
    try{
      const positions=rows.map(({label,dates,quantity,duration,price,addedDates})=>({
        label,dates,addedDates,quantity:Number(quantity),duration:duration===''||duration===null?null:Number(duration),priceCents:Math.round(Number(price)*100)
      }));
      const text=footerText.trim();
      const standardSuffix=paymentText&&(text===paymentText||text.endsWith('\n\n'+paymentText));
      const customPaymentText=!!invoice.customPaymentText||Boolean(paymentText&&!standardSuffix);
      const saved=await api(draftLayout,'POST',{
        revision:invoice.revision,rows:positions,customPaymentText,
        footerText:standardSuffix?text.slice(0,-paymentText.length).trimEnd():text
      });
      await onSaved(saved);
    }catch(cause){setError(cause.message);}
    finally{setWorking(false);}
  }

  return <form className="recordForm invoiceDraftEditor" onSubmit={submit} onChange={onDirty}>
    <div className="invoicePositions"><table>
      <thead><tr><th>Leistung</th><th>Datum</th><th>Dauer (Min.)</th><th>Anzahl</th><th>Einzelpreis (€)</th><th>Betrag</th></tr></thead>
      <tbody>{rows.map((row,index)=><tr key={index}>
        <td>{row.label}</td>
        <td><details className="invoiceDateEditor">
          <summary>{row.dates.length?row.dates.map(dateLabel).join(', '):'Datum wählen'}</summary>
          <div className="invoiceSessionOptions">
        {[...new Set(original[index].dates)].map(date=><label key={date} className="checkbox">
          <input type="checkbox" checked={row.dates.includes(date)} onChange={event=>change(index,{
            dates:event.target.checked?[...row.dates,date]:row.dates.filter(day=>day!==date)
          })}/> {dateLabel(date)}
        </label>)}
        {(row.addedDates||[]).map(date=><div key={date} className="sectionActions">
          <span>{dateLabel(date)} · nachgetragen</span>
          <button type="button" className="outline small" onClick={()=>change(index,{
            dates:row.dates.filter(day=>day!==date),addedDates:row.addedDates.filter(day=>day!==date)
          })}>Entfernen</button>
        </div>)}
        <div className="formGrid">
          <label>Behandlungstag nachtragen<input type="date" value={enteredDates[index]||''}
            onChange={event=>{
              setEnteredDates(previous=>({...previous,[index]:event.target.value}));
              setDateErrors(previous=>({...previous,[index]:''}));
              setConfirmedDates(previous=>({...previous,[index]:false}));
            }}/></label>
          <div className="sectionActions"><button type="button" className="outline small" disabled={working||!enteredDates[index]||!confirmedDates[index]}
            onClick={()=>addTreatmentDate(index)}>Tag hinzufügen</button></div>
        </div>
        {enteredDates[index]&&<label className="checkbox"><input type="checkbox" checked={!!confirmedDates[index]}
          onChange={event=>setConfirmedDates(previous=>({...previous,[index]:event.target.checked}))}/>
          Die Behandlung hat an diesem Tag stattgefunden.
        </label>}
        {dateErrors[index]&&<p role="alert" className="error">{dateErrors[index]}</p>}
          </div>
        </details></td>
        <td><input aria-label={row.label+' · Dauer, Position '+(index+1)} type="number" min="1" max="480" value={row.duration??''}
          onChange={event=>change(index,{duration:event.target.value})}/></td>
        <td><input aria-label={row.label+' · Anzahl, Position '+(index+1)} type="number" min="1" max="999" value={row.quantity} required
          onChange={event=>change(index,{quantity:event.target.value})}/></td>
        <td><input aria-label={row.label+' · Einzelpreis, Position '+(index+1)} type="number" min="0" max="1000000" step="0.01" value={row.price} required
          onChange={event=>change(index,{price:event.target.value})}/></td>
        <td>{money.format(Number(row.quantity)*Math.round(Number(row.price)*100)/100)}</td>
      </tr>)}</tbody>
    </table></div>
    {children}
    <label>Text unter den Positionen<textarea rows={5} maxLength={4000} disabled={paymentText===null} value={footerText} onChange={event=>setFooterText(event.target.value)}/></label>
    <p><strong>Rechnungsbetrag {money.format(total/100)}</strong></p>
    {error&&<p role="alert" className="error">{error}</p>}
    <div className="dialogActions">
      <button type="submit" className="primary" disabled={working||paymentText===null}>Änderungen speichern</button>
    </div>
  </form>;
}
