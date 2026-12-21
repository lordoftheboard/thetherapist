import React,{useState} from 'react';
import {ClipboardPlus,FileText} from 'lucide-react';
import {prescriptionService,prescriptionTypes,selectablePrescriptionTypes} from '../prescription-types.js';

function prescriptionLabel(entry){
  return prescriptionTypes[entry.therapy]+' · '+entry.units+' × '+entry.duration+' min'+(entry.houseVisit?' · Hausbesuch':'');
}

export function PrescriptionPanel({api,Dialog,patientId,prescriptions,documentation,now,onSaved}){
  const [editor,setEditor]=useState(null);
  const [deleting,setDeleting]=useState(null);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const path='patients/'+encodeURIComponent(patientId)+'/prescriptions';
  const byId=new Map(prescriptions.map(entry=>[entry.id,entry]));
  const totals=new Map();
  for(const item of documentation){
    if(item.kind!=='session'||item.planned||!item.prescription||!item.duration||item.date+' '+(item.time||'')>now)continue;
    const entry=byId.get(item.prescription);
    if(!entry?.date||item.date<entry.date)continue;
    const service=prescriptionService(entry.services,item.therapy,item.prescriptionService);
    if(!service)continue;
    const key=entry.id+':'+service.therapy;
    const total=totals.get(key)||{count:0,minutes:0};
    total.count++;
    total.minutes+=item.duration;
    totals.set(key,total);
  }

  function changeService(index,key,value){
    setEditor(previous=>({...previous,services:previous.services.map((service,i)=>i===index?{...service,[key]:value}:service)}));
  }

  function addService(){
    const therapy=selectablePrescriptionTypes.find(type=>!editor.services.some(service=>service.therapy===type));
    if(therapy)setEditor({...editor,services:[...editor.services,{therapy,units:10,duration:60,houseVisit:false}]});
  }

  async function submit(event){
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    const file=form.get('file');
    form.delete('file');
    if(file?.name)form.set('name',file.name);
    form.set('services',JSON.stringify(editor.services));
    setSaving(true);
    setError('');
    try{
      const endpoint=editor.id?path+'/'+encodeURIComponent(editor.id):path;
      const body=file?.name?new Blob([file],{type:'application/octet-stream'}):undefined;
      await api(endpoint+'?'+new URLSearchParams(form),'POST',body);
      setEditor(null);
      await onSaved();
    }catch(cause){setError(cause.message);}
    finally{setSaving(false);}
  }

  async function remove(){
    setSaving(true);
    setError('');
    try{
      await api(path+'/'+encodeURIComponent(deleting.id),'DELETE');
      setDeleting(null);
      await onSaved();
    }catch(cause){setError(cause.message);}
    finally{setSaving(false);}
  }

  return <section className="panel" aria-label="Verordnungen">
    <div className="panelHead patientSidebarHead"><h2>Verordnungen</h2>
      <button type="button" className="outline small" onClick={()=>{setError('');setEditor({services:[{therapy:'physio',units:10,duration:60,houseVisit:false}]});}}><ClipboardPlus size={16}/> Verordnung erfassen</button>
    </div>
    {!prescriptions.length&&<p className="empty">Keine Verordnungen erfasst.</p>}
    {error&&!editor&&!deleting&&<p className="error" role="alert">{error}</p>}
        {!!prescriptions.length&&<div className="relatedRows prescriptionList">{prescriptions.map((entry,index)=><article key={entry.id}>
        <strong>Verordnung {prescriptions.length-index}</strong>
        <small>{entry.date?'Verordnet am '+entry.date.split('-').reverse().join('.'):'Verordnungsdatum fehlt'}{entry.doctor?' · '+entry.doctor:''}</small>
        {entry.services.map(service=>{
          const target=service.units*service.duration;
          const {minutes=0,count=0}=totals.get(entry.id+':'+service.therapy)||{};
          const difference=target-minutes;
          return <div key={service.therapy} className="prescriptionService">
            <strong>{prescriptionLabel(service)}</strong>
            <progress value={Math.min(minutes,target)} max={target} aria-label={'Dauer erfüllt: '+minutes+' von '+target+' Minuten'}/>
            <small>{minutes} von {target} min · {count} {count===1?'Behandlung':'Behandlungen'}</small>
            <small>{difference>0?difference+' min offen':difference===0?'Erfüllt':'Erfüllt · '+(-difference)+' min darüber'}</small>
          </div>;
        })}
        <div className="sectionActions">
        {entry.document&&<a className="outline small" href={'/api/documents/'+encodeURIComponent(entry.document)} target="_blank" rel="noreferrer"><FileText size={15}/> Original öffnen</a>}
          <button type="button" className="outline small" onClick={()=>{setError('');setEditor(entry);}}>Bearbeiten</button>
          <button type="button" className="outline small danger" onClick={()=>{setError('');setDeleting(entry);}}>Löschen</button>
        </div>
      </article>)}</div>}
    {editor&&<Dialog title={editor.id?'Verordnung bearbeiten':'Verordnung erfassen'} onClose={()=>{if(!saving)setEditor(null);}}>
      <form className="recordForm" onSubmit={submit}>
        <label>Verordnungsdatum<input name="date" type="date" defaultValue={editor.date||''} required/></label>
        <label>Verordnende Ärztin / verordnender Arzt<input name="doctor" defaultValue={editor.doctor||''} maxLength={150} required/></label>
        {editor.services.map((service,index)=><fieldset key={index} className="invoiceSessionOptions">
          <legend>Leistung {index+1}</legend>
          <label>Leistungsart<select value={service.therapy} onChange={event=>changeService(index,'therapy',event.target.value)}>
            {Object.entries(prescriptionTypes).filter(([key])=>selectablePrescriptionTypes.includes(key)||service.therapy===key).map(([key,label])=><option key={key} value={key}
              disabled={editor.services.some((other,i)=>i!==index&&other.therapy===key)}>{label}</option>)}
          </select></label>
          <div className="formGrid">
            <label>Anzahl<input type="number" value={service.units} onChange={event=>changeService(index,'units',Number(event.target.value)||'')} min="1" max="999" required/></label>
            <label>Dauer je Einheit (Min.)<input type="number" value={service.duration} onChange={event=>changeService(index,'duration',Number(event.target.value)||'')} min="1" max="480" required/></label>
          </div>
          <label className="checkbox"><input type="checkbox" checked={service.houseVisit} onChange={event=>changeService(index,'houseVisit',event.target.checked)}/> Hausbesuch</label>
          {editor.services.length>1&&<div><button type="button" className="outline small" onClick={()=>setEditor({...editor,services:editor.services.filter((_,i)=>i!==index)})}>Leistung entfernen</button></div>}
        </fieldset>)}
        {selectablePrescriptionTypes.some(type=>!editor.services.some(service=>service.therapy===type))&&<div><button type="button" className="outline small" onClick={addService}>Leistung hinzufügen</button></div>}
        <label>{editor.id?'Neues PDF oder Foto (optional)':'Verordnung als PDF oder Foto'}
          <input name="file" type="file" accept="application/pdf,image/*" required={!editor.id}/>
        </label>
        {error&&<p className="error" role="alert">{error}</p>}
        <div className="dialogActions"><button type="submit" className="primary" disabled={saving}>Verordnung speichern</button></div>
      </form>
    </Dialog>}
    {deleting&&<Dialog title="Verordnung löschen?" onClose={()=>{if(!saving)setDeleting(null);}}>
      <p>Die Zuordnungen zu Behandlungen werden aufgehoben. Die Behandlungen und die Originaldatei unter Dokumente bleiben erhalten.</p>
      {error&&<p className="error" role="alert">{error}</p>}
      <div className="dialogActions">
        <button type="button" className="outline" disabled={saving} onClick={()=>setDeleting(null)}>Abbrechen</button>
        <button type="button" className="primary dangerFill" disabled={saving} onClick={remove}>Verordnung löschen</button>
      </div>
    </Dialog>}
  </section>;
}
