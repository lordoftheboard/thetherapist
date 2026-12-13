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

async function uploadCsv(api,account,file){
  if(file.size>5*1024*1024)throw Error('Die CSV-Datei darf höchstens 5 MB groß sein.');
  return api('banking/accounts/'+encodeURIComponent(account.id)+'/import','POST',file.slice(0,file.size,'text/csv'));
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
      const result=await uploadCsv(api,account,file);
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

export function OutstandingCard({items,error,api,onImport}){
  const {data,error:accountsError}=useGet(api,'banking/accounts?only=1');
  const [accountId,setAccountId]=useState('');
  const [busy,setBusy]=useState(false);
  const [importError,setImportError]=useState('');
  const [summary,setSummary]=useState(null);
  const accounts=data?.accounts||[];
  const account=accounts.find(item=>item.id===accountId)||accounts[0];
  const total=items?.reduce((sum,item)=>sum+item.openCents,0)||0;
  async function importFile(event){
    const file=event.target.files?.[0];
    event.target.value='';
    if(!file||!account||busy)return;
    setBusy(true);setSummary(null);setImportError('');
    try{
      const result=await uploadCsv(api,account,file);
      setSummary(result);
      await onImport();
    }catch(cause){setImportError(cause.message);}
    finally{setBusy(false);}
  }
  return <section className="panel outstandingCard" id="ausstaende" aria-label="Offene Rechnungen">
    <div className="panelHead">
      <div className="bankHeading"><span className="metricIcon orange"><Receipt size={21}/></span><div><h2>Offene Rechnungen</h2>{items&&<p><strong className="outstandingTotal">{formatCents(total)}</strong> ausstehend</p>}</div></div>
      <div className="outstandingTools">
        {accounts.length>1&&<label>Praxiskonto<select value={account.id} onChange={event=>setAccountId(event.target.value)} disabled={busy}>
          {accounts.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}
        </select></label>}
        {account?<label className="outline small upload"><Upload size={15}/> CSV hochladen<input type="file" accept=".csv,text/csv,text/plain" aria-label="CSV hochladen" disabled={busy} onChange={importFile}/></label>
          :data&&<a className="outline small" href="#settings">Praxiskonto einrichten</a>}
      </div>
    </div>
    {(importError||accountsError)&&<p role="alert" className="error bankMessage">{importError||accountsError}</p>}
    {summary&&<p className="bankMessage bankImportSummary" role="status">{summary.imported} neu, {summary.duplicates} bereits vorhanden, {summary.invalid} ungültige Zeilen.</p>}
    {error?<p role="alert" className="error bankMessage">{error}</p>:items?.length?<ul>{items.map(item=><li key={item.id}>
      <a href={'#patients/'+item.id+'/zahlungen'}><span><strong>{item.name}</strong><small>{item.openCount} {item.openCount===1?'offene Rechnung':'offene Rechnungen'}</small></span><strong>{formatCents(item.openCents)}</strong><ChevronRight size={17}/></a>
    </li>)}</ul>:<p className="empty">{items?'Keine offenen Rechnungen vorhanden.':'Offene Rechnungen werden geladen …'}</p>}
  </section>;
}

function PaymentAllocations({item}){
  return <>
    {item.allocations.map(allocation=><small className="bankCellSecondary" key={allocation.invoice}>{allocation.invoice} · {formatCents(allocation.cents)}</small>)}
    {item.unallocatedCents>0&&<small className="bankCellSecondary">{formatCents(item.unallocatedCents)} Guthaben</small>}
  </>;
}

export function PatientReceiptSidebar({patientId,receipts,error}){
  return <section className="panel" aria-label="Zahlungseingänge">
    <div className="panelHead"><h2>Zahlungseingänge</h2>
      <a className="outline small" href={'#patients/'+patientId+'/zahlungen'}>Details</a>
    </div>
    {error?<p className="empty" role="status">Zahlungseingänge konnten nicht geladen werden.</p>
      :!receipts?<p className="empty">Zahlungseingänge werden geladen …</p>
      :receipts.length?<ul className="patientSidebarList">
        {receipts.map(item=><li className="patientReceiptRow" key={item.account+':'+item.id}>
          <div className="patientSidebarItem">
            <time dateTime={item.date}>{formatDate(item.date)}</time>
            {item.purpose&&<span>{item.purpose}</span>}
            <PaymentAllocations item={item}/>
          </div>
          <strong className="bankAmount">{formatCents(item.cents,item.currency)}</strong>
        </li>)}
      </ul>:<p className="empty">Keine Zahlungseingänge zugeordnet.</p>}
  </section>;
}

function BookingTable({items}){
  return <div className="tableScroll"><table><thead><tr><th>Datum / Praxiskonto</th><th>Buchung</th><th>Betrag</th><th>Anrechnung</th></tr></thead><tbody>
    {items.map(item=><tr key={item.account+':'+item.id}>
      <td>{formatDate(item.date)}<small className="bankCellSecondary">{item.accountLabel}</small></td>
      <td>{item.name&&<strong className="bankCellSecondary">{item.name}</strong>}{item.purpose||'—'}{item.ibans.length>0&&<small className="bankCellSecondary">{item.ibans.join(', ')}</small>}</td>
      <td className="bankAmount">{formatCents(item.cents,item.currency)}</td>
      <td>{item.allocations.length||item.unallocatedCents>0?<PaymentAllocations item={item}/>:'—'}</td>
    </tr>)}
  </tbody></table></div>;
}

export function PatientPayments({patientId,api,openInvoice,revision}){
  const {data,error}=useGet(api,'banking/patients/'+patientId,revision);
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
        <div className="panelHead"><h2>Zugeordnete Buchungen</h2></div>
        {data.bookings.length?<BookingTable items={data.bookings}/>:<p className="empty">Keine Buchungen zugeordnet.</p>}
      </section>
    </div>}
  </>;
}

export function PaymentReceipts({api,Dialog,patients}){
  const [query,setQuery]=useState('');
  const [purpose,setPurpose]=useState('');
  const [from,setFrom]=useState('');
  const [to,setTo]=useState('');
  const [all,setAll]=useState(false);
  const [offset,setOffset]=useState(0);
  const [revision,setRevision]=useState(0);
  const [accountId,setAccountId]=useState('');
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [mutationError,setMutationError]=useState('');
  const [selected,setSelected]=useState(null);
  const [patientId,setPatientId]=useState('');
  const [marked,setMarked]=useState(new Set());
  const [pendingDeletion,setPendingDeletion]=useState(null);
  const {data:accountData,error:accountError}=useGet(api,'banking/accounts');
  const filters={q:query,purpose,from,to,all:all?'1':'0'};
  const endpoint='banking/receipts?'+new URLSearchParams({...filters,offset});
  const {data,error}=useGet(api,endpoint,revision);
  useEffect(()=>setMarked(new Set()),[endpoint]);
  const keyOf=item=>item.account+':'+item.id;
  const incoming=data?.rows.filter(item=>item.cents>0)||[];
  const toDelete=incoming.filter(item=>marked.has(keyOf(item)));
  const allMarked=incoming.length>0&&toDelete.length===incoming.length;
  function markReceipt(item,checked){
    setMarked(previous=>{
      const next=new Set(previous);
      if(checked)next.add(keyOf(item));
      else next.delete(keyOf(item));
      return next;
    });
  }
  const accounts=accountData?.accounts||[];
  const account=accounts.find(item=>item.id===accountId)||accounts[0];

  async function perform(task,completed){
    if(busy)return;
    setBusy(true);setMutationError('');setNotice('');
    try{
      const message=await task();
      setOffset(0);setRevision(value=>value+1);setNotice(message);completed?.();
    }catch(cause){setMutationError(cause.message);}
    finally{setBusy(false);}
  }
  function update(item,action){
    perform(async()=>{
      await api('banking/receipts/assignment','PUT',{account:item.account,booking:item.id,action,patient:action==='assign'?patientId:undefined});
      return {assign:'Zahlung dem Patienten zugeordnet.',unlink:'Buchung von der Anrechnung ausgeschlossen.',automatic:'Automatische Zuordnung aktiviert.'}[action];
    },()=>setSelected(null));
  }
  return <>
    <div className="pageHead"><div><h1>Zahlungseingänge</h1><p>Buchungen Patienten zuordnen. Auch Vorauszahlungen decken offene Rechnungen, beginnend mit der ältesten.</p></div></div>
    <section className="panel receiptPanel" aria-label="CSV-Import und Zahlungseingänge">
      <div className="receiptFilters">
        {account?<div className="receiptImport">
          <label>Praxiskonto<select value={account.id} onChange={event=>setAccountId(event.target.value)} disabled={busy}>
            {accounts.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}
          </select></label>
          <label className="primary small upload"><Upload size={15}/> CSV hochladen<input type="file" accept=".csv,text/csv,text/plain" aria-label="CSV hochladen" disabled={busy} onChange={event=>{
            const file=event.target.files?.[0];
            event.target.value='';
            if(file)perform(async()=>{
              const result=await uploadCsv(api,account,file);
              return result.imported+' neue Buchungen, '+result.duplicates+' bereits vorhanden, '+result.invalid+' ungültige Zeilen.';
            });
          }}/></label>
        </div>:accountData&&<p>Für den CSV-Import ist ein Praxiskonto erforderlich. <a className="patientLink" href="#settings">Zu den Einstellungen</a></p>}
        <div className="receiptImport">
          <label>Volltextsuche im CSV<input type="search" maxLength={250} value={query} onChange={event=>{setQuery(event.target.value);setOffset(0);}} placeholder="Buchungstext, Name, Referenz …"/></label>
          <label>Buchungsart<select value={all?'all':'incoming'} onChange={event=>{setAll(event.target.value==='all');setOffset(0);}}>
            <option value="incoming">Zahlungseingänge</option><option value="all">Alle CSV-Buchungen</option>
          </select></label>
        </div>
        <div className="receiptImport">
          <label>Datum von<input type="date" value={from} max={to||undefined} onChange={event=>{setFrom(event.target.value);setOffset(0);}}/></label>
          <label>Datum bis<input type="date" value={to} min={from||undefined} onChange={event=>{setTo(event.target.value);setOffset(0);}}/></label>
          <label>Buchungstext<input type="search" maxLength={250} value={purpose} onChange={event=>{setPurpose(event.target.value);setOffset(0);}}/></label>
          <button type="button" className="outline small" disabled={busy||!!(from&&to&&from>to)} onClick={()=>perform(async()=>{
            const result=await api('banking/receipts/automatic','POST',filters);
            return result.checked+' geprüft, '+result.matched+' automatisch zugeordnet, '+result.protected+' manuelle Entscheidungen beibehalten.';
          })}>Automatische Zuordnung</button>
          <button type="button" className="outline small danger" disabled={busy||!toDelete.length} onClick={()=>{
            setMutationError('');setPendingDeletion(toDelete.map(item=>({account:item.account,booking:item.id})));
          }}>Zahlungseingänge löschen{toDelete.length?' ('+toDelete.length+')':''}</button>
        </div>
      </div>
      {(error||accountError||(!selected&&!pendingDeletion&&mutationError))&&<p className="error bankMessage" role="alert">{error||accountError||mutationError}</p>}
      {notice&&<p className="bankMessage bankImportSummary" role="status">{notice}</p>}
      {data?.rows.length?<div className="tableScroll"><table><thead><tr><th><input type="checkbox" aria-label="Alle Zahlungseingänge auf dieser Seite auswählen" checked={allMarked}
        disabled={busy||!incoming.length} onChange={event=>setMarked(event.target.checked?new Set(incoming.map(keyOf)):new Set())}/></th><th>Datum und Konto</th><th>Buchung</th><th>Betrag</th><th>Zuordnung</th><th>Aktionen</th></tr></thead>
        <tbody>{data.rows.map(item=><tr key={keyOf(item)}>
          <td>{item.cents>0&&<input type="checkbox" aria-label={'Zahlung vom '+formatDate(item.date)+' auswählen'+(item.purpose?' · '+item.purpose:'')}
            checked={marked.has(keyOf(item))} disabled={busy} onChange={event=>markReceipt(item,event.target.checked)}/>}</td>
          <td>{formatDate(item.date)}<small className="bankCellSecondary">{item.accountLabel}</small></td>
          <td>{item.name&&<strong className="bankCellSecondary">{item.name}</strong>}{item.purpose||'—'}{item.ibans.length>0&&<small className="bankCellSecondary">{item.ibans.join(', ')}</small>}</td>
          <td className="bankAmount">{formatCents(item.cents,item.currency)}</td>
          <td>{item.patientName?<a className="patientLink" href={'#patients/'+item.patientId}>{item.patientName}</a>:item.override==='unassigned'?'Ausgeschlossen · zählt nicht als Zahlung':'Nicht zugeordnet'}
            <PaymentAllocations item={item}/>
            {item.override==='patient'&&!item.patientId&&<small className="bankCellSecondary">Patient nicht mehr verfügbar</small>}
          </td>
          <td>{item.cents>0&&<div className="therapyEntryActions">
            {item.override!=='unassigned'&&<button type="button" className="outline small" disabled={busy} onClick={()=>{
              setMutationError('');setPatientId(item.patientId||'');setSelected(item);
            }}>Patient zuordnen</button>}
            {item.override!=='unassigned'&&<button type="button" className="outline small" disabled={busy} onClick={()=>update(item,'unlink')}>Von Zahlungen ausschließen</button>}
            {item.override&&<button type="button" className="outline small" disabled={busy} onClick={()=>update(item,'automatic')}>{item.override==='unassigned'?'Wieder berücksichtigen':'Automatisch zuordnen'}</button>}
          </div>}</td>
        </tr>)}</tbody>
      </table></div>:<p className="empty">{data?'Keine passenden Buchungen gefunden.':'Buchungen werden geladen …'}</p>}
      {data?.total>50&&<div className="invoicePdfNavigation receiptPagination">
        <button type="button" className="outline small" disabled={offset===0} onClick={()=>setOffset(value=>Math.max(0,value-50))}>Zurück</button>
        <span>{offset+1}–{Math.min(data.total,offset+50)} von {data.total}</span>
        <button type="button" className="outline small" disabled={offset+50>=data.total} onClick={()=>setOffset(value=>value+50)}>Weiter</button>
      </div>}
    </section>
    {pendingDeletion&&<Dialog title="Zahlungseingänge löschen" onClose={()=>{if(!busy){setPendingDeletion(null);setMutationError('');}}}>
      <p>{pendingDeletion.length===1?'Den ausgewählten Zahlungseingang dauerhaft löschen?':pendingDeletion.length+' ausgewählte Zahlungseingänge dauerhaft löschen?'}</p>
      <p>Zugehörige Zuordnungen werden entfernt und offene Rechnungsbeträge neu berechnet.</p>
      {mutationError&&<p className="error" role="alert">{mutationError}</p>}
      <div className="dialogActions">
        <button type="button" className="outline" disabled={busy} onClick={()=>{setPendingDeletion(null);setMutationError('');}}>Abbrechen</button>
        <button type="button" className="primary dangerFill" disabled={busy} onClick={()=>perform(async()=>{
          const result=await api('banking/receipts','DELETE',{bookings:pendingDeletion});
          return result.deleted===1?'Zahlungseingang gelöscht.':result.deleted+' Zahlungseingänge gelöscht.';
        },()=>{setPendingDeletion(null);setMarked(new Set());})}>Löschen</button>
      </div>
    </Dialog>}
    {selected&&<Dialog title="Zahlung einem Patienten zuordnen" onClose={()=>{if(!busy){setMutationError('');setSelected(null);}}}>
      <p>{formatDate(selected.date)} · {formatCents(selected.cents,selected.currency)}{selected.purpose?' · '+selected.purpose:''}</p>
      <form className="recordForm receiptAssignment" onSubmit={event=>{event.preventDefault();update(selected,'assign');}}>
        <label>Patient<select required value={patientId} disabled={busy} onChange={event=>setPatientId(event.target.value)}>
          <option value="">Patient auswählen</option>
          {patients.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        {mutationError&&<p className="error" role="alert">{mutationError}</p>}
        <div className="dialogActions"><button type="button" className="outline" disabled={busy} onClick={()=>{setMutationError('');setSelected(null);}}>Abbrechen</button><button type="submit" className="primary" disabled={busy||!patientId}>Zuordnung speichern</button></div>
      </form>
    </Dialog>}
  </>;
}
