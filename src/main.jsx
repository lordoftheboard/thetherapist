import React,{useCallback,useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ClipboardPen, SwitchCamera, MessagesSquare, ClipboardList, Lightbulb, Activity, ArrowRight, Bell, CalendarDays, Camera, Check, ChevronDown, ChevronLeft, ChevronRight, Clock3, FileText, LayoutDashboard, LogOut, Menu, Plus, Receipt, Search, Settings, Users, X, CalendarCheck, MoveUpRight, CircleHelp, PanelTop, Upload, Printer, Trash2} from 'lucide-react';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import '@fontsource/manrope/latin-600.css';
import '@fontsource/manrope/latin-700.css';
import '@fontsource/manrope/latin-800.css';
import './style.css';
import {QuestionnaireBuilder,PatientQuestionnaires,PublicQuestionnaire} from './questionnaire.jsx';

const nav=[['home','Übersicht',LayoutDashboard],['calendar','Kalender',CalendarDays],['patients','Patienten',Users],['findings','Befunde',FileText],['invoices','Rechnungen',Receipt],['reminders','Erinnerungen',Bell],['questionnaire','Anamnese-Fragebogen',ClipboardPen],['settings','Einstellungen',Settings]];
const patientUrl=id=>'#patients/'+id;
const currentRoute=()=>location.hash.slice(1);
const titles={patients:'Patient',appointments:'Termin',findings:'Befund',invoices:'Rechnung'};
const colors=['purple','mint','orange','blue','pink'];
const localDate=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin'});
const today=localDate.format();
const asDate=date=>new Date(date+'T12:00:00Z');
const iso=date=>date.toISOString().slice(0,10);
function shift(date,days){const value=asDate(date);value.setUTCDate(value.getUTCDate()+days);return iso(value);}
const monday=date=>shift(date,-((asDate(date).getUTCDay()+6)%7));
const format=(date,opts)=>new Intl.DateTimeFormat('de-DE',{timeZone:'UTC',...opts}).format(asDate(date));
const short=date=>date?format(date,{day:'2-digit',month:'2-digit',year:'numeric'}):'—';
const money=amount=>new Intl.NumberFormat('de-DE',{style:'currency',currency:'EUR'}).format(amount);
const initials=name=>name?.split(/\s+/).slice(0,2).map(s=>s[0]?.toUpperCase()).join('') || '?';
const typeColor=title=>title==='Erstgespräch'?'purple':title==='Verlaufsgespräch'?'orange':'mint';
const order=(a,b)=>(a.date+(a.time||'')).localeCompare(b.date+(b.time||''));
const blank={patients:[],appointments:[],findings:[],invoices:[],settings:{}};
const clockFrom=mins=>[Math.floor(mins/60)%24,mins%60].map(n=>String(n).padStart(2,'0')).join(':');
const quickAppointmentDuration=50;
const minutes=time=>Number(time.slice(0,2))*60+Number(time.slice(3));
function rememberSignOut(value){
  try{sessionStorage.setItem('signedOut',value?'1':'');}catch{}
}
function signedOut(){
  try{return sessionStorage.getItem('signedOut')==='1';}catch{return false;}
}
async function api(url,method='GET',body,headers={}){
  const binary=body instanceof Blob;
  const res=await fetch('/api/'+url,{method,headers:{...headers,...(body?{'Content-Type':binary?body.type:'application/json'}:{})},body:binary?body:body?JSON.stringify(body):undefined});
  const result=await res.json().catch(()=>({}));
  if(!res.ok) throw Error(result.error||'Die Anfrage ist fehlgeschlagen.');
  return result;
}
function Avatar({name,color='purple',photo}){
  return <span className={'avatar '+color}>{photo?<img src={photo} alt=""/>:initials(name)}</span>;
}
function Status({value}){
  const color=['Bestätigt','Bezahlt','An Anbieter übergeben'].includes(value)?'mint':['Abgesagt','Storniert','Versand fehlgeschlagen'].includes(value)?'pink':'orange';
  return <span className={'status '+color}><i/>{value}</span>;
}
function Dialog({title,onClose,children,className,onKeyDown}){
  const ref=useRef();
  useEffect(()=>{
    const dialog=ref.current;
    dialog.showModal();
    const previous=document.body.style.overflow;
    document.body.style.overflow='hidden';
    return ()=>{document.body.style.overflow=previous;};
  },[]);
  return <dialog ref={ref} className={className} aria-label={title} onKeyDown={onKeyDown} onCancel={e=>{e.preventDefault();onClose();}} onClick={e=>{if(e.target===ref.current)onClose();}}>
    <div className="dialogBody"><div className="dialogHead"><h2>{title}</h2><button aria-label="Schließen" className="iconBtn" onClick={onClose}><X size={20}/></button></div>{children}</div>
  </dialog>;
}
function PhotoViewer({photos,activeId,onChange,onClose}){
  const index=photos.findIndex(photo=>photo.id===activeId);
  if(index<0)return null;
  const active=photos[index];
  function move(direction){
    const next=photos[index+direction];
    if(next)onChange(next.id);
  }
  return <Dialog title="Bildbetrachter" className="photoViewer" onClose={onClose} onKeyDown={event=>{
    if(event.key!=='ArrowLeft'&&event.key!=='ArrowRight')return;
    event.preventDefault();
    move(event.key==='ArrowLeft'?-1:1);
  }}>
    <div className="photoViewerStage">
      {photos.length>1&&<button type="button" className="iconBtn" aria-label="Vorheriges Bild" aria-disabled={index===0} onClick={()=>move(-1)}><ChevronLeft size={25}/></button>}
      <img key={active.id} src={active.url} alt={active.label}/>
      {photos.length>1&&<button type="button" className="iconBtn" aria-label="Nächstes Bild" aria-disabled={index===photos.length-1} onClick={()=>move(1)}><ChevronRight size={25}/></button>}
    </div>
    <p className="photoViewerCaption" aria-live="polite">{active.label}{photos.length>1?' · '+(index+1)+' von '+photos.length:''}</p>
  </Dialog>;
}
function PhotoCamera({onPhoto,disabled,small=false,label='Foto aufnehmen',maxSize=1400}){
  const [status,setStatus]=useState('closed');
  const [facingMode,setFacingMode]=useState('environment');
  const [error,setError]=useState('');
  const video=useRef(null);
  const stream=useRef(null);
  const requestId=useRef(0);

  function stop(){
    requestId.current++;
    stream.current?.getTracks().forEach(track=>track.stop());
    stream.current=null;
    if(video.current)video.current.srcObject=null;
  }
  useEffect(()=>stop,[]);

  function close(){
    stop();
    setStatus('closed');
    setError('');
  }

  async function start(direction='environment',previousCamera=null,notice=''){
    stop();
    const id=requestId.current;
    setError('');
    if(!navigator.mediaDevices?.getUserMedia){
      setError('Der Browser bietet hier keinen direkten Kamerazugriff. Öffne die Seite über HTTPS oder nutze die Geräte-Kamera.');
      setStatus('error');
      return;
    }
    setStatus('starting');
    try{
      const media=await navigator.mediaDevices.getUserMedia({
        video:{facingMode:previousCamera?{exact:direction}:{ideal:direction},width:{ideal:maxSize},height:{ideal:maxSize}},audio:false
      });
      if(id!==requestId.current){
        media.getTracks().forEach(track=>track.stop());
        return;
      }
      stream.current=media;
      video.current.srcObject=media;
      await video.current.play();
      if(id!==requestId.current)return;
      const settings=media.getVideoTracks()[0]?.getSettings();
      if(previousCamera&&((settings?.facingMode&&settings.facingMode!==direction)||
        (settings?.deviceId&&settings.deviceId===previousCamera.deviceId))){
        throw Error('Kamerawechsel nicht verfügbar');
      }
      setFacingMode(settings?.facingMode==='user'||settings?.facingMode==='environment'?settings.facingMode:direction);
      setError(notice);
      setStatus('ready');
    }catch(cause){
      if(id!==requestId.current)return;
      if(previousCamera){
        await start(previousCamera.direction,null,'Die andere Kamera ist auf diesem Gerät gerade nicht verfügbar.');
        return;
      }
      stop();
      setError(cause.name==='NotAllowedError'
        ? 'Der Browser hat den Kamerazugriff blockiert. Erlaube den Zugriff in den Website-Einstellungen oder öffne die Vorschau in einem eigenen Tab.'
        : 'Die Kamera ist gerade nicht verfügbar. Prüfe, ob eine andere App sie verwendet, oder nutze die Geräte-Kamera.');
      setStatus('error');
    }
  }

  function switchCamera(){
    const deviceId=stream.current?.getVideoTracks()[0]?.getSettings().deviceId;
    start(facingMode==='user'?'environment':'user',{direction:facingMode,deviceId});
  }

  function capture(){
    const source=video.current;
    if(!source?.videoWidth)return;
    const canvas=document.createElement('canvas');
    const scale=Math.min(1,maxSize/Math.max(source.videoWidth,source.videoHeight));
    canvas.width=Math.max(1,Math.round(source.videoWidth*scale));
    canvas.height=Math.max(1,Math.round(source.videoHeight*scale));
    canvas.getContext('2d').drawImage(source,0,0,canvas.width,canvas.height);
    const id=requestId.current;
    setStatus('capturing');
    canvas.toBlob(file=>{
      if(id!==requestId.current)return;
      if(file){
        close();
        onPhoto(file);
      }else{
        setError('Das Foto konnte nicht erstellt werden. Versuche es erneut.');
        setStatus('ready');
      }
    },'image/jpeg',.9);
  }

  return <>
  {status==='closed'&&<button className={'outline'+(small?' small':'')} type="button" disabled={disabled} onClick={()=>start()}><Camera size={17}/> {label}</button>}
  <div className="cameraCapture" hidden={status==='closed'}>
    <video ref={video} aria-label="Kameravorschau" hidden={status==='error'} playsInline muted autoPlay/>
    {status==='starting'&&<p role="status">Kamera wird geöffnet …</p>}
    {error&&<p role="alert">{error}</p>}
    <div className="cameraActions">
      {status==='error'?<>
        <label className="outline upload"><Camera size={16}/> Geräte-Kamera öffnen<input type="file" accept="image/*" capture="environment" disabled={disabled} onChange={event=>{
          const file=event.target.files?.[0];
          if(file){close();onPhoto(file);}
        }}/></label>
        {window.top!==window.self&&<a className="outline" href={location.href} target="_blank" rel="noreferrer">In eigenem Tab öffnen</a>}
      </>:<>
        <button className="primary" type="button" disabled={status!=='ready'||disabled} onClick={capture}><Camera size={16}/> Auslösen</button>
        <button className="outline" type="button" disabled={status!=='ready'||disabled} onClick={switchCamera}>
          <SwitchCamera size={16} aria-hidden="true"/> {facingMode==='user'?'Zur Rückkamera':'Zur Vorderkamera'}
        </button>
      </>}
      <button className="outline" type="button" onClick={close}>Schließen</button>
    </div>
  </div>
  </>;
}
function Calendar({appointments,patients,onEdit,compact=false,onAdd,google,onError,booking=false,working=false}){
  const [offset,setOffset]=useState(0);
  const [weekend,setWeekend]=useState(false);
  const [busy,setBusy]=useState([]);
  const [loadedBusyWeek,setLoadedBusyWeek]=useState(null);
  const first=shift(monday(today),offset*7);
  const last=shift(first,weekend?6:4);
  const dates=Array.from({length:weekend?7:5},(_,i)=>shift(first,i));
  const busyWeek=first+'/'+last;
  useEffect(()=>{
    let active=true;
    if(google) api('google/busy?start='+shift(first,-1)+'T21:00:00Z&end='+shift(last,1)+'T00:00:00Z').then(items=>{if(active){setBusy(items);setLoadedBusyWeek(busyWeek);}}).catch(e=>{if(active){setBusy([]);setLoadedBusyWeek(null);onError(e.message);}});
    else setBusy([]);
    return ()=>{active=false;};
  },[google,first,last]);
  const all=appointments.filter(a=>dates.includes(a.date));
  const minHour=Math.min(8,...all.map(a=>Math.floor(minutes(a.time)/60)));
  const maxHour=Math.min(24,Math.max(17,...all.map(a=>Math.ceil((minutes(a.time)+a.duration)/60))));
  const rows=Array.from({length:maxHour-minHour},(_,i)=>minHour+i);
  const hourHeight=compact?43:58;
  const height=rows.length*hourHeight;
  const timeFormat=new Intl.DateTimeFormat('de-DE',{hour:'2-digit',minute:'2-digit',timeZone:'Europe/Berlin',hourCycle:'h23'});
  const currentTime=timeFormat.format(new Date());
  function overlapsBooking(date,hour){
    const localMinute=(date,time)=>Date.parse(date+'T00:00:00Z')/60000+minutes(time);
    const from=localMinute(date,clockFrom(hour*60));
    const to=from+quickAppointmentDuration;
    const intersects=(start,end)=>start<to&&end>from;
    return appointments.some(item=>{
      if(item.status==='Abgesagt')return false;
      const start=localMinute(item.date,item.time);
      return intersects(start,start+item.duration);
    })||(google&&busy.some(item=>{
      const start=new Date(item.start),end=new Date(item.end);
      return intersects(localMinute(localDate.format(start),timeFormat.format(start)),localMinute(localDate.format(end),timeFormat.format(end)));
    }));
  }
  return <section className="panel calendarPanel">
    <div className="panelHead calendarHead"><div><h2>{compact?'Wochenkalender':'Wochenansicht'}</h2><p>{format(first,{day:'numeric',month:first.slice(0,7)===last.slice(0,7)?undefined:'long'})} – {format(last,{day:'numeric',month:'long',year:'numeric'})}</p></div><div className="calendarControls"><button className="outline small" onClick={()=>setOffset(0)}>Heute</button><div className="arrows"><button aria-label="Vorherige Woche" onClick={()=>setOffset(offset-1)}><ChevronLeft size={16}/></button><button aria-label="Nächste Woche" onClick={()=>setOffset(offset+1)}><ChevronRight size={16}/></button></div></div></div>
    <div className="calendarScroll"><div className="calendarGrid" style={{'--day-count':dates.length,'--hour':hourHeight+'px'}}>
      <div className="dayHead corner"><Clock3 size={15}/></div>
      {dates.map(date=><div key={date} className={'dayHead '+(date===today?'selected':'')}><span>{format(date,{weekday:'short'}).replace('.','')}</span><b>{asDate(date).getUTCDate()}</b></div>)}
      <div className="axis" style={{height}}>{rows.map(hour=><span key={hour}>{clockFrom(hour*60)}</span>)}</div>
      {dates.map(date=><div key={date} className={'dayBody '+(date===today?'current':'')} style={{height}}>
        {rows.map(hour=>{
          const time=clockFrom(hour*60);
          const unavailable=booking&&(working||(google&&loadedBusyWeek!==busyWeek)||date+time<=today+currentTime||overlapsBooking(date,hour));
          return <button type="button" className={'gridSlot'+(booking?' bookingSlot':'')} aria-label={(booking?'Termin buchen am ':'Termin erstellen am ')+short(date)+' um '+time} key={hour} disabled={unavailable} onClick={()=>onAdd(date,time)}>{booking&&!unavailable&&<Plus size={14}/>}</button>;
        })}
        {busy.flatMap((item,i)=>{
          const start=new Date(item.start),end=new Date(item.end);
          if(localDate.format(start)>date||localDate.format(end)<date) return [];
          const from=localDate.format(start)<date?0:minutes(timeFormat.format(start));
          const to=localDate.format(end)>date?1440:minutes(timeFormat.format(end));
          const top=Math.max(0,(from/60-minHour)*hourHeight);
          const bottom=Math.min(height,(to/60-minHour)*hourHeight);
          return bottom>top?[<div key={i} className="event busy" style={{top,height:bottom-top}}>Google · Belegt</div>]:[];
        })}
        {all.filter(a=>a.date===date).sort(order).map((a,_,sameDay)=>{
          const overlap=sameDay.filter(b=>minutes(b.time)<minutes(a.time)+a.duration&&minutes(b.time)+b.duration>minutes(a.time));
          const position=overlap.indexOf(a);
          return <div key={a.id} className={'event '+typeColor(a.title)+(a.status==='Abgesagt'?' cancelled':'')} style={{top:(minutes(a.time)/60-minHour)*hourHeight+2,height:Math.max(21,a.duration/60*hourHeight-2),left:'calc('+position/overlap.length*100+'% + 4px)',right:'calc('+(1-(position+1)/overlap.length)*100+'% + 4px)'}}>{booking?<><strong className="patientLink">{patients.find(p=>p.id===a.patient)?.name||'Patient'}</strong><span>{a.time} · {a.title}</span></>:<><a className="patientLink" href={patientUrl(a.patient)}>{patients.find(p=>p.id===a.patient)?.name||'Patient'}</a><button className="appointmentLink" aria-label={'Termin bearbeiten: '+a.title+' um '+a.time} onClick={()=>onEdit(a)}>{a.time} · {a.title}</button></>}</div>;
        })}
      </div>)}
    </div></div>
    <div className="calendarFoot"><span><i className="purple"/> Erstgespräch</span><span><i className="mint"/> Einzeltherapie</span><span><i className="orange"/> Verlaufsgespräch</span><button className="textBtn" onClick={()=>setWeekend(!weekend)}>{weekend?'Mo–Fr':'Wochenende'}</button></div>
  </section>;
}
function App(){
  const [account,setAccount]=useState(null), [ready,setReady]=useState(false), [demoAvailable,setDemoAvailable]=useState(false);
  const [data,setData]=useState(blank), [route,setRoute]=useState(currentRoute), [photoVersion,setPhotoVersion]=useState(0), [modal,setModal]=useState(null), [error,setError]=useState(''), [toast,setToast]=useState('');
  const [query,setQuery]=useState(''), [search,setSearch]=useState(false), [menu,setMenu]=useState(false), [profile,setProfile]=useState(false), [working,setWorking]=useState(false);
  const [section,patientId]=route.split('/');
  const page=nav.some(([id])=>id===section)?section:'home';
  function navigate(id){
    if(currentRoute()!==id) location.hash=id;
    setMenu(false);
    setProfile(false);
  }
  useEffect(()=>{
    function onRoute(){
      setRoute(currentRoute());
      setQuery('');
      setSearch(false);
      setModal(null);
      setError('');
      window.scrollTo(0,0);
    }
    window.addEventListener('hashchange',onRoute);
    return ()=>window.removeEventListener('hashchange',onRoute);
  },[]);
  const refresh=useCallback(async()=>setData(await api('data')),[]);
  async function load(autoDemo){
    let result=await api('session');
    setDemoAvailable(result.demoAvailable);
    if(!result.account&&result.demoAvailable&&autoDemo){
      await api('demo','POST',{});
      result=await api('session');
      if(!result.account) throw Error('Die Demo-Sitzung wurde nicht gespeichert. Öffne den direkten Vorschau-Link in einem eigenen Tab und erlaube Cookies für diese Seite.');
    }
    setAccount(result.account);
    if(result.account) await refresh();
    setReady(true);
  }
  useEffect(()=>{
    const google=new URLSearchParams(location.search).get('google');
    if(google){setRoute('settings');setToast(google==='connected'?'Google-Kalender verbunden.':'Google-Kalender konnte nicht verbunden werden.');history.replaceState(null,'','/');}
    load(!signedOut()).catch(e=>{setError(e.message);setReady(true);});
  },[]);
  useEffect(()=>{
    function key(e){if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();if(account)setSearch(s=>!s);}}
    window.addEventListener('keydown',key);
    return ()=>window.removeEventListener('keydown',key);
  },[account]);
  useEffect(()=>{if(!toast)return;const id=setTimeout(()=>setToast(''),4000);return ()=>clearTimeout(id);},[toast]);
  const patient=id=>data.patients.find(p=>p.id===id);
  const todayAppointments=data.appointments.filter(a=>a.date===today&&a.status!=='Abgesagt').sort(order);
  const weekAppointments=data.appointments.filter(a=>a.date>=monday(today)&&a.date<=shift(monday(today),6)&&a.status!=='Abgesagt');
  const openInvoices=data.invoices.filter(i=>i.status==='Offen');
  const notify=message=>setToast(message);
  function edit(type,item={}){
    setError('');
    const defaults={patients:{name:'',phone:'',email:'',birth:'',sms:false},appointments:{date:today,time:'09:00',title:'Einzeltherapie',duration:50,status:'Bestätigt',sms:false},findings:{date:today,title:'',notes:''},invoices:{date:today,title:'',amount:'',status:'Offen'}};
    setModal({type,form:{...defaults[type],...item}});
  }
  async function perform(action,done){
    if(working)return;
    setWorking(true);setError('');
    try{await action();if(done) done();}
    catch(e){setError(e.message);if(!modal&&!search)notify(e.message);}
    finally{setWorking(false);}
  }
  function submit(e){
    e.preventDefault();
    perform(async()=>{await api('records/'+modal.type,'POST',modal.form);await refresh();},()=>{
      setModal(null);
      notify('Gespeichert.');
    });
  }
  function remove(type,id){
    perform(async()=>{await api('records/'+type+'/'+id,'DELETE');await refresh();},()=>{setModal(null);notify('Eintrag gelöscht.');});
  }
  function upload(event,id,type){
    const files=Array.from(event.target.files||[]);
    event.target.value='';
    if(files.length) uploadPhotos(files,id,type);
  }
  function uploadPhoto(file,id,type){
    uploadPhotos([file],id,type);
  }
  async function storePhotos(files,id,type){
    const endpoint=type?'session-photos/'+type+'/'+id:'photo/'+id;
    const failed=[];
    for(const file of files){
      try{
        if(file.size>20*1024*1024)throw Error('Das Ausgangsfoto darf höchstens 20 MB groß sein.');
        const bitmap=await createImageBitmap(file).catch(()=>{throw Error('Das Foto konnte nicht gelesen werden. Bitte JPEG, PNG oder WebP wählen.');});
        const canvas=document.createElement('canvas');
        try{
          const scale=Math.min(1,1400/Math.max(bitmap.width,bitmap.height));
          canvas.width=Math.max(1,Math.round(bitmap.width*scale));
          canvas.height=Math.max(1,Math.round(bitmap.height*scale));
          const ctx=canvas.getContext('2d');
          ctx.fillStyle='white';
          ctx.fillRect(0,0,canvas.width,canvas.height);
          ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
        }finally{bitmap.close();}
        await api(endpoint,'POST',{image:canvas.toDataURL('image/jpeg',.88)});
      }catch(error){failed.push({name:file.name,message:error.message});}
    }
    const saved=files.length-failed.length;
    const summary=files.length===1&&saved?'Foto gespeichert.':saved+' von '+files.length+' Fotos gespeichert.';
    const failedNames=failed.slice(0,3).map(file=>file.name||'Foto').join(', ');
    return {
      saved,
      message:failed.length?summary+' Fehlgeschlagen: '+failedNames+(failed.length>3?' und '+(failed.length-3)+' weitere. ':'. ')+failed[0].message:summary
    };
  }
  function uploadPhotos(files,id,type){
    let result;
    perform(async()=>{
      result=await storePhotos(files,id,type);
      if(result.saved)await refresh();
    },()=>{
      if(result.saved)setPhotoVersion(Date.now());
      notify(result.message);
    });
  }
  function savePatientEntry(type,entry,done,photos=[]){
    let result;
    perform(async()=>{
      const saved=await api('records/'+type,'POST',entry);
      if(photos.length)result=await storePhotos(photos,saved.id,type);
      await refresh();
    },()=>{
      done();
      notify('Eintrag gespeichert.'+(result?' '+result.message:''));
    });
  }
  async function logout(){
    await perform(()=>api('logout','POST'),()=>{rememberSignOut(true);setAccount(null);setData(blank);navigate('home');setProfile(false);});
  }
  const actionLabels={home:'Neuer Termin',calendar:'Neuer Termin',patients:'Patient hinzufügen',findings:'Befund erstellen',invoices:'Rechnung erstellen'};
  const actionType=['home','calendar'].includes(page)?'appointments':page;
  const searchResults=data.patients.filter(p=>p.name.toLowerCase().includes(query.trim().toLowerCase()));
  if(!ready)return <div className="loading"><Brand/><p>Praxis wird geladen …</p></div>;
  if(!account)return <div className="loading"><Brand/><form className="panel login" onSubmit={e=>{e.preventDefault();const values=Object.fromEntries(new FormData(e.currentTarget));perform(async()=>{await api('login','POST',values);rememberSignOut(false);await load(false);});}}><h1>Praxis anmelden</h1><label>Praxiskennung<input name="slug" required autoComplete="organization"/></label><label>Benutzername<input name="user" required autoComplete="username"/></label><label>Passwort<input type="password" name="password" required autoComplete="current-password"/></label>{error&&<p className="error">{error}</p>}<button className="primary" disabled={working}>Anmelden</button>{demoAvailable&&<button type="button" className="outline" disabled={working} onClick={()=>perform(async()=>{rememberSignOut(false);await load(true);})}>Demo öffnen</button>}</form></div>;
  const calendar=<Calendar key={page} compact={page==='home'} appointments={data.appointments} patients={data.patients} onEdit={a=>edit('appointments',a)} onAdd={(date,time)=>edit('appointments',{date,time})} google={data.settings.googleConnected} onError={notify}/>;
  const activePatient=page==='patients'&&patientId?patient(patientId):null;
  const invoice=modal?.invoice;
  return <div className="shell">
    {menu&&<button aria-label="Menü schließen" className="mobileOverlay" onClick={()=>setMenu(false)}/>}
    <aside className={'sidebar '+(menu?'visible':'')}>
      <Brand/>
      <div className="workspace"><span className="workspaceIcon"><PanelTop size={18}/></span><div><b>{account.name}</b><small>{account.demo?'Demo-Praxis':'Arbeitsbereich'}</small></div></div>
      <nav aria-label="Hauptnavigation"><small className="navLabel">ARBEITSBEREICH</small>{nav.filter(([id])=>!['findings','questionnaire','settings'].includes(id)).map(([id,label,Icon])=><button key={id} className={page===id?'active':''} aria-current={page===id?'page':undefined} onClick={()=>navigate(id)}><Icon size={19}/>{label}{id===page&&<span className="navDot"/>}</button>)}
      <small className="navLabel second">VERWALTUNG</small>
      {nav.filter(([id])=>['questionnaire','settings'].includes(id)).map(([id,label,Icon])=><button key={id} className={page===id?'active':''} aria-current={page===id?'page':undefined} onClick={()=>navigate(id)}><Icon size={19}/>{label}</button>)}</nav>
      <div className="sidebarBottom"><button className="help" onClick={()=>setModal({help:true})}><CircleHelp size={18}/> Hilfe & Informationen</button><button className="profile" aria-expanded={profile} onClick={()=>setProfile(!profile)}><Avatar name={account.user} color="pink"/><span><b>{account.user}</b><small>Praxisleitung</small></span><ChevronDown size={16}/></button>{profile&&<button className="logout outline" onClick={logout}><LogOut size={16}/> Abmelden</button>}</div>
    </aside>
    <div className="appMain">
      <header className="topbar"><div className="crumb"><button className="iconBtn menuToggle" aria-label="Menü öffnen" onClick={()=>setMenu(true)}><Menu size={22}/></button><span>Praxis</span><ChevronRight size={14}/><b>{nav.find(item=>item[0]===page)?.[1]}</b></div><div className="topActions"><button className="searchButton" aria-label="Patienten suchen" onClick={()=>{setQuery('');setSearch(true);}}><Search size={17}/><span>Suche …</span><kbd>⌘ K</kbd></button><button className="iconBtn bell" aria-label="Erinnerungen öffnen" onClick={()=>navigate('reminders')}><Bell size={20}/><i/></button></div></header>
      <main>
        {page==='questionnaire'?<QuestionnaireBuilder api={api}/>:page==='patients'&&patientId?<PatientPage key={patientId} patient={activePatient} data={data} refresh={refresh} edit={edit} bookAppointment={id=>{setError('');setModal({booking:id});}} openInvoice={item=>setModal({invoice:item})}
          saveEntry={savePatientEntry}
          removeEntry={remove}
          removeSessionPhoto={id=>perform(async()=>{await api('session-photos/'+id,'DELETE');await refresh();},()=>notify('Foto entfernt.'))}
          upload={upload} uploadPhoto={uploadPhoto} working={working} photoVersion={photoVersion}
          removePhoto={id=>perform(async()=>{await api('photo/'+id,'DELETE');await refresh();},()=>notify('Foto entfernt.'))}/>:page==='home'?<>
          <section className="hero"><div className="heroArt" aria-hidden="true"><div className="halo halo1"/><div className="halo halo2"/><div className="heroCalendar"><div className="heroCalTop"><i/><i/></div><div className="heroCalGrid">{Array.from({length:9},(_,i)=><i key={i}/>)}</div></div><div className="heroCheck"><Check size={25} strokeWidth={2.6}/></div><span className="spark spark1">✦</span><span className="spark spark2">✦</span></div>
            <div className="heroContent"><div className="heroDate"><CalendarDays size={15}/>{format(today,{weekday:'long',day:'numeric',month:'long',year:'numeric'})}</div><h1>Hallo, {account.user.split(' ')[0]}!</h1><p>{todayAppointments.length?<>Du hast heute <strong>{todayAppointments.length} {todayAppointments.length===1?'Termin':'Termine'}</strong>. Hier ist dein Praxisüberblick.</>:'Hier ist dein Praxisüberblick. Heute sind keine Termine geplant.'}</p><button className="primary" onClick={()=>edit('appointments')}><Plus size={19}/> Neuer Termin</button></div>
          </section>
          <div className="metrics">
            <Metric icon={CalendarCheck} color="purple" label="Termine heute" value={todayAppointments.length} detail={todayAppointments.filter(a=>a.status==='Bestätigt').length+' bestätigt'} onClick={()=>navigate('calendar')}/>
            <Metric icon={Users} color="mint" label="Patienten" value={data.patients.length} detail="In deiner Praxis" onClick={()=>navigate('patients')}/>
            <Metric icon={Receipt} color="orange" label="Offene Rechnungen" value={openInvoices.length} detail={money(openInvoices.reduce((s,i)=>s+i.amount,0))+' ausstehend'} onClick={()=>navigate('invoices')}/>
            <Metric icon={Activity} color="blue" label="Termine diese Woche" value={weekAppointments.length} detail="Montag bis Sonntag" onClick={()=>navigate('calendar')}/>
          </div>
          <div className="dashboardGrid">{calendar}
            <section className="panel todayPanel"><div className="panelHead"><div><h2>Heute auf dem Plan</h2><p>{format(today,{weekday:'long',day:'numeric',month:'long'})}</p></div><span className="metricIcon purple"><CalendarDays size={18}/></span></div>
            <div className="todayList">{todayAppointments.length?todayAppointments.map(a=><div className="todayItem" key={a.id}><Avatar name={patient(a.patient)?.name} color={colors[data.patients.indexOf(patient(a.patient))%colors.length]}/><span className="todayName"><a className="patientLink" href={patientUrl(a.patient)}>{patient(a.patient)?.name}</a><small>{a.title}</small><Status value={a.status}/></span><button className="time appointmentLink" aria-label={'Termin bearbeiten um '+a.time} onClick={()=>edit('appointments',a)}><Clock3 size={13}/>{a.time}</button></div>):<p className="empty">Keine Termine für heute.</p>}</div>
            <button className="outline allAppointments" onClick={()=>navigate('calendar')}>Zum Kalender <ArrowRight size={16}/></button></section>
          </div>
        </>:<>
          <div className="pageHead"><div><h1>{nav.find(item=>item[0]===page)?.[1]}</h1><p>{{calendar:'Plane die Termine deiner Praxis.',patients:'Verwalte Patientenakten und Kontaktdaten.',findings:'Dokumentiere Befunde und Therapieverläufe.',invoices:'Behalte Rechnungen und Zahlungen im Blick.',reminders:'Verwalte SMS-Erinnerungen für bestätigte Termine.',settings:'Verwalte Integrationen für deine Praxis.'}[page]}</p></div>{actionLabels[page]&&<button className="primary" onClick={()=>edit(actionType)}><Plus size={18}/>{actionLabels[page]}</button>}</div>
          {page==='calendar'&&calendar}
          {page==='patients'&&<section className="panel tablePanel"><div className="panelHead"><h2>Alle Patienten <span className="count">{data.patients.length}</span></h2><label className="filter"><Search size={17}/><input aria-label="Patienten filtern" placeholder="Patienten filtern" value={query} onChange={e=>setQuery(e.target.value)}/></label></div><div className="tableScroll"><table><thead><tr><th>Name</th><th>E-Mail</th><th>Telefon</th><th>Aufgenommen am</th><th aria-label="Aktion"/></tr></thead><tbody>{searchResults.map((p,i)=><tr key={p.id}><td><a className="personLink" href={patientUrl(p.id)}><Avatar name={p.name} color={colors[i%colors.length]} photo={p.photo?'/api/photo/'+p.id:undefined}/>{p.name}</a></td><td>{p.email||'—'}</td><td>{p.phone||'—'}</td><td>{short(p.date)}</td><td><a className="iconBtn" aria-label={'Akte öffnen: '+p.name} href={patientUrl(p.id)}><ChevronRight size={18}/></a></td></tr>)}</tbody></table></div>{!searchResults.length&&<p className="empty">Keine Patienten gefunden.</p>}</section>}
          {['findings','invoices'].includes(page)&&<section className="panel tablePanel"><div className="panelHead"><h2>{page==='invoices'?'Alle Rechnungen':'Alle Befunde'} <span className="count">{data[page].length}</span></h2></div><div className="tableScroll"><table><thead><tr><th>{page==='invoices'?'Rechnung':'Befund'}</th><th>Patient</th><th>Datum</th>{page==='invoices'&&<><th>Betrag</th><th>Status</th></>}<th aria-label="Aktion"/></tr></thead><tbody>{[...data[page]].sort((a,b)=>order(b,a)).map(item=><tr key={item.id}><td><button className="personLink" onClick={()=>page==='invoices'?setModal({invoice:item}):edit(page,item)}>{item.number?item.number+' · ':''}{item.title}</button></td><td><a className="patientLink" href={patientUrl(item.patient)}>{patient(item.patient)?.name}</a></td><td>{short(item.date)}</td>{page==='invoices'&&<><td>{money(item.amount)}</td><td><Status value={item.status}/></td></>}<td><button className="iconBtn" aria-label="Bearbeiten" onClick={()=>edit(page,item)}><ChevronRight size={18}/></button></td></tr>)}</tbody></table></div>{!data[page].length&&<p className="empty">Es wurden noch keine Einträge angelegt.</p>}</section>}
          {page==='reminders'&&<section className="panel"><div className="panelHead"><div><h2>Termin-Erinnerungen</h2><p>Versand innerhalb von 24 Stunden vor bestätigten Terminen mit SMS-Einwilligung.</p></div><Status value={data.settings.smsActive?'Aktiv':'Inaktiv'}/></div><div className="tableScroll"><table><thead><tr><th>Termin</th><th>Patient</th><th>Versandstatus</th></tr></thead><tbody>{data.appointments.filter(a=>a.sms||a.smsStatus).sort(order).map(a=><tr key={a.id}><td><button className="personLink" onClick={()=>edit('appointments',a)}>{short(a.date)} · {a.time}</button></td><td><a className="patientLink" href={patientUrl(a.patient)}>{patient(a.patient)?.name}</a></td><td><Status value={a.smsStatus||(!patient(a.patient)?.sms?'Einwilligung fehlt':a.status!=='Bestätigt'?'Termin unbestätigt':a.date<today?'Termin vergangen':!data.settings.smsActive?'Versand inaktiv':'Geplant')}/></td></tr>)}</tbody></table></div>{!data.appointments.some(a=>a.sms||a.smsStatus)&&<p className="empty">Noch keine SMS-Erinnerungen geplant.</p>}<div className="sectionActions"><button className="outline" onClick={()=>navigate('settings')}>SMS-Einstellungen <ArrowRight size={16}/></button></div></section>}
          {page==='settings'&&<div className="settingsGrid"><section className="panel integration"><span className="metricIcon blue"><CalendarDays size={23}/></span><h2>Google Kalender</h2><p>Zeige belegte Zeiten aus deinem Google-Kalender in der Wochenansicht. Die App liest nur Zeitblöcke.</p><Status value={data.settings.googleConnected?'Verbunden':data.settings.googleEnabled?'Verfügbar':'Einrichtung erforderlich'}/><div className="sectionActions">{data.settings.googleConnected?<button className="outline" onClick={()=>perform(async()=>{await api('google','DELETE');await refresh();},()=>notify('Google-Kalender getrennt.'))}>Verbindung trennen</button>:data.settings.googleEnabled?<a className="primary" href="/api/google/connect">Google verbinden <MoveUpRight size={15}/></a>:<p>Für die Verbindung werden OAuth-Zugangsdaten benötigt.</p>}</div></section>
          <section className="panel integration"><span className="metricIcon mint"><Bell size={23}/></span><h2>SMS-Erinnerungen</h2><p>Erinnere Patienten mit dokumentierter Einwilligung automatisch an bestätigte Termine.</p><Status value={data.settings.smsActive?'Aktiv':'Inaktiv'}/><div className="sectionActions">{data.settings.smsEnabled?<button className="outline" onClick={()=>perform(async()=>{await api('sms','POST',{active:!data.settings.smsActive});await refresh();})}>{data.settings.smsActive?'Versand deaktivieren':'Versand aktivieren'}</button>:<p>Für den Versand werden Twilio-Zugangsdaten benötigt.</p>}</div></section></div>}
        </>}
      </main>
    </div>
    {search&&<Dialog title="Patienten suchen" onClose={()=>setSearch(false)}><label className="filter dialogFilter"><Search size={18}/><input autoFocus aria-label="Name suchen" placeholder="Name eingeben …" value={query} onChange={e=>setQuery(e.target.value)}/></label><div className="results">{searchResults.map((p,i)=><a key={p.id} href={patientUrl(p.id)} onClick={()=>setSearch(false)}><Avatar name={p.name} color={colors[i%colors.length]}/>{p.name}<ChevronRight size={17}/></a>)}{!searchResults.length&&<p className="empty">Keine Treffer.</p>}</div></Dialog>}
    {modal?.booking&&<Dialog title="Neuen Termin vereinbaren" className="bookingDialog" onClose={()=>{if(!working){setModal(null);setError('');}}}>
      <p className="bookingIntro">Wähle ein freies Zeitfenster für <strong>{patient(modal.booking)?.name}</strong>. Der Termin wird als Einzeltherapie ({quickAppointmentDuration} Min.) gespeichert.</p>
      {error&&<p role="alert" className="error">{error}</p>}
      <Calendar appointments={data.appointments} patients={data.patients} booking working={working} google={data.settings.googleConnected} onError={setError}
        onAdd={(date,time)=>perform(async()=>{
          try{
            await api('records/appointments','POST',{quickBooking:true,patient:modal.booking,date,time,title:'Einzeltherapie',duration:quickAppointmentDuration,status:'Bestätigt'});
          }catch(cause){
            await refresh().catch(()=>{});
            throw cause;
          }
          await refresh();
        },()=>{setModal(null);notify('Termin vereinbart: '+short(date)+' um '+time+' Uhr.');})}/>
    </Dialog>}
    {modal&&!modal.booking&&<Dialog title={modal.type?(modal.form.id?titles[modal.type]+' bearbeiten':{patients:'Patient hinzufügen',appointments:'Neuer Termin',findings:'Neuer Befund',invoices:'Neue Rechnung'}[modal.type]):invoice?'Rechnung '+invoice.number:modal.confirm?'Eintrag löschen':'Hilfe & Informationen'} onClose={()=>{setModal(null);setError('');}}>
      {error&&<p role="alert" className="error">{error}</p>}
      {modal.type&&<form className="recordForm" onSubmit={submit}>
        <RecordFields type={modal.type} form={modal.form} patients={data.patients} change={(key,value)=>setModal({...modal,form:{...modal.form,[key]:value}})}/>
        {modal.type==='appointments'&&modal.form.id&&<GoogleExport appointment={modal.form}/>}
        <div className="dialogActions">{modal.form.id&&<button type="button" className="danger iconBtn" aria-label="Eintrag löschen" onClick={()=>setModal({confirm:{type:modal.type,id:modal.form.id}})}><Trash2 size={18}/></button>}<button type="button" className="outline" onClick={()=>setModal(null)}>Abbrechen</button><button className="primary" disabled={working||modal.type!=='patients'&&!data.patients.length} type="submit">Speichern</button></div>
      </form>}
      {invoice&&<><div className="invoicePrint"><h3>{account.name}</h3><h2>Rechnung {invoice.number}</h2><p>{patient(invoice.patient)?.name} · {short(invoice.date)}</p><p>{invoice.title}</p><strong>{money(invoice.amount)}</strong><p>Status · {invoice.status}</p></div><div className="dialogActions"><button className="outline" onClick={()=>edit('invoices',invoice)}>Bearbeiten</button><button className="primary" onClick={()=>window.print()}><Printer size={16}/> Drucken</button></div></>}
      {modal.confirm&&<><p>Möchtest du diesen Eintrag dauerhaft löschen?</p><div className="dialogActions"><button className="outline" onClick={()=>setModal(null)}>Abbrechen</button><button className="primary dangerFill" disabled={working} onClick={()=>remove(modal.confirm.type,modal.confirm.id)}>Löschen</button></div></>}
      {modal.help&&<><p>Öffne unter <b>Patienten</b> eine Akte, um Fotos, Termine, Befunde und Rechnungen zu verwalten.</p><p>Unter <b>Einstellungen</b> findest du Google Kalender und SMS-Erinnerungen.</p>{account.demo&&<p className="demoNotice">Diese Demo ist für fiktive Daten vorgesehen.</p>}</>}
    </Dialog>}
    {toast&&<div className="toast" role="status">{toast}<button className="iconBtn" aria-label="Meldung schließen" onClick={()=>setToast('')}><X size={16}/></button></div>}
  </div>;
}
const documentationKinds={
  session:{label:'Sitzung',icon:MessagesSquare,color:'mint'},
  anamnesis:{label:'Anamnese',icon:ClipboardList,color:'blue'},
  diagnosis:{label:'Hypothese/Diagnose',icon:Lightbulb,color:'orange'}
};
function PatientPage({patient,data,refresh,edit,bookAppointment,openInvoice,upload,uploadPhoto,removePhoto,saveEntry,removeEntry,removeSessionPhoto,working,photoVersion}){
  const [newKind,setNewKind]=useState(null);
  const [selectedEntry,setSelectedEntry]=useState(null);
  useEffect(()=>{
    if(selectedEntry) focusTherapyEntry(selectedEntry);
  },[selectedEntry]);
  const [activePhoto,setActivePhoto]=useState(null);
  const photoTrigger=useRef(null);
  if(!patient) return <><a className="backLink" href="#patients"><ChevronLeft size={17}/> Alle Patienten</a><h1>Patientenakte nicht gefunden</h1></>;

  const appointments=data.appointments.filter(item=>item.patient===patient.id).map(item=>({...item,type:'appointments'}));
  const time=new Intl.DateTimeFormat('de-DE',{hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone:'Europe/Berlin'}).format();
  const isUpcoming=item=>item.date+item.time>today+time;
  const upcoming=appointments.filter(isUpcoming).sort(order);
  const past=appointments.filter(item=>!isUpcoming(item)).sort((a,b)=>order(b,a));
  const documentation=data.findings.filter(item=>item.patient===patient.id).map(item=>({...item,type:'findings'})).sort((a,b)=>order(b,a)||(b.created||0)-(a.created||0));
  const findings=documentation.filter(item=>item.kind!=='session');
  const sidebarAppointments=[...upcoming,...past];
  const photoGroups=[...documentation,...sidebarAppointments].sort((a,b)=>order(b,a)).map(item=>({
    item,photos:(data.sessionPhotos||[]).filter(photo=>photo.type===item.type&&photo.entry===item.id)
  })).filter(group=>group.photos.length);
  const detail=sidebarAppointments.find(item=>therapyEntryId(item)===selectedEntry);
  function openEntry(item){
    const id=therapyEntryId(item);
    if(document.getElementById(id)) focusTherapyEntry(id);
    else setSelectedEntry(id);
  }
  const profilePhotoUrl=patient.photo?'/api/photo/'+patient.id+'?v='+photoVersion:undefined;
  const viewerPhotos=activePhoto==='profile'
    ? (profilePhotoUrl?[{id:'profile',url:profilePhotoUrl,label:'Profilfoto von '+patient.name}]:[])
    : photoGroups.flatMap(({item,photos})=>photos.filter(photo=>photo.mime!=='application/pdf').map((photo,index)=>({
      id:photo.id,url:'/api/session-photos/'+photo.id,label:photo.label||item.title+' · Foto '+(index+1)
    })));
  function openPhoto(event,id){
    photoTrigger.current=event.currentTarget;
    setActivePhoto(id);
  }
  function closePhoto(){
    setActivePhoto(null);
    requestAnimationFrame(()=>photoTrigger.current?.focus());
  }
  const entryProps={saveEntry,removeEntry,upload,uploadPhoto,working,openPhoto};
  const invoices=data.invoices.filter(item=>item.patient===patient.id).sort((a,b)=>order(b,a));

  return <div className="patientPage">
    <a className="backLink" href="#patients"><ChevronLeft size={17}/> Alle Patienten</a>
    <section className="panel patientSummary">
      <div className="patientSummaryHead">
        {profilePhotoUrl?<button type="button" className="profilePhotoTrigger" aria-label="Profilfoto ansehen" onClick={event=>openPhoto(event,'profile')}><Avatar name={patient.name} photo={profilePhotoUrl}/></button>:<Avatar name={patient.name}/>}
        <div><h1>{patient.name}</h1><p>Aufgenommen am {short(patient.date)}</p></div>
        <button className="outline" onClick={()=>edit('patients',patient)}>Stammdaten bearbeiten</button>
      </div>
      <dl className="patientDetails">
        <div><dt>Telefon</dt><dd>{patient.phone?<a href={'tel:'+patient.phone}>{patient.phone}</a>:'—'}</dd></div>
        <div><dt>E-Mail</dt><dd>{patient.email?<a href={'mailto:'+patient.email}>{patient.email}</a>:'—'}</dd></div>
        <div><dt>Geburtsdatum</dt><dd>{short(patient.birth)}</dd></div>
        <div><dt>SMS-Einwilligung</dt><dd>{patient.sms?'Vorhanden':'Nicht hinterlegt'}</dd></div>
      </dl>
      <div className="photoActions">
        <PhotoCamera disabled={working} onPhoto={file=>uploadPhoto(file,patient.id)}/>
        <label className="outline upload"><Upload size={17}/> Datei wählen<input type="file" accept="image/*" disabled={working} onChange={e=>upload(e,patient.id)}/></label>
        {patient.photo&&<button className="iconBtn danger" aria-label="Foto entfernen" disabled={working} onClick={()=>removePhoto(patient.id)}><Trash2 size={17}/></button>}
      </div>
    </section>
    <div className="therapyLayout">
      <div className="therapyMain">
        <section className="panel">
          <PatientQuestionnaires patient={patient} api={api} Dialog={Dialog} onRefresh={refresh}>
            {({responses,openResponse,openHistory,actions,details:questionnaireDetails})=><>
              <div className="panelHead timelineHead">
                <h2>Verlauf</h2>
                <div className="timelineActions">
                  <button className="primary small" disabled={!!newKind} onClick={()=>setNewKind('session')}><MessagesSquare size={16} aria-hidden="true"/> Neue Sitzung</button>
                  <button className="outline small" disabled={!!newKind} onClick={()=>setNewKind('anamnesis')}><ClipboardList size={16} aria-hidden="true"/> Anamnese erfassen</button>
                  <button className="outline small" disabled={!!newKind} onClick={()=>setNewKind('diagnosis')}><Lightbulb size={16} aria-hidden="true"/> Hypothese/Diagnose erfassen</button>
                </div>
              </div>
              {newKind&&<div className="inlineNewEntry"><TherapyEntry key={newKind} item={{type:'findings',kind:newKind,patient:patient.id,date:today,title:newKind==='session'?'':documentationKinds[newKind].label,notes:''}}
                {...entryProps} finish={()=>setNewKind(null)}
                questionnaireActions={newKind==='anamnesis'&&<div className="anamnesisQuestionnaireActions" role="group" aria-label="Anamnese-Fragebogen">
                  <div className="questionnaireToolbar">{actions}</div>
                  {questionnaireDetails}
                </div>}/></div>}
              {documentation.length?<ol className="therapyHistory">{documentation.map(item=>{
                const response=responses.find(value=>value.entry===item.id);
                return <li key={item.type+item.id}><TherapyEntry item={item} {...entryProps}
                  attachments={(data.sessionPhotos||[]).filter(photo=>photo.type===item.type&&photo.entry===item.id&&(photo.label||item.kind==='anamnesis'))}
                  onViewResponse={response?()=>openResponse(response):undefined}
                  onViewHistory={item.kind==='anamnesis'?()=>openHistory(item.id):undefined}/></li>;
              })}</ol>:<p className="empty">Im Verlauf sind noch keine Einträge erfasst.</p>}
            </>}
          </PatientQuestionnaires>
        </section>
        {detail&&<section className="panel" aria-label="Detailansicht">
          <div className="panelHead"><h2>{detail.type==='findings'?'Befund':'Termin'}</h2><button className="iconBtn" type="button" aria-label="Detailansicht schließen" onClick={()=>setSelectedEntry(null)}><X size={18}/></button></div>
          <div className="inlineNewEntry"><TherapyEntry key={therapyEntryId(detail)} item={detail} {...entryProps}/></div>
        </section>}
      </div>
      <aside className="patientSidebar" aria-label="Patientenübersicht">
      <section className="panel sessionGallery" aria-label="Sitzungsfotos">
        <div className="panelHead"><h2>Sitzungsfotos</h2><Camera size={19}/></div>
        {photoGroups.length?photoGroups.map(({item,photos})=><section className="galleryGroup" key={item.type+item.id}>
          <h3>{item.title}</h3><time dateTime={item.date}>{short(item.date)}{item.time?' · '+item.time+' Uhr':''}</time>
          <div className="galleryGrid">{photos.map((photo,index)=>{
            const url='/api/session-photos/'+photo.id;
            const label=photo.label||item.title+' · Foto '+(index+1);
            return <div className="galleryPhoto" key={photo.id}>
              {photo.mime==='application/pdf'
                ?<a className="galleryPdf" href={url} target="_blank" rel="noreferrer" aria-label={label+' öffnen'}><FileText size={23}/><span>PDF</span></a>
                :<button type="button" className="galleryPhotoTrigger" onClick={event=>openPhoto(event,photo.id)}><img src={url} alt={label} loading="lazy"/></button>}
              <button type="button" className="iconBtn danger" disabled={working} aria-label={(photo.label||'Foto '+(index+1)+' aus '+item.title)+' entfernen'} onClick={()=>removeSessionPhoto(photo.id)}><Trash2 size={15}/></button>
            </div>;
          })}</div>
        </section>):<p className="empty">Noch keine Fotos zu Sitzungen. Lade ein Foto direkt beim passenden Eintrag hoch.</p>}
      </section>
      <PatientSidebarList title="Befunde" icon={FileText} items={findings} empty="Keine Befunde vorhanden." onOpen={openEntry}/>
      <PatientSidebarList title="Termine" icon={CalendarDays} items={sidebarAppointments} empty="Keine Termine vorhanden." onOpen={openEntry}
        action={<button className="primary small" onClick={()=>bookAppointment(patient.id)}><CalendarDays size={15}/> Neuen Termin vereinbaren</button>}/>
      <section className="panel" aria-label="Rechnungen">
        <div className="panelHead"><h2>Rechnungen</h2><button className="outline small" onClick={()=>edit('invoices',{patient:patient.id})}><Plus size={16}/> Neue Rechnung</button></div>
        {invoices.length?<div className="relatedRows">{invoices.map(item=><button key={item.id} className="patientRow" onClick={()=>openInvoice(item)}>{item.number} · {item.title}<span>{money(item.amount)}</span></button>)}</div>:<p className="empty">Keine Rechnungen vorhanden.</p>}
      </section>
      </aside>
    </div>
    {activePhoto&&<PhotoViewer photos={viewerPhotos} activeId={activePhoto} onChange={setActivePhoto} onClose={closePhoto}/>}
  </div>;
}
const therapyEntryId=item=>'therapy-entry-'+item.type+'-'+item.id;
function focusTherapyEntry(id){
  const entry=document.getElementById(id);
  entry?.focus({preventScroll:true});
  entry?.scrollIntoView({block:'start'});
}
function PatientSidebarList({title,icon:Icon,items,empty,onOpen,action}){
  return <section className="panel" aria-label={title}>
    <div className="panelHead patientSidebarHead"><h2>{title}</h2>{action||<Icon size={19}/>}</div>
    {items.length?<ul className="patientSidebarList">{items.map(item=><li key={item.id}>
      <button type="button" onClick={()=>onOpen(item)}>
        <span className="patientSidebarItem">
          <strong>{item.title}</strong>
          <span className="therapyMeta"><time dateTime={item.date+(item.time?'T'+item.time:'')}>{short(item.date)}{item.time?' · '+item.time+' Uhr':''}</time>{item.status&&<Status value={item.status}/>}</span>
        </span>
        <ChevronRight size={16}/>
      </button>
    </li>)}</ul>:<p className="empty">{empty}</p>}
  </section>;
}
function TherapyEntry({item,saveEntry,removeEntry,upload,uploadPhoto,working,finish,attachments=[],onViewResponse,onViewHistory,openPhoto,questionnaireActions}){
  const [details,setDetails]=useState(!item.id);
  const [draft,setDraft]=useState(item);
  const [confirmDelete,setConfirmDelete]=useState(false);
  const [pendingPhotos,setPendingPhotos]=useState([]);
  const isFinding=item.type==='findings';
  const kind=documentationKinds[item.kind];
  const Icon=kind?.icon||(isFinding?FileText:CalendarDays);
  const change=(key,value)=>setDraft(previous=>({...previous,[key]:value}));
  return <form className="therapyEntry" data-tone={kind?.color||(isFinding?'purple':'mint')} id={item.id?therapyEntryId(item):undefined} tabIndex={item.id?-1:undefined} onSubmit={event=>{
    event.preventDefault();
    saveEntry(item.type,draft,()=>{setDetails(false);finish?.();},pendingPhotos);
  }}>
    <div className="therapyEntryHead">
      <span className={'metricIcon '+(kind?.color||(isFinding?'purple':'mint'))}><Icon size={17} aria-hidden="true"/></span>
      <div className="therapyEntryHeading">
        <div className="therapyMeta">
          <span className="therapyEntryType">{isFinding?(kind?.label||'Befund'):'Termin'}</span>
          <time dateTime={item.date+(item.time?'T'+item.time:'')}>{short(item.date)}{item.time?' · '+item.time+' Uhr':''}</time>
          {!isFinding&&<Status value={item.status}/>}
        </div>
        <h3>{item.title||'Neue Sitzung'}</h3>
      </div>
      {item.id&&<button type="button" className="outline small" aria-expanded={details} onClick={()=>setDetails(!details)}>{details?'Details ausblenden':'Details bearbeiten'}</button>}
    </div>
    {questionnaireActions}
    {details&&<div className="formGrid recordForm inlineDetails">
      <label>{isFinding?'Titel':'Terminart'}<input required value={draft.title} onChange={event=>change('title',event.target.value)}/></label>
      <label>Datum<input type="date" required value={draft.date} onChange={event=>change('date',event.target.value)}/></label>
      {!isFinding&&<>
        <label>Uhrzeit<input type="time" required value={draft.time} onChange={event=>change('time',event.target.value)}/></label>
        <label>Dauer (Min.)<input type="number" min={5} max={480} required value={draft.duration} onChange={event=>change('duration',event.target.value)}/></label>
        <label>Status<select value={draft.status} onChange={event=>change('status',event.target.value)}>{['Bestätigt','Ausstehend','Abgesagt'].map(status=><option key={status}>{status}</option>)}</select></label>
        <label className="checkbox"><input type="checkbox" checked={draft.sms} onChange={event=>change('sms',event.target.checked)}/> SMS-Erinnerung</label>
      </>}
    </div>}
    <label className="therapyNotesLabel">{['anamnesis','diagnosis'].includes(item.kind)?kind?.label:'Therapieanmerkungen'}<textarea rows={6} required={item.kind==='diagnosis'} maxLength={20000} value={draft.notes||''} onChange={event=>change('notes',event.target.value)} placeholder={item.kind==='anamnesis'?'Beschwerden, Vorgeschichte und relevante Angaben …':item.kind==='diagnosis'?'Hypothese oder Diagnose mit Begründung …':'Beobachtungen, Maßnahmen und nächste Schritte …'}/></label>
    <div className="therapyEntryActions">
      <button className="primary small" disabled={working}>Speichern</button>
      {finish&&<button type="button" className="outline small" disabled={working} onClick={finish}>Abbrechen</button>}
      {!item.id&&item.kind==='anamnesis'&&<label className="outline small upload"><Upload size={16}/> Fotos hochladen<input type="file" accept="image/*" multiple disabled={working} onChange={event=>{
        const files=Array.from(event.target.files||[]);
        event.target.value='';
        setPendingPhotos(previous=>[...previous,...files]);
      }}/></label>}
      {item.id&&<>
        <PhotoCamera small disabled={working} onPhoto={file=>uploadPhoto(file,item.id,item.type)}/>
        <label className="outline small upload"><Upload size={16}/> Fotos hochladen<input type="file" accept="image/*" multiple disabled={working} onChange={event=>upload(event,item.id,item.type)}/></label>
        {details&&<button type="button" className="outline danger small" onClick={()=>setConfirmDelete(true)}>Eintrag löschen</button>}
      </>}
    </div>
    {pendingPhotos.length>0&&<ul className="pendingPhotos" aria-label="Ausgewählte Fotos">
      {pendingPhotos.map((file,index)=><li key={file.name+':'+index}>
        <span>{file.name}</span>
        <button type="button" className="iconBtn" disabled={working} aria-label={file.name+' aus der Auswahl entfernen'} onClick={()=>setPendingPhotos(previous=>previous.filter((_,position)=>position!==index))}><X size={15}/></button>
      </li>)}
    </ul>}
    {(attachments.length>0||onViewResponse||onViewHistory)&&<section className="timelineAttachments" aria-label="Fragebogen und Anhänge">
      <h4>Fragebogen und Anhänge</h4>
      {(onViewResponse||onViewHistory)&&<div className="therapyEntryActions">
        {onViewResponse&&<button type="button" className="outline small" onClick={onViewResponse}><ClipboardList size={16}/> Ausgefüllten Fragebogen ansehen</button>}
        {onViewHistory&&<button type="button" className="outline small" onClick={onViewHistory}><Clock3 size={16}/> Frühere Antworten ansehen</button>}
      </div>}
      {attachments.length>0&&<ul className="timelineAttachmentList">{attachments.map((attachment,index)=>{
        const url='/api/session-photos/'+attachment.id;
        const edition=attachment.label?.match(/(Kurzfassung|Langfassung)\.pdf$/)?.[1];
        return <li key={attachment.id}>{attachment.mime==='application/pdf'
          ?<a className="outline small" href={url} target="_blank" rel="noreferrer"><FileText size={16}/> {edition?'PDF – '+edition:'Anamnese-Fragebogen (PDF)'}</a>
          :<button className="timelineImage" type="button" onClick={event=>openPhoto(event,attachment.id)}><img src={url} alt="" loading="lazy"/><span>{attachment.label||'Foto '+(index+1)}</span></button>}</li>;
      })}</ul>}
    </section>}
    {confirmDelete&&details&&<div className="therapyEntryActions">
      <span className="therapyMeta">Eintrag und zugehörige Fotos dauerhaft löschen?</span>
      <button type="button" className="primary dangerFill small" disabled={working} onClick={()=>removeEntry(item.type,item.id)}>Löschen</button>
      <button type="button" className="outline small" onClick={()=>setConfirmDelete(false)}>Abbrechen</button>
    </div>}
  </form>;
}
function Brand(){return <div className="brand"><span><Activity size={24} strokeWidth={2.5}/></span><b>Praxisraum<small>PRAXISVERWALTUNG</small></b></div>;}
function Metric({icon:Icon,color,label,value,detail,onClick}){
  return <button className="metric panel" onClick={onClick}><div className="metricTop"><span className={'metricIcon '+color}><Icon size={20}/></span><MoveUpRight size={15} className="metricArrow"/></div><span className="metricLabel">{label}</span><strong>{value}</strong><small>{detail}</small></button>;
}
function RecordFields({type,form,patients,change}){
  const input=(key,label,options={})=><label>{label}<input value={form[key]??''} onChange={e=>change(key,e.target.value)} {...options}/></label>;
  const select=(key,label,options)=><label>{label}<select required value={form[key]||''} onChange={e=>change(key,e.target.value)}>{options}</select></label>;
  const checkbox=(label)=><label className="checkbox"><input type="checkbox" checked={form.sms} onChange={e=>change('sms',e.target.checked)}/>{label}</label>;
  if(type==='patients')return <>{input('name','Vollständiger Name',{required:true,maxLength:150})}<div className="formGrid">{input('email','E-Mail',{type:'email'})}{input('phone','Telefon (z. B. +491701234567)',{type:'tel'})}</div>{input('birth','Geburtsdatum',{type:'date',max:today})}{checkbox('Einwilligung für SMS-Erinnerungen liegt vor')}</>;
  const statuses=type==='appointments'?['Bestätigt','Ausstehend','Abgesagt']:['Offen','Bezahlt','Storniert'];
  return <>{select('patient','Patient',[<option key="" value="">Patient auswählen</option>,...patients.map(p=><option key={p.id} value={p.id}>{p.name}</option>)])}{!patients.length&&<p>Lege zuerst einen Patienten an.</p>}
    {type==='appointments'?<><label>Terminart<input list="appointmentKinds" required value={form.title} onChange={e=>change('title',e.target.value)}/><datalist id="appointmentKinds"><option value="Einzeltherapie"/><option value="Erstgespräch"/><option value="Verlaufsgespräch"/></datalist></label><div className="formGrid">{input('date','Datum',{type:'date',required:true})}{input('time','Uhrzeit',{type:'time',required:true})}{input('duration','Dauer (Min.)',{type:'number',min:5,max:480,required:true})}{select('status','Status',statuses.map(s=><option key={s}>{s}</option>))}</div>{checkbox('SMS-Erinnerung für diesen Termin planen')}</>:<>
      {input('title',type==='findings'?'Titel':'Leistung',{required:true})}<div className="formGrid">{input('date','Datum',{type:'date',required:true})}{type==='invoices'&&input('amount','Betrag (€)',{type:'number',min:0.01,max:1000000,step:0.01,required:true})}</div>
      {type==='findings'?<label>Befund und Verlauf<textarea rows={6} value={form.notes} onChange={e=>change('notes',e.target.value)} required/></label>:select('status','Status',statuses.map(s=><option key={s}>{s}</option>))}
    </>}
  </>;
}
function GoogleExport({appointment:a}){
  if(!a.date||!a.time||!Number(a.duration))return null;
  const from=a.date.replaceAll('-','')+'T'+a.time.replace(':','')+'00';
  const date=new Date(a.date+'T'+a.time+':00Z');date.setUTCMinutes(date.getUTCMinutes()+Number(a.duration));
  const to=date.toISOString().slice(0,19).replace(/[-:]/g,'');
  const params=new URLSearchParams({action:'TEMPLATE',text:'Praxistermin',dates:from+'/'+to,ctz:'Europe/Berlin'});
  return <a className="textBtn" href={'https://calendar.google.com/calendar/render?'+params} target="_blank" rel="noreferrer">In Google Kalender übernehmen <MoveUpRight size={14}/></a>;
}
function Root(){
  const directPage=/^\/fragebogen\/?$/.test(location.pathname);
  const [route,setRoute]=useState(currentRoute);
  useEffect(()=>{
    const update=()=>setRoute(currentRoute());
    window.addEventListener('hashchange',update);
    return ()=>window.removeEventListener('hashchange',update);
  },[]);
  const legacyPage=/^fragebogen(?:\/|$)/.test(route);
  const code=directPage?new URLSearchParams(location.search).get('code'):route.split('/')[1];
  const token=/^[A-Za-z0-9_-]{43}$/.test(code||'')?code:null;
  return directPage||legacyPage?<PublicQuestionnaire key={token} token={token} api={api} Brand={Brand}/>:<App/>;
}
createRoot(document.getElementById('root')).render(<Root/>);
