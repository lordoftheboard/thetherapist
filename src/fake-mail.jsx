import React,{useEffect,useRef,useState} from 'react';
import {Mail,Paperclip} from 'lucide-react';
import {sameEmail} from '../mail-policy.js';
import {invoiceTitle} from '../invoice-units.js';
import {InvoicePreview} from './invoice-preview.jsx';

const sentTime=new Intl.DateTimeFormat('de-AT',{dateStyle:'short',timeStyle:'short',timeZone:'Europe/Berlin'});

export function MailComposer({api,Dialog,invoice,onClose,onSent}){
  const requestId=useRef(null);
  const title=invoiceTitle(invoice);
  const endpoint='invoices/'+encodeURIComponent(invoice.id)+'/email';
  const [info,setInfo]=useState(null);
  const [form,setForm]=useState(null);
  const [working,setWorking]=useState(false);
  const [error,setError]=useState('');
  useEffect(()=>{
    let active=true;
    api(endpoint).then(value=>{
      if(!active)return;
      setInfo(value);
      setForm({recipient:value.recipient,subject:title,
        body:'Guten Tag,\n\nim Anhang finden Sie '+(invoice.creditFor?'Ihre Gutschrift':'Ihre Rechnung')+'.\n\nMit freundlichen Grüßen\n'+value.name});
    }).catch(cause=>{if(active)setError(cause.message);});
    return ()=>{active=false;};
  },[api,endpoint,invoice.creditFor,title]);
  const change=(key,value)=>setForm(previous=>({...previous,[key]:value}));
  const recipientAllowed=info?.recipients.some(address=>sameEmail(address,form?.recipient));
  return <Dialog title="Per E-Mail versenden" onClose={()=>{if(!working)onClose();}}>
    {error&&<p role="alert" className="error">{error}</p>}
    {info?.reason?<><p role="alert">{info.reason}</p><div className="dialogActions"><button type="button" className="outline" onClick={onClose}>Schließen</button></div></>:form?<>
      <p>{info.mode==='test'?'Testversand in den lokalen Mail-Ausgang.':'Versand über den eingerichteten SMTP-Zugang.'}</p>
      <p>Absender <strong>{info.sender}</strong></p>
      <form className="recordForm mailCompose" onSubmit={async event=>{
        event.preventDefault();
        if(working||!recipientAllowed)return;
        setWorking(true);setError('');
        requestId.current??=crypto.randomUUID();
        try{onSent(await api(endpoint,'POST',{id:requestId.current,mode:info.mode,...form}));}
        catch(cause){setError(cause.message);}
        finally{setWorking(false);}
      }}>
        <label>Empfängeradresse<input type="email" autoComplete="email" maxLength={254} required disabled={working} value={form.recipient} onChange={event=>change('recipient',event.target.value)}/></label>
        {!recipientAllowed&&<p>Für diese Adresse ist keine Einwilligung in der Patientenakte hinterlegt.</p>}
        <label>Betreff<input maxLength={200} required disabled={working} value={form.subject} onChange={event=>change('subject',event.target.value)}/></label>
        <label>Nachricht<textarea rows={8} maxLength={20000} required disabled={working} value={form.body} onChange={event=>change('body',event.target.value)}/></label>
        <p className="mailAttachment"><Paperclip size={15}/> {title} (PDF)</p>
        <div className="dialogActions">
          <button type="button" className="outline" disabled={working} onClick={onClose}>Abbrechen</button>
          <button type="submit" className="primary" disabled={working||!recipientAllowed}><Mail size={16}/> {info.mode==='smtp'?'E-Mail versenden':'Testmail versenden'}</button>
        </div>
      </form>
    </>:!error&&<p role="status">Versandeinstellungen werden geladen …</p>}
  </Dialog>;
}

export function SentMail({api,Dialog}){
  const [messages,setMessages]=useState(null);
  const [selected,setSelected]=useState(null);
  const [attachment,setAttachment]=useState(false);
  const [detail,setDetail]=useState(null);
  const [error,setError]=useState(null);
  const [detailError,setDetailError]=useState(null);
  useEffect(()=>{
    let active=true;
    api('mail/sent').then(value=>{if(active)setMessages(value);}).catch(cause=>{if(active)setError(cause.message);});
    return ()=>{active=false;};
  },[api]);
  useEffect(()=>{
    if(!selected)return;
    let active=true;
    api('mail/sent/'+encodeURIComponent(selected.id)).then(value=>{if(active)setDetail(value);}).catch(cause=>{if(active)setDetailError(cause.message);});
    return ()=>{active=false;};
  },[api,selected]);
  return <>
    <div className="pageHead"><div><h1>Mail-Ausgang</h1><p>Versandte Rechnungen und lokale Testmails</p></div></div>
    <section className="panel" aria-label="Versendete E-Mails">
      {error?<p role="alert" className="error">{error}</p>:!messages?<p role="status" className="empty">E-Mails werden geladen …</p>:messages.length?
        <div className="tableScroll"><table><thead><tr><th>Betreff</th><th>Empfänger</th><th>Versendet am</th><th>Belegnummer</th><th>Versandart</th></tr></thead>
          <tbody>{messages.map(message=><tr key={message.id}>
            <td><button type="button" className="personLink" onClick={()=>{setDetail(null);setDetailError(null);setSelected(message);}}>{message.subject}</button></td>
            <td>{message.recipient}</td><td>{sentTime.format(new Date(message.sentAt))}</td><td>{message.number}</td><td>{message.mode==='smtp'?'SMTP':'Testmail'}</td>
          </tr>)}</tbody>
        </table></div>:<p className="empty">Es wurden noch keine E-Mails versendet.</p>}
    </section>
    {selected&&<Dialog title={selected.subject} onClose={()=>setSelected(null)}>
      <dl className="mailMeta">
        {selected.sender&&<div><dt>Absender</dt><dd>{selected.sender}</dd></div>}
        <div><dt>Empfänger</dt><dd>{selected.recipient}</dd></div>
        <div><dt>Versendet am</dt><dd>{sentTime.format(new Date(selected.sentAt))}</dd></div>
      </dl>
      {detailError?<p role="alert" className="error">{detailError}</p>:detail?<p className="mailBody">{detail.body}</p>:<p role="status">Nachricht wird geladen …</p>}
      <div className="dialogActions">
        <button type="button" className="outline" onClick={()=>setAttachment(true)}><Paperclip size={15}/> PDF-Anhang anzeigen</button>
      </div>
    </Dialog>}
    {selected&&attachment&&<Dialog title={selected.filename} className="invoicePdfDialog" onClose={()=>setAttachment(false)}>
      <InvoicePreview url={'/api/mail/sent/'+encodeURIComponent(selected.id)+'/pdf'}/>
    </Dialog>}
  </>;
}
