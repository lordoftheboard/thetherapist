import {profileFields,isProfileQuestion,questionnaireDate} from '../questionnaire-profile.js';
import React,{useEffect,useRef,useState} from 'react';
import {ArrowDown,ArrowUp,Copy,Link2,Plus,Trash2,Upload} from 'lucide-react';

const questionTypes={text:'Freitext',single:'Eine Antwort möglich',multiple:'Mehrere Antworten möglich',image:'Stellen auf Bildern markieren'};
const imageUrl=image=>image.data||(image.id==='body-reference'?'/questionnaire/body-reference.png':'/api/questionnaire-images/'+image.id);
const timeLabel=timestamp=>new Intl.DateTimeFormat('de-DE',{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/Berlin'}).format(timestamp);

function Feedback({error,message}){
  return <>{error&&<p role="alert" className="error">{error}</p>}{message&&<p role="status" className="questionnaireMessage">{message}</p>}</>;
}

async function prepareImage(file){
  if(file.size>15*1024*1024)throw Error('Das Ausgangsbild darf höchstens 15 MB groß sein.');
  const bitmap=await createImageBitmap(file).catch(()=>{throw Error('Das Bild konnte nicht gelesen werden. Bitte JPEG, PNG oder WebP wählen.');});
  try{
    const canvas=document.createElement('canvas');
    const scale=Math.min(1,1000/Math.max(bitmap.width,bitmap.height));
    canvas.width=Math.max(1,Math.round(bitmap.width*scale));
    canvas.height=Math.max(1,Math.round(bitmap.height*scale));
    const context=canvas.getContext('2d');
    context.fillStyle='white';
    context.fillRect(0,0,canvas.width,canvas.height);
    context.drawImage(bitmap,0,0,canvas.width,canvas.height);
    return {id:crypto.randomUUID(),label:file.name.slice(0,120),data:canvas.toDataURL('image/jpeg',.76)};
  }finally{bitmap.close();}
}

export function QuestionnaireBuilder({api}){
  const [form,setForm]=useState(null), [expanded,setExpanded]=useState(null), [error,setError]=useState(''), [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false), [preview,setPreview]=useState(false);
  useEffect(()=>{
    let active=true;
    api('questionnaire-template').then(value=>{if(active)setForm(value);}).catch(cause=>{if(active)setError(cause.message);});
    return ()=>{active=false;};
  },[api]);
  function changeQuestion(id,update){
    setForm(previous=>({...previous,questions:previous.questions.map(question=>question.id===id?update(question):question)}));
    setMessage('');
  }
  function changeType(id,type){
    changeQuestion(id,question=>({...question,type,options:question.options||['',''],images:question.images||[]}));
  }
  function move(index,offset){
    setForm(previous=>{
      const questions=[...previous.questions];
      [questions[index],questions[index+offset]]=[questions[index+offset],questions[index]];
      return {...previous,questions};
    });
    setMessage('');
  }
  async function addImages(event,id){
    const files=[...event.target.files];
    event.target.value='';
    if(!files.length)return;
    const question=form.questions.find(item=>item.id===id);
    if((question.images?.length||0)+files.length>8){setError('Pro Frage sind bis zu acht Bilder möglich.');return;}
    setBusy(true);setError('');setMessage('');
    try{
      const images=[];
      for(const file of files)images.push(await prepareImage(file));
      changeQuestion(id,item=>({...item,images:[...(item.images||[]),...images]}));
    }catch(cause){setError(cause.message);}finally{setBusy(false);}
  }
  async function save(){
    setBusy(true);setError('');setMessage('');
    try{setForm(await api('questionnaire-template','PUT',form));setMessage('Fragebogen gespeichert.');}
    catch(cause){setError(cause.message);}
    finally{setBusy(false);}
  }
  function addQuestion(){
    const question={id:crypto.randomUUID(),label:'',type:'text'};
    setForm(previous=>({...previous,questions:[...previous.questions,question]}));
    setExpanded(question.id);setMessage('');
  }
  return <div className="questionnaireWorkspace">
    <div className="pageHead"><div><h1>Anamnese-Fragebogen</h1><p>Vorlage für die Patienten deiner Praxis</p></div></div>
    <Feedback error={error} message={message}/>
    {!form?<p className="empty">{error?'':'Vorlage wird geladen …'}</p>:<>
      <section className="panel questionnaireSettings">
        <fieldset disabled={busy} className="recordForm">
          <label>Titel<input maxLength={160} value={form.title} onChange={event=>{setForm({...form,title:event.target.value});setMessage('');}}/></label>
          <label>Einleitung<textarea rows={2} maxLength={1500} value={form.introduction} onChange={event=>{setForm({...form,introduction:event.target.value});setMessage('');}}/></label>
        </fieldset>
        <div className="questionnaireToolbar">
          <button type="button" className="outline" aria-expanded={preview} onClick={()=>setPreview(!preview)}>{preview?'Vorschau schließen':'Vorschau'}</button>
          <button type="button" className="primary" disabled={busy} onClick={save}>Vorlage speichern</button>
        </div>
      </section>
      {preview?<section className="panel questionnaireSettings"><h2>{form.title}</h2><QuestionnaireForm template={form} preview/></section>:<section className="panel">
        <div className="panelHead"><div><h2>Weitere Fragen <span className="count">{form.questions.length}</span></h2><p>Persönliche Angaben stehen automatisch als Pflichtfelder am Anfang.</p></div><button className="outline" type="button" disabled={busy||form.questions.length>=100} onClick={addQuestion}><Plus size={16}/> Frage hinzufügen</button></div>
        <ol className="definitionList">{form.questions.map((question,index)=><li key={question.id}>
          <div className="definitionRow">
            <button type="button" className="definitionToggle" aria-expanded={expanded===question.id} onClick={()=>setExpanded(expanded===question.id?null:question.id)}>
              <span>{index+1}.</span><strong>{question.label||'Neue Frage'}</strong><small>{questionTypes[question.type]}</small>
            </button>
            <div className="definitionTools">
              <button type="button" className="iconBtn" aria-label="Frage nach oben verschieben" disabled={busy||index===0} onClick={()=>move(index,-1)}><ArrowUp size={16}/></button>
              <button type="button" className="iconBtn" aria-label="Frage nach unten verschieben" disabled={busy||index===form.questions.length-1} onClick={()=>move(index,1)}><ArrowDown size={16}/></button>
              <button type="button" className="iconBtn danger" aria-label="Frage aus der Vorlage entfernen" disabled={busy} onClick={()=>{setForm({...form,questions:form.questions.filter(item=>item.id!==question.id)});setMessage('');}}><Trash2 size={16}/></button>
            </div>
          </div>
          {expanded===question.id&&<fieldset disabled={busy} className="recordForm definitionEditor">
            <label>Fragetext<input maxLength={500} value={question.label} onChange={event=>changeQuestion(question.id,item=>({...item,label:event.target.value}))}/></label>
            <label>Fragetyp<select value={question.type} onChange={event=>changeType(question.id,event.target.value)}>{Object.entries(questionTypes).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
            <label className="checkbox"><input type="checkbox" checked={!!question.required} onChange={event=>changeQuestion(question.id,item=>({...item,required:event.target.checked}))}/> Pflichtfrage</label>
            {['single','multiple'].includes(question.type)&&<label>Antwortmöglichkeiten (eine pro Zeile)<textarea rows={4} value={(question.options||[]).join('\n')} onChange={event=>changeQuestion(question.id,item=>({...item,options:event.target.value.split('\n')}))}/></label>}
            {question.type==='image'&&<>
              <div className="definitionImages">{(question.images||[]).map((image,imageIndex)=><div className="definitionImage" key={image.id+imageIndex}>
                <img src={imageUrl(image)} alt=""/>
                <label>Bildbeschreibung<input value={image.label} maxLength={120} onChange={event=>changeQuestion(question.id,item=>({...item,images:item.images.map((current,index)=>index===imageIndex?{...current,label:event.target.value}:current)}))}/></label>
                <button className="iconBtn danger" type="button" aria-label="Bild entfernen" onClick={()=>changeQuestion(question.id,item=>({...item,images:item.images.filter((_,index)=>index!==imageIndex)}))}><Trash2 size={16}/></button>
              </div>)}</div>
              <label className="outline upload"><Upload size={16}/> Bilder hinzufügen<input type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={event=>addImages(event,question.id)}/></label>
            </>}
          </fieldset>}
        </li>)}</ol>
      </section>}
    </>}
  </div>;
}

function MarkableImage({image,points,onAdd,onUndo,readOnly}){
  const displayed=<><img src={imageUrl(image)} alt={image.label}/>{points.map((point,index)=><span className="bodyMarker" key={index} style={{left:point.x*100+'%',top:point.y*100+'%'}} aria-hidden="true"/>)}</>;
  return <figure className={'markableFigure'+(image.id==='body-reference'?' bodyReference':'')}>
    <div className="markableViewport">{readOnly?<div className="markableImage">{displayed}</div>:<button className="markableImage" type="button" aria-label={image.label+' markieren'} onClick={event=>{
      const rect=event.currentTarget.getBoundingClientRect();
      if(!rect.width||!rect.height)return;
      const clamp=value=>Math.min(1,Math.max(0,value));
      onAdd(event.detail===0?{image:image.id,x:.5,y:.5}:{image:image.id,x:clamp((event.clientX-rect.left)/rect.width),y:clamp((event.clientY-rect.top)/rect.height)});
    }}>{displayed}</button>}</div>
    <figcaption>{image.label}{points.length>0&&<span> · {points.length} {points.length===1?'Markierung':'Markierungen'}</span>}</figcaption>
    {!readOnly&&points.length>0&&<button type="button" className="outline small" onClick={onUndo}>Letzte Markierung entfernen</button>}
  </figure>;
}

function SignaturePad({strokes,onChange,disabled=false,readOnly=false}){
  const pointer=useRef(null);
  function point(event){
    const bounds=event.currentTarget.getBoundingClientRect();
    const clamp=value=>Math.min(1,Math.max(0,value));
    return {x:clamp((event.clientX-bounds.left)/bounds.width),y:clamp((event.clientY-bounds.top)/bounds.height)};
  }
  function finish(event){
    if(pointer.current===event.pointerId)pointer.current=null;
  }
  return <div className="signaturePad">
    <svg className="signatureSurface" viewBox="0 0 600 170" preserveAspectRatio="none" role="img" aria-label="Unterschriftsfeld"
      onPointerDown={event=>{
        if(readOnly||disabled||event.button!==0||pointer.current!==null||strokes.length>=60||strokes.reduce((size,stroke)=>size+stroke.length,0)>=4000)return;
        pointer.current=event.pointerId;
        event.currentTarget.setPointerCapture(event.pointerId);
        const first=point(event);
        onChange(previous=>[...previous,[first]]);
      }}
      onPointerMove={event=>{
        if(readOnly||disabled||pointer.current!==event.pointerId)return;
        const next=point(event);
        onChange(previous=>{
          const stroke=previous.at(-1),last=stroke?.at(-1);
          if(!last||Math.hypot(next.x-last.x,next.y-last.y)<.002||previous.reduce((size,line)=>size+line.length,0)>=4000)return previous;
          return [...previous.slice(0,-1),[...stroke,next]];
        });
      }}
      onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}>
      {strokes.map((stroke,index)=><polyline key={index} points={stroke.map(({x,y})=>x*600+','+y*170).join(' ')}
        fill="none" stroke="#262137" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>)}
    </svg>
    {!readOnly&&<button type="button" className="outline small" disabled={disabled||!strokes.length} onClick={()=>{pointer.current=null;onChange([]);}}>Unterschrift löschen</button>}
  </div>;
}

function QuestionnaireForm({template,onSubmit,preview=false}){
  const [answers,setAnswers]=useState(()=>template.initialAnswers||{}), [signature,setSignature]=useState([]), [busy,setBusy]=useState(false), [error,setError]=useState('');
  function change(id,value){setAnswers(previous=>({...previous,[id]:value}));}
  async function submit(event){
    event.preventDefault();
    if(busy||preview)return;
    if(!signature.some(stroke=>stroke.some(point=>Math.hypot(point.x-stroke[0].x,point.y-stroke[0].y)>.006))){
      setError('Bitte unterschreibe den Fragebogen.');
      return;
    }
    setBusy(true);setError('');
    try{await onSubmit(answers,signature);}catch(cause){setError(cause.message);}finally{setBusy(false);}
  }
  return <form className="questionnaireForm" onSubmit={submit}>
    {template.introduction&&<p>{template.introduction}</p>}
    <fieldset disabled={busy} className="questionnaireQuestions">
      <fieldset className="questionnaireQuestion">
        <legend>Persönliche Angaben <span>(Pflichtfelder)</span></legend>
        <div className="formGrid recordForm">
          {profileFields.map(field=><label key={field.id}>{field.label}
            <input type={field.input} autoComplete={field.autoComplete} required
              maxLength={field.input==='date'?undefined:field.maxLength} max={field.input==='date'?questionnaireDate():undefined}
              value={answers[field.id]||''} onChange={event=>change(field.id,event.target.value)}/>
          </label>)}
        </div>
      </fieldset>
    {template.questions.filter(question=>!isProfileQuestion(question)).map(question=>{
      const value=Object.hasOwn(answers,question.id)?answers[question.id]:undefined;
      return <fieldset key={question.id} className="questionnaireQuestion">
        <legend>{question.label||'Neue Frage'}{question.required&&<span> (Pflichtfeld)</span>}</legend>
        {question.type==='text'&&<textarea aria-label={question.label||'Antwort'} required={question.required} rows={2} maxLength={8000} value={value||''} onChange={event=>change(question.id,event.target.value)}/>}
        {['single','multiple'].includes(question.type)&&<div className="questionOptions">{(question.options||[]).filter(Boolean).map((option,index)=><label key={option+index}>
          <input type={question.type==='single'?'radio':'checkbox'} name={question.id} checked={question.type==='single'?value===option:(value||[]).includes(option)}
            onChange={event=>change(question.id,question.type==='single'?option:event.target.checked?[...(value||[]),option]:(value||[]).filter(item=>item!==option))}/>
          {option}
        </label>)}{question.type==='single'&&!question.required&&value&&<button className="outline small" type="button" onClick={()=>change(question.id,'')}>Auswahl zurücksetzen</button>}</div>}
        {question.type==='image'&&<div className="questionImages">{(question.images||[]).map(image=><MarkableImage key={image.id} image={image} points={(value||[]).filter(point=>point.image===image.id)}
          onAdd={point=>{if((value||[]).length<100)change(question.id,[...(value||[]),point]);}}
          onUndo={()=>{const marks=[...(value||[])];const index=marks.findLastIndex(point=>point.image===image.id);if(index>=0){marks.splice(index,1);change(question.id,marks);}}}/>)}</div>}
      </fieldset>;
    })}
    </fieldset>
    <fieldset className="questionnaireQuestion">
      <legend>Unterschrift <span>(Pflichtfeld)</span></legend>
      <p className="signatureHint">Unterschreibe mit der Maus oder direkt auf dem Touchscreen.</p>
      <SignaturePad strokes={signature} onChange={setSignature} disabled={busy}/>
    </fieldset>
    <Feedback error={error}/>
    {!preview&&<button className="primary" disabled={busy} type="submit">{busy?'Wird gespeichert …':'Fragebogen speichern'}</button>}
  </form>;
}

function QuestionnaireResult({response}){
  const {template,answers}=response;
  return <div className="questionnaireResult">
    <p>{timeLabel(response.created)} · {response.source==='patient'?'Vom Patienten ausgefüllt':'In der Praxis ausgefüllt'}</p>
    <dl>{template.questions.filter(question=>Object.hasOwn(answers,question.id)).map(question=>{
      const value=answers[question.id];
      return <div key={question.id}><dt>{question.label}</dt><dd>{question.type==='image'
        ?<div className="questionImages">{question.images.filter(image=>value.some(point=>point.image===image.id)).map(image=><MarkableImage key={image.id} image={image} points={value.filter(point=>point.image===image.id)} readOnly/>)}</div>
        :Array.isArray(value)?value.join(', '):value}</dd></div>;
    })}</dl>
    {!Object.keys(answers).length&&<p>Es wurden keine Antworten eingetragen.</p>}
    {response.signature?.length>0&&<section aria-label="Gespeicherte Unterschrift"><h3>Unterschrift</h3><SignaturePad strokes={response.signature} readOnly/></section>}
  </div>;
}

export function PatientQuestionnaires({patient,api,Dialog,onRefresh,children}){
  const [responses,setResponses]=useState([]), [form,setForm]=useState(null), [view,setView]=useState(null);
  const [historyEntry,setHistoryEntry]=useState(null);
  const [invite,setInvite]=useState(null), [error,setError]=useState(''), [message,setMessage]=useState(''), [busy,setBusy]=useState(false);
  const endpoint='patients/'+patient.id+'/questionnaires';
  useEffect(()=>{
    let active=true,loading=false,lastIds;
    async function checkResponses(){
      if(loading||document.visibilityState==='hidden')return;
      loading=true;
      try{
        const items=await api(endpoint);
        const ids=items.map(item=>item.id).join(',');
        if(!active||ids===lastIds)return;
        if(lastIds!==undefined)await onRefresh();
        if(active){lastIds=ids;setResponses(items);}
      }catch(cause){if(active&&lastIds===undefined)setError(cause.message);}
      finally{loading=false;}
    }
    checkResponses();
    const timer=window.setInterval(checkResponses,15000);
    window.addEventListener('focus',checkResponses);
    document.addEventListener('visibilitychange',checkResponses);
    return ()=>{
      active=false;
      window.clearInterval(timer);
      window.removeEventListener('focus',checkResponses);
      document.removeEventListener('visibilitychange',checkResponses);
    };
  },[endpoint,api,onRefresh]);
  async function begin(){
    setBusy(true);setError('');setMessage('');
    try{setForm(await api('patients/'+patient.id+'/questionnaire-form'));}
    catch(cause){setError(cause.message);}
    finally{setBusy(false);}
  }
  async function createLink(){
    setBusy(true);setError('');setMessage('');
    try{
      const invitation=await api('patients/'+patient.id+'/questionnaire-invitations','POST',{});
      const path=invitation.url||(/^([A-Za-z0-9_-]{43})$/.test(invitation.token||'')?'/fragebogen?code='+invitation.token:null);
      if(!path)throw Error('Der Server hat keinen vollständigen Patientenlink erzeugt. Bitte versuche es erneut.');
      setInvite({...invitation,url:new URL(path,location.origin).href});
    }catch(cause){setError(cause.message);}
    finally{setBusy(false);}
  }
  async function submit(answers,signature){
    const result=await api(endpoint,'POST',{version:form.version,answers,signature});
    setResponses(previous=>[{...result,source:'practice',signature},...previous.filter(item=>item.id!==result.id)]);
    setForm(null);setMessage('Fragebogen und Patientenstammdaten gespeichert.');
    try{await onRefresh();}catch(cause){setError('Der Fragebogen ist gespeichert. Die Akte konnte nicht aktualisiert werden: '+cause.message);}
  }
  const actions=<>
    <button className="outline small" type="button" disabled={busy} onClick={begin}>In der Praxis ausfüllen</button>
    <button className="outline small" type="button" disabled={busy} onClick={createLink}><Link2 size={15}/> Patientenlink erstellen</button>
  </>;
  const details=(error||message||invite)&&<div className="timelineQuestionnaireDetails">
      <Feedback error={error} message={message}/>
      {invite&&<div className="questionnaireInvite">
        <label>Patientenlink<input readOnly value={invite.url} onFocus={event=>event.target.select()}/></label>
        <button type="button" className="outline small" onClick={async()=>{
          try{await navigator.clipboard.writeText(invite.url);setMessage('Link kopiert.');}
          catch{setMessage('Markiere den Link und kopiere ihn manuell.');}
        }}><Copy size={15}/> Kopieren</button>
        <a className="outline small" href={invite.url} target="_blank" rel="noreferrer">Fragebogen öffnen</a>
        <p>Persönlicher Link · einmal verwendbar · gültig bis {timeLabel(invite.expires)}</p>
      </div>}
    </div>;
  return <>
    {children({responses,openResponse:setView,openHistory:setHistoryEntry,actions,details})}
    {form&&<Dialog title={form.title} className="questionnaireDialog" onClose={()=>setForm(null)}><QuestionnaireForm template={form} onSubmit={submit}/></Dialog>}
    {(view||historyEntry)&&<Dialog title={view?view.template.title:'Frühere Antworten'} className="questionnaireDialog" onClose={()=>{setView(null);setHistoryEntry(null);}}>
      {view?<>{historyEntry&&<button type="button" className="outline small" onClick={()=>setView(null)}>Zurück zur Übersicht</button>}
        <QuestionnaireResult response={view}/></>:<QuestionnaireHistory responses={responses.filter(response=>response.entry!==historyEntry)} onOpen={setView}/>}
    </Dialog>}
  </>;
}

function QuestionnaireHistory({responses,onOpen}){
  if(!responses.length)return <p>Für diesen Patienten sind keine weiteren Fragebögen gespeichert.</p>;
  return <ul className="questionnaireHistoryList">{responses.map(response=><li key={response.id}>
    <button className="patientRow" type="button" onClick={()=>onOpen(response)}>
      {response.template.title}<span>{response.source==='patient'?'Patient':'Praxis'} · {timeLabel(response.created)}</span>
    </button>
  </li>)}</ul>;
}

export function PublicQuestionnaire({token,api,Brand}){
  const [template,setTemplate]=useState(null), [error,setError]=useState(''), [done,setDone]=useState(false);
  useEffect(()=>{
    if(!token)return;
    let active=true;
    api('public-questionnaire','GET',undefined,{'X-Questionnaire-Code':token}).then(result=>{if(active)setTemplate(result);}).catch(cause=>{if(active)setError(cause.message);});
    return ()=>{active=false;};
  },[token,api]);
  return <main className="publicQuestionnaire">
    <Brand/>
    <section className="panel questionnaireSettings">
      {done?<><h1>Fragebogen abgegeben</h1><p>Deine Antworten wurden gespeichert und deine Stammdaten aktualisiert.</p></>:<>
        <h1>{template?.title||'Anamnese-Fragebogen'}</h1>
        <Feedback error={error}/>
        {template?<QuestionnaireForm template={template} onSubmit={async (answers,signature)=>{
          await api('public-questionnaire','POST',{answers,signature},{'X-Questionnaire-Code':token});
          setDone(true);
        }}/>:!error&&<p>{token?'Fragebogen wird geladen …':'In diesem Link fehlt der Fragebogen-Code. Bitte deine Praxis um den vollständigen Link.'}</p>}
      </>}
    </section>
  </main>;
}
