import React,{useEffect,useRef,useState} from 'react';
import {Copy,Download,KeyRound,Link2,Lock,Mail,Paperclip,Printer} from 'lucide-react';
import {invoiceDownloadIntro,sameEmail} from '../mail-policy.js';
import {invoiceTitle} from '../invoice-units.js';
import {InvoicePreview} from './invoice-preview.jsx';

const sentTime=new Intl.DateTimeFormat('de-AT',{dateStyle:'short',timeStyle:'short',timeZone:'Europe/Berlin'});

// Nachrichtentext passend zu Versandart und Kennwortschutz. Das Kennwort
// selbst steht nie in der Mail, es geht auf einem anderen Weg an den Patienten.
function mailBody({invoice,name,delivery,protect,hasPassword}){
  const what=invoice.creditFor?'Ihre Gutschrift':'Ihre Rechnung';
  const lines=['Guten Tag,','',delivery==='link'?what+' steht unter dem Link am Ende dieser Nachricht zum Herunterladen bereit.':'im Anhang finden Sie '+what+'.'];
  if(protect)lines.push('',hasPassword?'Die PDF-Datei ist mit Ihrem persönlichen Kennwort geschützt, das Sie bereits von uns erhalten haben.':
    'Die PDF-Datei ist mit einem Kennwort geschützt. Das Kennwort erhalten Sie getrennt von dieser Nachricht.');
  return [...lines,'','Mit freundlichen Grüßen',name].join('\n');
}

export function printPasswordSlip({practice,password}){
  const page=window.open('','_blank','width=480,height=360');
  if(!page)return false;
  const escape=text=>String(text).replace(/[&<>"]/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[char]));
  page.document.write('<!doctype html><html lang="de"><meta charset="utf-8"><title>Kennwort für Rechnungen</title><style>body{font:16px system-ui,sans-serif;margin:40px}code{font-size:28px;letter-spacing:.08em}</style>'+
    '<h1 style="font-size:20px">'+escape(practice)+'</h1><p>Kennwort zum Öffnen Ihrer Rechnungen (PDF):</p><p><code>'+escape(password)+'</code></p>'+
    '<p>Bitte bewahren Sie diesen Zettel sorgfältig auf. Das Kennwort gilt für alle Rechnungen, die wir Ihnen geschützt zusenden.</p>');
  page.document.close();page.focus();page.print();
  return true;
}

function PasswordBox({password,practice,note}){
  const [copied,setCopied]=useState(false);
  return <div className="pdfPassword">
    <p><KeyRound size={16}/> Kennwort <code>{password}</code></p>
    {note&&<p>{note}</p>}
    <div className="dialogActions">
      <button type="button" className="outline small" onClick={async()=>{try{await navigator.clipboard.writeText(password);setCopied(true);}catch{setCopied(false);}}}><Copy size={15}/> {copied?'Kopiert':'Kopieren'}</button>
      <button type="button" className="outline small" onClick={()=>printPasswordSlip({practice,password})}><Printer size={15}/> Zettel drucken</button>
    </div>
  </div>;
}

export function MailComposer({api,Dialog,invoice,onClose,onSent}){
  const requestId=useRef(null);
  const title=invoiceTitle(invoice);
  const endpoint='invoices/'+encodeURIComponent(invoice.id)+'/email';
  const [info,setInfo]=useState(null);
  const [form,setForm]=useState(null);
  const [edited,setEdited]=useState(false);
  const [working,setWorking]=useState(false);
  const [error,setError]=useState('');
  const [result,setResult]=useState(null);
  useEffect(()=>{
    let active=true;
    api(endpoint).then(value=>{
      if(!active)return;
      setInfo(value);
      const options={delivery:'attachment',protect:true};
      setForm({recipient:value.recipient,subject:title,...options,body:mailBody({invoice,name:value.name,hasPassword:value.hasPassword,...options})});
    }).catch(cause=>{if(active)setError(cause.message);});
    return ()=>{active=false;};
  },[api,endpoint,invoice,title]);
  const change=(key,value)=>{
    if(key==='body')setEdited(true);
    setForm(previous=>{
      const next={...previous,[key]:value};
      // Ein Anhang ist immer geschützt.
      if(next.delivery==='attachment')next.protect=true;
      // Den Vorschlagstext anpassen, solange er nicht bearbeitet wurde.
      if(!edited&&(key==='delivery'||key==='protect'))next.body=mailBody({invoice,name:info.name,hasPassword:info.hasPassword,delivery:next.delivery,protect:next.protect});
      return next;
    });
  };
  const recipientAllowed=info?.recipients.some(address=>sameEmail(address,form?.recipient));
  if(result)return <Dialog title="Versendet" onClose={()=>onSent(result)}>
    <p role="status">{result.mode==='smtp'?'Die E-Mail wurde an den SMTP-Server übergeben.':'Die Testmail liegt im Mail-Ausgang.'}</p>
    {result.password&&<>
      <p>{result.passwordCreated?'Für diese Patientenakte wurde ein neues Kennwort erzeugt. Gib es bitte auf einem anderen Weg weiter, etwa ausgedruckt, persönlich oder telefonisch, aber nicht per E-Mail.':
        'Die Datei ist mit dem bestehenden Kennwort aus der Patientenakte geschützt.'}</p>
      <PasswordBox password={result.password} practice={info.name}/>
    </>}
    {result.downloadUrl&&<p className="downloadUrl">Testversand: Der Download-Link lautet <a href={result.downloadUrl} target="_blank" rel="noreferrer">{result.downloadUrl}</a></p>}
    <div className="dialogActions"><button type="button" className="primary" onClick={()=>onSent(result)}>Fertig</button></div>
  </Dialog>;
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
        try{
          const sent=await api(endpoint,'POST',{id:requestId.current,mode:info.mode,...form});
          if(sent.password||sent.downloadUrl)setResult(sent);else onSent(sent);
        }
        catch(cause){setError(cause.message);}
        finally{setWorking(false);}
      }}>
        <label>Empfängeradresse<input type="email" autoComplete="email" maxLength={254} required disabled={working} value={form.recipient} onChange={event=>change('recipient',event.target.value)}/></label>
        {!recipientAllowed&&<p>Für diese Adresse ist keine Einwilligung in der Patientenakte hinterlegt.</p>}
        <fieldset className="mailDelivery" disabled={working}>
          <legend>{info.linksAllowed?'Versandart':'Versand'}</legend>
          {info.linksAllowed?<>
            <label><input type="radio" name="delivery" checked={form.delivery==='attachment'} onChange={()=>change('delivery','attachment')}/> <Paperclip size={15}/> PDF mit Kennwort im Anhang</label>
            <label><input type="radio" name="delivery" checked={form.delivery==='link'} disabled={!info.linkAvailable} onChange={()=>change('delivery','link')}/> <Link2 size={15}/> Download-Link ({info.downloadHours} Stunden, höchstens {info.maxDownloads} Abrufe)</label>
            {!info.linkAvailable&&<p>Für Download-Links muss die öffentliche Adresse der Praxis (PUBLIC_URL) eingerichtet sein.</p>}
          </>:<p className="mailDeliveryNote"><Paperclip size={15}/> Die Rechnung wird als PDF angehängt und ist immer mit einem Kennwort geschützt.</p>}
          {form.delivery==='link'&&<label><input type="checkbox" checked={form.protect} onChange={event=>change('protect',event.target.checked)}/> <Lock size={15}/> PDF zusätzlich mit Kennwort schützen</label>}
          {form.protect&&<p>{info.hasPassword?'Es wird das bestehende Kennwort aus der Patientenakte verwendet.':'Beim Versand wird ein Kennwort erzeugt. Du gibst es auf einem anderen Weg als per E-Mail weiter.'}</p>}
        </fieldset>
        <label>Betreff<input maxLength={200} required disabled={working} value={form.subject} onChange={event=>change('subject',event.target.value)}/></label>
        <label>Nachricht<textarea rows={8} maxLength={20000} required disabled={working} value={form.body} onChange={event=>change('body',event.target.value)}/></label>
        <p className="mailAttachment">{form.delivery==='link'?<><Link2 size={15}/> Der Link wird beim Versand unter der Nachricht eingefügt.</>:<><Paperclip size={15}/> {title} (PDF{form.protect?', geschützt':''})</>}</p>
        <div className="dialogActions">
          <button type="button" className="outline" disabled={working} onClick={onClose}>Abbrechen</button>
          <button type="submit" className="primary" disabled={working||!recipientAllowed}><Mail size={16}/> {info.mode==='smtp'?'E-Mail versenden':'Testmail versenden'}</button>
        </div>
      </form>
    </>:!error&&<p role="status">Versandeinstellungen werden geladen …</p>}
  </Dialog>;
}

// Kennwort für geschützte Rechnungs-PDFs in der Patientenakte.
export function PatientPdfPassword({api,patientId,practice}){
  const [password,setPassword]=useState(undefined);
  const [confirming,setConfirming]=useState(false);
  const [error,setError]=useState('');
  const endpoint='patients/'+encodeURIComponent(patientId)+'/pdf-password';
  const load=async(method,body)=>{
    setError('');
    try{setPassword((await api(endpoint,method,body)).password);}catch(cause){setError(cause.message);}
  };
  return <div className="patientPdfPassword">
    {error&&<p role="alert" className="error">{error}</p>}
    {password===undefined?<button type="button" className="textBtn" onClick={()=>load('GET')}><KeyRound size={14}/> Kennwort für Rechnungs-PDFs anzeigen</button>:
      password===null?<p>Noch kein Kennwort vergeben. <button type="button" className="textBtn" onClick={()=>load('POST',{})}>Jetzt erzeugen</button></p>:<>
        <PasswordBox password={password} practice={practice}/>
        {confirming?<p>Ein neues Kennwort ersetzt das bisherige. Später geschützt versandte Rechnungen lassen sich nur noch mit dem neuen öffnen.
          {' '}<button type="button" className="textBtn" onClick={async()=>{setConfirming(false);await load('POST',{renew:true});}}>Neues Kennwort erzeugen</button>
          {' '}<button type="button" className="textBtn" onClick={()=>setConfirming(false)}>Abbrechen</button></p>:
          <button type="button" className="textBtn" onClick={()=>setConfirming(true)}>Neues Kennwort …</button>}
      </>}
  </div>;
}

// Öffentliche Seite zum Herunterladen einer Rechnung. Der Code steht im
// Fragment der Adresse und erreicht den Server nur als Header.
export function PublicDownload({token,Brand}){
  const [info,setInfo]=useState(null);
  const [error,setError]=useState(token?'':'In diesem Link fehlt der Code. Bitte prüfen Sie, ob er vollständig kopiert wurde.');
  const [working,setWorking]=useState(false);
  const [done,setDone]=useState(false);
  const request=method=>fetch('/api/public-download',{method,headers:{'X-Download-Code':token}});
  const failure=async response=>(await response.json().catch(()=>({}))).error||'Der Download ist fehlgeschlagen.';
  useEffect(()=>{
    if(!token)return;
    let active=true;
    request('GET').then(async response=>{
      if(!active)return;
      if(response.ok)setInfo(await response.json());else setError(await failure(response));
    }).catch(()=>{if(active)setError('Der Server ist nicht erreichbar.');});
    return ()=>{active=false;};
  },[token]);
  return <main className="publicQuestionnaire publicDownload">
    <Brand/>
    <section className="panel">
      <h1>Rechnung herunterladen</h1>
      {error&&<p role="alert" className="error">{error}</p>}
      {info&&<>
        {info.practice&&<p>Von <strong>{info.practice}</strong></p>}
        <p><FileName name={info.filename}/></p>
        <p>Gültig bis {sentTime.format(new Date(info.expires))}, noch {info.remaining} {info.remaining===1?'Abruf':'Abrufe'}.</p>
        {info.protected&&<p><Lock size={15}/> Die Datei ist mit Ihrem Kennwort geschützt. Sie haben es getrennt von der E-Mail erhalten.</p>}
        <button type="button" className="primary" disabled={working||info.remaining<1} onClick={async()=>{
          setWorking(true);setError('');
          try{
            const response=await request('POST');
            if(!response.ok){setError(await failure(response));return;}
            const url=URL.createObjectURL(await response.blob());
            const link=Object.assign(document.createElement('a'),{href:url,download:info.filename});
            document.body.append(link);link.click();link.remove();
            setTimeout(()=>URL.revokeObjectURL(url),60000);
            setInfo(previous=>({...previous,remaining:previous.remaining-1}));
            setDone(true);
          }catch{setError('Der Server ist nicht erreichbar.');}
          finally{setWorking(false);}
        }}><Download size={16}/> {working?'Wird geladen …':'PDF herunterladen'}</button>
        {done&&<p role="status">Der Download wurde gestartet.</p>}
      </>}
      {!info&&!error&&<p role="status">Wird geladen …</p>}
    </section>
  </main>;
}
const FileName=({name})=><><Paperclip size={15}/> {name}</>;

const deliveryLabel=message=>(message.delivery==='link'?'Download-Link':'Anhang')+(message.protected?', mit Kennwort':'');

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
  const archivedPdfUrl=selected?'/api/mail/sent/'+encodeURIComponent(selected.id)+'/pdf':null;
  return <>
    <div className="pageHead"><div><h1>Mail-Ausgang</h1><p>Versandte Rechnungen und lokale Testmails</p></div></div>
    <section className="panel" aria-label="Versendete E-Mails">
      {error?<p role="alert" className="error">{error}</p>:!messages?<p role="status" className="empty">E-Mails werden geladen …</p>:messages.length?
        <div className="tableScroll"><table><thead><tr><th>Betreff</th><th>Empfänger</th><th>Versendet am</th><th>Belegnummer</th><th>Versandart</th><th>Zustellung</th></tr></thead>
          <tbody>{messages.map(message=><tr key={message.id}>
            <td><button type="button" className="personLink" onClick={()=>{setDetail(null);setDetailError(null);setSelected(message);}}>{message.subject}</button></td>
            <td>{message.recipient}</td><td>{sentTime.format(new Date(message.sentAt))}</td><td>{message.number}</td><td>{message.mode==='smtp'?'SMTP':'Testmail'}</td><td>{deliveryLabel(message)}</td>
          </tr>)}</tbody>
        </table></div>:<p className="empty">Es wurden noch keine E-Mails versendet.</p>}
    </section>
    {selected&&<Dialog title={selected.subject} onClose={()=>setSelected(null)}>
      <dl className="mailMeta">
        {selected.sender&&<div><dt>Absender</dt><dd>{selected.sender}</dd></div>}
        <div><dt>Empfänger</dt><dd>{selected.recipient}</dd></div>
        <div><dt>Versendet am</dt><dd>{sentTime.format(new Date(selected.sentAt))}</dd></div>
        <div><dt>Zustellung</dt><dd>{deliveryLabel(selected)}</dd></div>
      </dl>
      {detailError?<p role="alert" className="error">{detailError}</p>:detail?<p className="mailBody">{detail.body}{detail.downloadUrl&&<>
        {'\n\n'+invoiceDownloadIntro+' '}<a href={detail.downloadUrl} target="_blank" rel="noopener noreferrer">{detail.downloadUrl}</a>
      </>}</p>:<p role="status">Nachricht wird geladen …</p>}
      {selected.delivery==='link'&&detail&&!detail.downloadUrl&&<p className="hint">Der Link dieser älteren Nachricht wurde nicht archiviert.</p>}
      <div className="dialogActions">
        <button type="button" className="outline" onClick={()=>setAttachment(true)}><Paperclip size={15}/> Archivierte Rechnung anzeigen</button>
        {selected.downloadAvailable?<a className="outline" href={archivedPdfUrl+'?download=1'} download={selected.filename}><Download size={15}/> Versand-PDF herunterladen</a>
          :<p className="hint">Für diese ältere Nachricht ist nur die Archivvorschau verfügbar.</p>}
      </div>
    </Dialog>}
    {selected&&attachment&&<Dialog title={selected.filename} className="invoicePdfDialog" onClose={()=>setAttachment(false)}>
      <InvoicePreview url={archivedPdfUrl}/>
    </Dialog>}
  </>;
}
