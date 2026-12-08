import React,{useEffect,useState} from 'react';

function readImage(file){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result);
    reader.onerror=()=>reject(new Error('Die Bilddatei konnte nicht gelesen werden.'));
    reader.readAsDataURL(file);
  });
}

export function InvoiceSettings({api}){
  const [form,setForm]=useState(null);
  const [signature,setSignature]=useState(undefined);
  const [revision,setRevision]=useState(0);
  const [working,setWorking]=useState(false);
  const [error,setError]=useState('');
  const [saved,setSaved]=useState(false);
  useEffect(()=>{
    api('invoice-settings').then(setForm).catch(cause=>setError(cause.message));
  },[api]);
  const change=(key,value)=>{setForm(previous=>({...previous,[key]:value}));setSaved(false);};
  const image=signature===undefined&&form?.hasSignature?'/api/invoice-settings/signature?v='+revision:signature;
  return <section className="panel integration">
    <h2>Rechnungseinstellungen</h2>
    {error&&<p className="error" role="alert">{error}</p>}
    {form&&<form className="recordForm invoiceSettings" onSubmit={async event=>{
      event.preventDefault();
      setWorking(true);setError('');setSaved(false);
      try{
        const result=await api('invoice-settings','POST',{...form,signature});
        setForm(result);setSignature(undefined);setRevision(value=>value+1);setSaved(true);
      }catch(cause){setError(cause.message);}
      finally{setWorking(false);}
    }}>
      <label>Name des Therapeuten<input required maxLength={150} value={form.name} onChange={event=>change('name',event.target.value)}/></label>
      <label>IBAN für Überweisungen<input placeholder="AT…" autoCapitalize="characters" spellCheck={false} value={form.iban} onChange={event=>change('iban',event.target.value)}/></label>
      <label>Grußformel<textarea rows={2} maxLength={500} value={form.greeting} onChange={event=>change('greeting',event.target.value)}/></label>
      <label>Eingescannte Unterschrift<input type="file" accept="image/png,image/jpeg,image/webp" disabled={working} onChange={async event=>{
        const file=event.target.files[0];
        event.target.value='';
        if(!file)return;
        setError('');setSaved(false);
        if(file.size>4*1024*1024){setError('Die Unterschrift darf höchstens 4 MB groß sein.');return;}
        setWorking(true);
        try{setSignature(await readImage(file));}
        catch(cause){setError(cause.message);}
        finally{setWorking(false);}
      }}/></label>
      {image&&<div className="invoiceSignature">
        <img src={image} alt="Eingescannte Unterschrift"/>
        <button type="button" className="outline small" disabled={working} onClick={()=>{setSignature(null);setSaved(false);}}>Unterschrift entfernen</button>
      </div>}
      <div className="sectionActions"><button className="primary" disabled={working}>Rechnungseinstellungen speichern</button></div>
      {saved&&<p role="status">Rechnungseinstellungen gespeichert.</p>}
    </form>}
  </section>;
}
