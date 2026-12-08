import {compareInvoicesDescending,invoiceState,isDraftInvoice,isIssuedInvoice} from '../invoice-units.js';
import React,{useEffect,useState} from 'react';
import {ChevronLeft, ChevronRight, Landmark, Plus, Receipt, Upload} from 'lucide-react';

const bankNames={bawag:'BAWAG P.S.K.',erste:'Erste Bank / George',other:'Andere Bank'};
const blankAccount={label:'',bank:'bawag',iban:''};
export const formatCents=(cents,currency='EUR')=>new Intl.NumberFormat('de-AT',{style:'currency',currency}).format(cents/100);
const formatDate=date=>new Intl.DateTimeFormat('de-AT',{dateStyle:'medium',timeZone:'UTC'}).format(new Date(date+'T12:00:00Z'));

function useGet(api,endpoint,revision){
  const [data,setData]=useState(null), [error,setError]=useState('');
  useEffect(()=>{
    if(!endpoint)return;
    let active=true;
    setError('');
    api(endpoint).then(value=>{if(active)setData(value);}).catch(cause=>{if(active)setError(cause.message);});
    return ()=>{active=false;};
  },[api,endpoint,revision]);
  return {data,setData,error,setError};
}

export function usePatientInvoiceSummary(api,patientId,revision){
  return useGet(api,patientId?'banking/patients/'+patientId+'?summary=1':null,revision);
}

export function invoicePaymentStatus(invoice,payment){
  if(invoice.creditFor)return invoiceState(invoice);
  if(invoice.status!=='Offen'||!payment)return invoice.status;
  if(payment.creditedCents>0)return 'Gutgeschrieben';
  if(payment.openCents===0)return 'Bezahlt';
  return payment.allocatedCents>0?'Teilbezahlt':'Offen';
}

export function PatientBalance({data,error,unbilledUnits}){
  return <section className="patientBalance" aria-label="Abrechnungsübersicht">
    <dl>
      <div><dt>Offener Rechnungsbetrag</dt><dd>{data?formatCents(data.openCents):'—'}</dd></div>
      <div><dt>Noch nicht verrechnete Einheiten</dt><dd>{unbilledUnits}</dd></div>
    </dl>
    {error&&<p role="status">Der offene Rechnungsbetrag konnte nicht geladen werden.</p>}
  </section>;
}

export function BankSettings({api}){
  const {data,setData,error,setError}=useGet(api,'banking/accounts');
  const [draft,setDraft]=useState(null), [busy,setBusy]=useState(false), [summary,setSummary]=useState(null);
  async function perform(task){
    setError('');setSummary(null);setBusy(true);
    try{await task();setData(await api('banking/accounts'));}
    catch(cause){setError(cause.message);}
    finally{setBusy(false);}
  }
  function upload(event,account){
    const file=event.target.files?.[0];
    event.target.value='';
    if(!file)return;
    perform(async()=>{
      if(file.size>5*1024*1024)throw Error('Die CSV-Datei darf höchstens 5 MB groß sein.');
      const result=await api('banking/accounts/'+account.id+'/import','POST',file.slice(0,file.size,'text/csv'));
      setSummary({account:account.label,...result});
    });
  }
  return <section className="panel bankSettings" aria-label="Praxiskonten">
    <div className="panelHead"><div className="bankHeading"><span className="metricIcon blue"><Landmark size={21}/></span><div><h2>Praxiskonten</h2><p>Importiere Kontoauszüge als CSV für den Abgleich mit Patientenrechnungen.</p></div></div>
      <button className="outline small" type="button" disabled={busy} onClick={()=>setDraft({...blankAccount})}><Plus size={16}/> Konto hinzufügen</button>
    </div>
    {error&&<p className="error bankMessage" role="alert">{error}</p>}
    {summary&&<p className="bankMessage bankImportSummary" role="status">{summary.account}: {summary.imported} neu, {summary.duplicates} bereits vorhanden, {summary.invalid} ungültige Zeilen. Insgesamt {summary.assigned} zugeordnete und {summary.unmatched} nicht zugeordnete Buchungen für dieses Konto.</p>}
    {draft&&<form className="recordForm bankAccountForm" onSubmit={event=>{
      event.preventDefault();
      perform(async()=>{await api('banking/accounts','POST',draft);setDraft(null);});
    }}>
      <div className="bankAccountFields">
        <label>Kontoname<input required maxLength={120} value={draft.label} onChange={event=>setDraft({...draft,label:event.target.value})}/></label>
        <label>Bank<select value={draft.bank} onChange={event=>setDraft({...draft,bank:event.target.value})}>{Object.entries(bankNames).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
        <label>IBAN des Praxiskontos<input required autoCapitalize="characters" spellCheck={false} value={draft.iban} onChange={event=>setDraft({...draft,iban:event.target.value})}/></label>
      </div>
      <div className="therapyEntryActions">
        <button className="primary small" disabled={busy}>Konto speichern</button>
        <button className="outline small" type="button" disabled={busy} onClick={()=>setDraft(null)}>Abbrechen</button>
      </div>
    </form>}
    {data?.accounts.length?<ul className="bankAccounts">{data.accounts.map(account=><li key={account.id}>
      <div><h3>{account.label}</h3><span>{bankNames[account.bank]} · {account.iban.replace(/.{4}(?=.)/g,'$& ')}</span></div>
      <div className="therapyEntryActions">
        <button className="outline small" type="button" disabled={busy} onClick={()=>setDraft({...account})}>Bearbeiten</button>
        <label className="primary small upload"><Upload size={15}/> CSV hochladen<input type="file" accept=".csv,text/csv,text/plain" aria-label={'CSV hochladen für '+account.label} disabled={busy} onChange={event=>upload(event,account)}/></label>
      </div>
    </li>)}</ul>:data&&<p className="empty">Keine Praxiskonten hinterlegt.</p>}
    {data?.unmatchedCount>0&&<details className="bankUnmatched">
      <summary>{data.unmatchedCount} Buchungen ohne eindeutige Zuordnung</summary>
      <BookingTable items={data.unmatched}/>
      {data.unmatchedCount>data.unmatched.length&&<p className="empty">Die neuesten {data.unmatched.length} werden angezeigt.</p>}
    </details>}
  </section>;
}

export function OutstandingCard({items,error}){
  const total=items?.reduce((sum,item)=>sum+item.openCents,0)||0;
  return <section className="panel outstandingCard" id="ausstaende" aria-label="Ausstände">
    <div className="panelHead"><div className="bankHeading"><span className="metricIcon orange"><Receipt size={21}/></span><div><h2>Ausstände</h2><p>Offene Beträge aus gestellten Rechnungen</p></div></div>{items&&<strong className="outstandingTotal">{formatCents(total)}</strong>}</div>
    {error?<p role="alert" className="error bankMessage">{error}</p>:items?.length?<ul>{items.map(item=><li key={item.id}>
      <a href={'#patients/'+item.id+'/zahlungen'}><span><strong>{item.name}</strong><small>{item.openCount} {item.openCount===1?'offene Rechnung':'offene Rechnungen'}</small></span><strong>{formatCents(item.openCents)}</strong><ChevronRight size={17}/></a>
    </li>)}</ul>:<p className="empty">{items?'Keine Ausstände vorhanden.':'Ausstände werden geladen …'}</p>}
  </section>;
}

function BookingTable({items,openInvoices=[],assign,busy}){
  return <div className="tableScroll"><table><thead><tr><th>Datum / Praxiskonto</th><th>Buchung</th><th>Betrag</th><th>Rechnungszuordnung</th></tr></thead><tbody>
    {items.map(item=><tr key={item.account+':'+item.id}>
      <td>{formatDate(item.date)}<small className="bankCellSecondary">{item.accountLabel}</small></td>
      <td>{item.name&&<strong className="bankCellSecondary">{item.name}</strong>}{item.purpose||'—'}{item.ibans.length>0&&<small className="bankCellSecondary">{item.ibans.join(', ')}</small>}</td>
      <td className="bankAmount">{formatCents(item.cents,item.currency)}</td>
      <td>{item.allocations.length?item.allocations.map(allocation=><small className="bankCellSecondary" key={allocation.invoice}>{allocation.invoice} · {formatCents(allocation.cents)}</small>):item.beforeInvoice?'Vor Rechnungsdatum':item.unallocatedCents?'Nicht verrechnet':'—'}
        {item.unallocatedCents>0&&item.allocations.length>0&&<small className="bankCellSecondary">{formatCents(item.unallocatedCents)} nicht verrechnet</small>}
        {assign&&item.beforeInvoice&&openInvoices.length>0&&<select className="prepaymentSelect" aria-label="Als Vorauszahlung zuordnen" value="" disabled={busy} onChange={event=>{if(event.target.value)assign(item,event.target.value);}}>
          <option value="">Als Vorauszahlung zuordnen</option>
          {openInvoices.map(invoice=><option key={invoice.id} value={invoice.id}>{invoice.number} · {formatCents(invoice.openCents)} offen</option>)}
        </select>}
        {assign&&item.manualInvoice&&<button className="outline small" type="button" disabled={busy} onClick={()=>assign(item,null)}>Vorauszahlung lösen</button>}
      </td>
    </tr>)}
  </tbody></table></div>;
}

export function PatientPayments({patientId,api,openInvoice,revision}){
  const {data,error,setData}=useGet(api,'banking/patients/'+patientId,revision);
  const [busy,setBusy]=useState(false), [assignmentError,setAssignmentError]=useState('');
  async function assign(item,invoice){
    setBusy(true);setAssignmentError('');
    try{setData(await api('banking/patients/'+patientId+'/prepayments','PUT',{account:item.account,booking:item.id,invoice}));}
    catch(cause){setAssignmentError(cause.message);}
    finally{setBusy(false);}
  }
  const earlier=data?.bookings.filter(item=>item.beforeInvoice).length||0;
  return <>
    <a className="backLink" href={'#patients/'+patientId}><ChevronLeft size={17}/> Zur Patientenakte</a>
    <div className="pageHead"><div><h1>{data?.name||'Zahlungen'}</h1><p>Rechnungen und zugeordnete Buchungen</p></div>{data&&<strong className="outstandingTotal">{formatCents(data.openCents)} offen</strong>}</div>
    {error?<p className="error" role="alert">{error}</p>:!data?<p className="empty">Zahlungen werden geladen …</p>:<div className="paymentDetails">
      <section className="panel" aria-label="Rechnungen">
        <div className="panelHead"><h2>Rechnungen</h2></div>
        {data.invoices.length?<div className="tableScroll"><table><thead><tr><th>Rechnung</th><th>Datum</th><th>Status</th><th>Zahlungsstatus</th><th>Betrag</th><th>Bankzahlungen</th><th>Offen</th></tr></thead><tbody>
          {data.invoices.toSorted(compareInvoicesDescending).map(invoice=><tr key={invoice.id}>
            <td><button className="personLink" onClick={()=>openInvoice(invoice)}>{!isDraftInvoice(invoice)&&((invoice.creditFor?'Gutschrift ':'')+invoice.number+' · ')}{invoice.title}</button></td><td>{isDraftInvoice(invoice)?'—':formatDate(invoice.date)}</td><td>{invoiceState(invoice)}</td><td>{isIssuedInvoice(invoice)&&!invoice.creditFor?invoicePaymentStatus(invoice,invoice):'—'}</td><td>{formatCents(invoice.cents)}</td><td>{formatCents(invoice.allocatedCents)}</td><td>{['Entwurf','Storniert'].includes(invoice.status)?'—':formatCents(invoice.openCents)}</td>
          </tr>)}
        </tbody></table></div>:<p className="empty">Keine Rechnungen vorhanden.</p>}
      </section>
      <section className="panel" aria-label="Zugeordnete Buchungen">
        <div className="panelHead"><div><h2>Zugeordnete Buchungen</h2>{earlier>0&&<p>{earlier===1?'Eine Gutschrift liegt':'Gutschriften liegen'} vor dem Rechnungsdatum. Bei Bedarf kannst du sie als Vorauszahlung zuordnen.</p>}</div></div>
        {assignmentError&&<p className="error bankMessage" role="alert">{assignmentError}</p>}
        {data.bookings.length?<BookingTable items={data.bookings} openInvoices={data.invoices.filter(invoice=>invoice.openCents>0)} assign={assign} busy={busy}/>:<p className="empty">Keine Buchungen zugeordnet.</p>}
      </section>
    </div>}
  </>;
}
