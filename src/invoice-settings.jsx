import React,{useEffect,useState} from 'react';
import {SignaturePad} from './signature-pad.jsx';

function signatureImage(strokes){
  const canvas=document.createElement('canvas');
  canvas.width=600;
  canvas.height=170;
  const context=canvas.getContext('2d');
  context.strokeStyle='#262137';
  context.lineWidth=2.2;
  context.lineCap='round';
  context.lineJoin='round';
  for(const stroke of strokes){
    if(stroke.length<2)continue;
    context.beginPath();
    context.moveTo(4+stroke[0].x*592,4+stroke[0].y*162);
    for(const point of stroke.slice(1))context.lineTo(4+point.x*592,4+point.y*162);
    context.stroke();
  }
  return canvas.toDataURL('image/png');
}

function readImage(file){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result);
    reader.onerror=()=>reject(new Error('Die Bilddatei konnte nicht gelesen werden.'));
    reader.readAsDataURL(file);
  });
}

export function InvoiceSettings({api,onSaved}){
  const [form,setForm]=useState(null);
  const [assets,setAssets]=useState({});
  const [drawingSignature,setDrawingSignature]=useState(false);
  const [strokes,setStrokes]=useState([]);
  const [revision,setRevision]=useState(0);
  const [working,setWorking]=useState(false);
  const [error,setError]=useState('');
  const [saved,setSaved]=useState(false);
  useEffect(()=>{
    api('invoice-settings').then(setForm).catch(cause=>setError(cause.message));
  },[api]);
  const change=(key,value)=>{setForm(previous=>({...previous,[key]:value}));setSaved(false);};
  function assetField(key,label,maxMb,stored){
    const image=assets[key]===undefined&&stored?'/api/invoice-settings/'+key+'?v='+revision:assets[key];
    return <React.Fragment key={key}>
      <label>{label}<input type="file" accept="image/png,image/jpeg,image/webp" disabled={working} onChange={async event=>{
        const file=event.target.files?.[0];
        event.target.value='';
        if(!file)return;
        setError('');setSaved(false);
        if(file.size>maxMb*1024*1024){setError(label+' darf höchstens '+maxMb+' MB groß sein.');return;}
        setWorking(true);
        try{
          const source=await readImage(file);
          setAssets(previous=>({...previous,[key]:source}));
          if(key==='signature'){
            setDrawingSignature(false);
            setStrokes([]);
          }
        }catch(cause){setError(cause.message);}
        finally{setWorking(false);}
      }}/></label>
      {image&&<div className="invoiceSignature">
        <img src={image} alt={label}/>
        <button type="button" className="outline small" disabled={working} onClick={()=>{setAssets(previous=>({...previous,[key]:null}));setSaved(false);}}>{key==='signature'?'Unterschrift entfernen':label+' entfernen'}</button>
      </div>}
    </React.Fragment>;
  }
  return <section className="panel integration">
    <h2>Rechnungseinstellungen</h2>
    {error&&<p className="error" role="alert">{error}</p>}
    {form&&<form className="recordForm invoiceSettings" onSubmit={async event=>{
      event.preventDefault();
      setWorking(true);setError('');setSaved(false);
      try{
        const result=await api('invoice-settings','POST',{...form,...assets});
        setForm(result);setAssets({});setRevision(value=>value+1);setSaved(true);onSaved?.(result);
      }catch(cause){setError(cause.message);}
      finally{setWorking(false);}
    }}>
      <label>Praxisname<input required maxLength={150} value={form.practiceName} onChange={event=>change('practiceName',event.target.value)}/></label>
      <label>Name des Therapeuten<input required maxLength={150} value={form.name} onChange={event=>change('name',event.target.value)}/></label>
      <label>Anschrift des Therapeuten<textarea rows={3} maxLength={350} value={form.therapistAddress} onChange={event=>change('therapistAddress',event.target.value)}/></label>
      <label>Praxisanschrift<textarea rows={3} maxLength={350} value={form.practiceAddress} onChange={event=>change('practiceAddress',event.target.value)}/></label>
      <label>E-Mail-Adresse der Praxis<input type="email" autoComplete="email" maxLength={254} value={form.email} onChange={event=>change('email',event.target.value)}/></label>
      <label>IBAN für Überweisungen<input placeholder="AT…" autoCapitalize="characters" spellCheck={false} value={form.iban} onChange={event=>change('iban',event.target.value)}/></label>
      <label>Kontoinhaber<input maxLength={70} placeholder={form.name} value={form.accountHolder||''} onChange={event=>change('accountHolder',event.target.value)}/>
        <small className="hint">Für den QR-Code zur Überweisung. Leer lassen, wenn das Konto auf den Namen des Therapeuten läuft. Banken prüfen den Empfängernamen.</small></label>
      <label>Zahlungsziel (Tage)<input type="number" min="0" max="365" step="1" required value={form.paymentDueDays??14}
        onChange={event=>change('paymentDueDays',event.target.value===''?'':Number(event.target.value))}/></label>
      <label>Grußformel<textarea rows={2} maxLength={500} value={form.greeting} onChange={event=>change('greeting',event.target.value)}/></label>
      <fieldset className="invoiceSignatureOptions">
        <legend>Unterschrift auf Rechnungen</legend>
        {assetField('signature','Unterschrift hochladen',4,form.hasSignature)}
        {drawingSignature?<div className="invoiceSignatureDrawing">
          <p className="hint">Mit Maus, Stift oder Finger unterschreiben.</p>
          <SignaturePad strokes={strokes} onChange={setStrokes} disabled={working}/>
          <div className="sectionActions">
            <button type="button" className="outline small" disabled={working||!strokes.some(stroke=>stroke.length>1)} onClick={()=>{
              const signature=signatureImage(strokes);
              setAssets(previous=>({...previous,signature}));
              setSaved(false);
              setDrawingSignature(false);
              setStrokes([]);
            }}>Unterschrift übernehmen</button>
            <button type="button" className="outline small" disabled={working} onClick={()=>{setDrawingSignature(false);setStrokes([]);}}>Abbrechen</button>
          </div>
        </div>:<button type="button" className="outline small" disabled={working} onClick={()=>setDrawingSignature(true)}>Direkt unterschreiben</button>}
      </fieldset>
      {assetField('logo','Praxislogo',1,form.hasLogo)}
      <div className="sectionActions"><button className="primary" disabled={working}>Rechnungseinstellungen speichern</button></div>
      {saved&&<p role="status">Rechnungseinstellungen gespeichert.</p>}
    </form>}
    <InvoiceNumbering api={api}/>
  </section>;
}

// Startnummer für Rechnungen im laufenden Jahr, z. B. beim Umstieg aus einem
// anderen Programm. Ist die Nummer schon vergeben, gilt die nächste freie.
function InvoiceNumbering({api}){
  const [state,setState]=useState(null), [value,setValue]=useState(''), [working,setWorking]=useState(false);
  const [error,setError]=useState(''), [message,setMessage]=useState('');
  useEffect(()=>{
    api('invoice-numbering').then(result=>{setState(result);setValue(String(result.next));}).catch(cause=>setError(cause.message));
  },[api]);
  if(!state&&!error)return null;
  return <form className="recordForm invoiceNumbering" aria-label="Rechnungsnummern" onSubmit={async event=>{
    event.preventDefault();
    setWorking(true);setError('');setMessage('');
    try{
      const result=await api('invoice-numbering','PUT',{next:Number(value)});
      setState(result);setValue(String(result.next));
      setMessage(result.adjusted
        ?'Diese Nummer ist bereits vergeben. Die nächste Rechnung bekommt die nächste freie Nummer '+result.nextNumber+'.'
        :'Gespeichert. Die nächste Rechnung bekommt die Nummer '+result.nextNumber+'.');
    }catch(cause){setError(cause.message);}
    finally{setWorking(false);}
  }}>
    <h3>Rechnungsnummern</h3>
    {state&&<p className="hint">Rechnungsnummern laufen je Kalenderjahr fortlaufend (RE-{state.year}-0001, RE-{state.year}-0002 …). Wenn du von einem anderen Programm umsteigst, trag hier die nächste Nummer für {state.year} ein. Ist sie schon vergeben, beginnt Praxisraum mit der nächsten freien.
      {state.lastIssued?' Zuletzt in Praxisraum vergeben: '+state.lastIssued+'.':''}</p>}
    {error&&<p className="error" role="alert">{error}</p>}
    {state&&<>
      <label>Nächste Rechnungsnummer {state.year}<input type="number" inputMode="numeric" min={1} max={999999} step={1} required value={value}
        onChange={event=>{setValue(event.target.value);setMessage('');}}/></label>
      <p className="hint">Nächste Rechnung: <b>RE-{state.year}-{String(Math.max(1,Math.trunc(Number(value))||1)).padStart(4,'0')}</b></p>
      <div className="sectionActions"><button className="outline" disabled={working||String(state.next)===value}>Startnummer speichern</button></div>
      {message&&<p role="status">{message}</p>}
    </>}
  </form>;
}
