import {allowedRecipients} from '../mail-policy.js';
import {MailComposer,SentMail,PatientPdfPassword,PublicDownload} from './fake-mail.jsx';
import {BillingScheduleSettings,UnbilledServices} from './billing-schedule.jsx';
import {appointmentsWithoutProtocol} from '../appointment-documentation.js';
import {InvoiceDraftEditor} from './invoice-draft-editor.jsx';
import {InvoicePreview} from './invoice-preview.jsx';
import {InvoiceSettings} from './invoice-settings.jsx';
import {CardPaymentSettings,CardPayment} from './card-payments.jsx';
import {prescriptionService,prescriptionTypes,selectablePrescriptionTypes} from '../prescription-types.js';
import {PrescriptionPanel} from './prescriptions.jsx';
import {PatientDocuments,PatientImport} from './documents.jsx';
import {patientNumberLabel} from '../payment-qr.js';
import React,{useCallback,useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {Download, NotebookText, ClipboardPen, SwitchCamera, MessagesSquare, ClipboardList, Lightbulb, Landmark, Activity, ArrowRight, Bell, CalendarDays, Camera, Check, ChevronDown, ChevronLeft, ChevronRight, Clock3, FileText, LayoutDashboard, LogOut, Mail, Maximize, Menu, Plus, Receipt, Search, Settings, Users, X, MoveUpRight, CircleHelp, PanelTop, ChevronFirst, ChevronLast, Pin, PinOff, Upload, Tags, Trash2, UserCog, KeyRound} from 'lucide-react';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import '@fontsource/manrope/latin-600.css';
import '@fontsource/manrope/latin-700.css';
import '@fontsource/manrope/latin-800.css';
import './style.css';
import {compareInvoicesDescending,invoiceState,invoiceTitle,isDraftInvoice,isIssuedInvoice,invoicedSessionIds,draftSessionIds,isBillableSession,sessionDurations,defaultSessionDuration,sessionStart} from '../invoice-units.js';
import {BankSettings, OutstandingCard, PatientBalance, PatientPayments, PatientReceiptSidebar, PaymentReceipts, formatCents, invoicePaymentStatus, usePatientInvoiceSummary} from './banking.jsx';
import {defaultTherapyType,therapyTypes,positionModes} from '../tariff-types.js';
import {TariffSettings,InvoiceDraftNotes,InvoicePositionTable,InvoiceQuote} from './tariffs.jsx';
import {QuestionnaireBuilder,PatientQuestionnaires,PublicQuestionnaire} from './questionnaire.jsx';
import {AccountPage,PasswordChangeScreen,UsersPage,MfaRequiredScreen,SetupScreen} from './users.jsx';
import {UnlockScreen,RecoveryKey} from './encryption.jsx';

const nav=[['home','Übersicht',LayoutDashboard],['calendar','Kalender',CalendarDays],['patients','Patienten',Users],['findings','Befunde',FileText],['invoices','Rechnungen',Receipt],['receipts','Zahlungseingänge',Landmark],['reminders','Erinnerungen',Bell],['questionnaire','Anamnese-Fragebogen',ClipboardPen],['tariffs','Tarifverwaltung',Tags],['mail','Mail-Ausgang',Mail],['settings','Einstellungen',Settings],['users','Benutzer & Rollen',UserCog],['account','Mein Konto',KeyRound]];
// Welche Berechtigung eine Seite braucht; die Prüfung selbst macht der Server.
const pagePermissions={calendar:'patients',patients:'patients',reminders:'patients',findings:'clinical',invoices:'billing',receipts:'billing',mail:'billing',questionnaire:'settings',tariffs:'settings',settings:'settings',users:'users'};
const allowedPage=(account,id)=>!pagePermissions[id]||Boolean(account?.permissions?.includes(pagePermissions[id]));
const compactPrescription=(entry,services=entry.services)=>(entry.date?short(entry.date):'Datum fehlt')+' '+services
  .map(service=>service.units+' × '+prescriptionTypes[service.therapy]+' à '+service.duration+' min').join(' + ');
function PrescriptionDurationWarning({duration,prescription}){
  if(!(duration>0&&prescription?.duration>0)||duration===prescription.duration)return null;
  return <span className="therapyDurationWarning">Dauer weicht ab · Verordnung: {prescription.duration} min</span>;
}
const patientUrl=id=>'#patients/'+id;
const canDeletePatient=(data,id)=>![...data.findings,...data.invoices].some(item=>item.patient===id)
  &&!data.sessionPhotos?.some(photo=>photo.type==='patients'&&photo.entry===id);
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
  // Gesperrte Praxis (z. B. nach einem Neustart des Servers): Entsperren anzeigen.
  if(res.status===423) window.dispatchEvent(new Event('praxis-locked'));
  // Zwei-Faktor-Pflicht wurde eingeschaltet: Einrichtung anzeigen.
  if(res.status===403&&result.mfaSetup) window.dispatchEvent(new Event('praxis-mfa-setup'));
  if(!res.ok) throw Object.assign(Error(result.error||'Die Anfrage ist fehlgeschlagen.'),{status:res.status,result});
  return result;
}
function Avatar({name,color='purple',photo}){
  return <span className={'avatar '+color}>{photo?<img src={photo} alt=""/>:initials(name)}</span>;
}
function Status({value}){
  const color=['Bezahlt','Ausgestellt','An Anbieter übergeben'].includes(value)?'mint':['Storniert','Versand fehlgeschlagen'].includes(value)?'pink':'orange';
  return <span className={'status '+color}><i/>{value}</span>;
}
function Dialog({title,onClose,onEscape=onClose,children,className,onKeyDown}){
  const ref=useRef();
  useEffect(()=>{
    const dialog=ref.current;
    dialog.showModal();
    const previous=document.body.style.overflow;
    document.body.style.overflow='hidden';
    return ()=>{document.body.style.overflow=previous;};
  },[]);
  return <dialog ref={ref} className={className} aria-label={title} onKeyDown={onKeyDown} onCancel={e=>{e.preventDefault();onEscape();}} onClick={e=>{if(e.target===ref.current)onClose();}}>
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
function Calendar({appointments,patients,onEdit,onAdd,google,onError,booking=false,working=false}){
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
  const all=appointments.filter(a=>!a.cancelled&&dates.includes(a.date));
  const minHour=Math.min(8,...all.map(a=>Math.floor(minutes(a.time)/60)));
  const maxHour=Math.min(24,Math.max(17,...all.map(a=>Math.ceil((minutes(a.time)+a.duration)/60))));
  const rows=Array.from({length:maxHour-minHour},(_,i)=>minHour+i);
  const hourHeight=58;
  const height=rows.length*hourHeight;
  const timeFormat=new Intl.DateTimeFormat('de-DE',{hour:'2-digit',minute:'2-digit',timeZone:'Europe/Berlin',hourCycle:'h23'});
  const currentTime=timeFormat.format(new Date());
  function overlapsBooking(date,hour){
    const localMinute=(date,time)=>Date.parse(date+'T00:00:00Z')/60000+minutes(time);
    const from=localMinute(date,clockFrom(hour*60));
    const to=from+quickAppointmentDuration;
    const intersects=(start,end)=>start<to&&end>from;
    return appointments.some(item=>{
      if(item.cancelled)return false;
      const start=localMinute(item.date,item.time);
      return intersects(start,start+item.duration);
    })||(google&&busy.some(item=>{
      const start=new Date(item.start),end=new Date(item.end);
      return intersects(localMinute(localDate.format(start),timeFormat.format(start)),localMinute(localDate.format(end),timeFormat.format(end)));
    }));
  }
  return <section className="panel calendarPanel">
    <div className="panelHead calendarHead"><div><h2>Wochenansicht</h2><p>{format(first,{day:'numeric',month:first.slice(0,7)===last.slice(0,7)?undefined:'long'})} – {format(last,{day:'numeric',month:'long',year:'numeric'})}</p></div><div className="calendarControls"><button className="outline small" onClick={()=>setOffset(0)}>Heute</button><div className="arrows"><button aria-label="Vorherige Woche" onClick={()=>setOffset(offset-1)}><ChevronLeft size={16}/></button><button aria-label="Nächste Woche" onClick={()=>setOffset(offset+1)}><ChevronRight size={16}/></button></div></div></div>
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
          return <div key={a.id} className="event mint" style={{top:(minutes(a.time)/60-minHour)*hourHeight+2,height:Math.max(21,a.duration/60*hourHeight-2),left:'calc('+position/overlap.length*100+'% + 4px)',right:'calc('+(1-(position+1)/overlap.length)*100+'% + 4px)'}}>{booking?<><strong className="patientLink">{patients.find(p=>p.id===a.patient)?.name||'Patient'}</strong><span>{a.time} · {a.duration} Min.</span></>:<><a className="patientLink" href={patientUrl(a.patient)}>{patients.find(p=>p.id===a.patient)?.name||'Patient'}</a><button className="appointmentLink" aria-label={'Termin bearbeiten: '+(patients.find(p=>p.id===a.patient)?.name||'Patient')+' am '+short(a.date)+' um '+a.time} onClick={()=>onEdit(a)}>{a.time} · {a.duration} Min.</button></>}</div>;
        })}
      </div>)}
    </div></div>
    <div className="calendarFoot"><button className="textBtn" onClick={()=>setWeekend(!weekend)}>{weekend?'Mo–Fr':'Wochenende'}</button></div>
  </section>;
}
function App(){
  const invoicePdfButton=useRef(null);
  const invoiceMailButton=useRef(null);
  const [account,setAccount]=useState(null), [ready,setReady]=useState(false), [demoAvailable,setDemoAvailable]=useState(false);
  const [data,setData]=useState(blank), [route,setRoute]=useState(currentRoute), [photoVersion,setPhotoVersion]=useState(0), [modal,setModal]=useState(null), [error,setError]=useState(''), [toast,setToast]=useState('');
  const [navigationCollapsed,setNavigationCollapsed]=useState(false);
  const [query,setQuery]=useState(''), [search,setSearch]=useState(false), [menu,setMenu]=useState(false), [profile,setProfile]=useState(false), [working,setWorking]=useState(false);
  const [section,patientId,patientView,appointmentId]=route.split('/');
  const protocolAppointment=patientView==='protokoll'?data.appointments.find(item=>item.id===appointmentId&&item.patient===patientId&&!item.cancelled):undefined;
  const [outstanding,setOutstanding]=useState(null), [outstandingError,setOutstandingError]=useState('');
  const [mfaStep,setMfaStep]=useState(false);
  const [server,setServer]=useState({});
  const page=nav.some(([id])=>id===section)&&allowedPage(account,section)?section:'home';
  const visibleNav=nav.filter(([id])=>allowedPage(account,id));
  useEffect(()=>{
    if(page!=='home'||!account||account.mustChangePassword||account.locked||account.mfaSetupRequired)return;
    let active=true;
    setOutstandingError('');
    api('banking/outstanding').then(items=>{if(active)setOutstanding(items);}).catch(cause=>{if(active)setOutstandingError(cause.message);});
    return ()=>{active=false;};
  },[page,account,data]);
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
    setServer({profile:result.profile,singlePractice:result.singlePractice,practice:result.practice,setup:result.setup});
    if(!result.account&&result.demoAvailable&&autoDemo){
      await api('demo','POST',{});
      result=await api('session');
      if(!result.account) throw Error('Die Demo-Sitzung wurde nicht gespeichert. Öffne den direkten Vorschau-Link in einem eigenen Tab und erlaube Cookies für diese Seite.');
    }
    setAccount(result.account);
    if(result.account&&!result.account.mustChangePassword&&!result.account.locked&&!result.account.mfaSetupRequired) await refresh();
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
  useEffect(()=>{
    const locked=()=>setAccount(previous=>previous&&{...previous,locked:true});
    const mfa=()=>setAccount(previous=>previous&&{...previous,mfaSetupRequired:true});
    window.addEventListener('praxis-locked',locked);
    window.addEventListener('praxis-mfa-setup',mfa);
    return ()=>{window.removeEventListener('praxis-locked',locked);window.removeEventListener('praxis-mfa-setup',mfa);};
  },[]);
  useEffect(()=>{if(!toast)return;const id=setTimeout(()=>setToast(''),4000);return ()=>clearTimeout(id);},[toast]);
  const patient=id=>data.patients.find(p=>p.id===id);
  const practiceName=data.settings.practiceName||account?.name;
  const therapistName=data.settings.therapistName||account?.user||'';
  const agendaToday=localDate.format();
  const todayAppointments=data.appointments.filter(item=>!item.cancelled&&item.date===agendaToday);
  const reminders=data.appointments.filter(item=>!item.cancelled&&(item.sms||item.smsStatus)).sort(order);
  const notify=message=>setToast(message);
  function edit(type,item={}){
    setError('');
    const defaults={patients:{name:'',phone:'',email:'',birth:'',sms:false,iban:''},appointments:{date:today,time:'09:00',title:'Einzeltherapie',duration:50,sms:false},findings:{date:today,title:'',notes:''},invoices:{date:today,title:'Physiotherapie',amount:'',status:'Entwurf',sessionIds:[],prescription:'',positionMode:'grouped'}};
    setModal({type,form:{...defaults[type],...item,...(type==='patients'?{emailConsent:allowedRecipients(item).length>0}:{})}});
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
    let saved;
    perform(async()=>{saved=await api('records/'+modal.type,'POST',modal.form);await refresh();},()=>{
      setModal(modal.type==='invoices'?{invoice:saved}:null);
      notify(modal.type==='invoices'?'Entwurf gespeichert.':'Gespeichert.');
    });
  }
  function applyInvoiceAction(invoice,action){
    let updated;
    perform(async()=>{
      updated=await api('invoices/'+encodeURIComponent(invoice.id)+'/'+action,'POST');
      await refresh();
    },()=>{
      setModal({invoice:updated});
      notify({issue:'Rechnung ausgestellt.',cancel:'Beleg storniert.',credit:'Gutschrift ausgestellt.'}[action]);
    });
  }
  function confirmInvoiceDraftDeletion(invoice){
    setError('');
    setModal({invoice,invoiceAction:'delete'});
  }
  function confirmPatientDeletion(item){
    setError('');
    setModal({confirm:{type:'patients',id:item.id,title:item.name}});
  }
  function remove(type,id){
    perform(async()=>{await api('records/'+type+'/'+id,'DELETE');await refresh();},()=>{
      setModal(null);
      if(type==='patients'&&patientId===id)navigate('patients');
      notify({patients:'Patientenakte gelöscht.',invoices:'Rechnungsentwurf gelöscht.'}[type]||'Eintrag gelöscht.');
    });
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
    let result,saved;
    perform(async()=>{
      saved=await api('records/'+type,'POST',entry);
      if(photos.length)result=await storePhotos(photos,saved.id,type);
      await refresh();
    },()=>{
      done(saved);
      notify('Eintrag gespeichert.'+(result?' '+result.message:''));
    });
  }
  async function logout(){
    await perform(()=>api('logout','POST'),()=>{rememberSignOut(true);setAccount(null);setData(blank);setOutstanding(null);navigate('home');setProfile(false);});
  }
  const actionLabels={home:'Neuer Termin',calendar:'Neuer Termin',patients:'Patient hinzufügen',findings:'Befund erstellen',invoices:'Rechnung erstellen'};
  const actionType=['home','calendar'].includes(page)?'appointments':page;
  const searchResults=data.patients.filter(p=>p.name.toLowerCase().includes(query.trim().toLowerCase())||(query.trim().length>1&&patientNumberLabel(p.number).toLowerCase()===query.trim().toLowerCase()));
  if(!ready)return <div className="loading"><Brand/><p>Praxis wird geladen …</p></div>;
  if(!account&&server.setup)return <SetupScreen api={api} setup={server.setup} profile={server.profile} Brand={Brand} RecoveryKey={RecoveryKey} onDone={()=>{rememberSignOut(false);return load(false);}}/>;
  if(!account)return <div className="loading"><Brand/><form className="panel login" onSubmit={e=>{e.preventDefault();const values=Object.fromEntries(new FormData(e.currentTarget));perform(async()=>{try{await api('login','POST',values);}catch(cause){if(cause.result?.mfaRequired)setMfaStep(true);throw cause;}setMfaStep(false);rememberSignOut(false);await load(false);});}}><h1>{server.practice?server.practice.name:'Praxis anmelden'}</h1>{server.practice&&<p>Anmelden</p>}{!server.singlePractice&&<label>Praxiskennung<input name="slug" required autoComplete="organization"/></label>}<label>Benutzername<input name="user" required autoComplete="username"/></label><label>Passwort<input type="password" name="password" required autoComplete="current-password"/></label>{mfaStep&&<label>Code aus der Authenticator-App<input name="code" required autoFocus inputMode="numeric" autoComplete="one-time-code"/></label>}{error&&<p className="error">{error}</p>}<button className="primary" disabled={working}>Anmelden</button>{demoAvailable&&<button type="button" className="outline" disabled={working} onClick={()=>perform(async()=>{rememberSignOut(false);await load(true);})}>Demo öffnen</button>}</form></div>;
  if(account.mustChangePassword)return <PasswordChangeScreen api={api} account={account} Brand={Brand} onChanged={()=>load(false)} onLogout={logout}/>;
  if(account.mfaSetupRequired)return <MfaRequiredScreen api={api} account={account} Brand={Brand} onChanged={()=>load(false)} onLogout={logout}/>;
  if(account.locked)return <UnlockScreen api={api} account={account} Brand={Brand} onUnlocked={()=>load(false)} onLogout={logout}/>;
  const calendar=<Calendar key={page} appointments={data.appointments} patients={data.patients} onEdit={a=>edit('appointments',a)} onAdd={(date,time)=>edit('appointments',{date,time})} google={data.settings.googleConnected} onError={notify}/>;
  const activePatient=page==='patients'&&patientId?patient(patientId):null;
  const invoice=modal?.invoice;
  const draftInvoice=invoice&&isDraftInvoice(invoice);
  const hasCredit=invoice&&data.invoices.some(item=>item.creditFor===invoice.id&&isIssuedInvoice(item));
  const correctable=invoice&&isIssuedInvoice(invoice)&&!hasCredit;
  return <div className="shell" data-navigation-collapsed={navigationCollapsed}>
    {menu&&<button aria-label="Menü schließen" className="mobileOverlay" onClick={()=>setMenu(false)}/>}
    <aside id="practice-sidebar" className={'sidebar '+(menu?'visible':'')}>
      <div className="sidebarHeader">
        <Brand/>
        <button type="button" className="iconBtn desktopNavigationToggle" aria-controls="practice-sidebar"
          aria-expanded={!navigationCollapsed} aria-label={navigationCollapsed?'Menü ausklappen':'Menü einklappen'}
          onClick={()=>setNavigationCollapsed(collapsed=>!collapsed)}>
          {navigationCollapsed?<ChevronLast size={18}/>:<ChevronFirst size={18}/>}
        </button>
      </div>
      <div className="workspace"><span className="workspaceIcon"><PanelTop size={18}/></span><div><b>{practiceName}</b><small>{account.demo?'Demo-Praxis':'Arbeitsbereich'}</small></div></div>
      <nav aria-label="Hauptnavigation"><small className="navLabel">ARBEITSBEREICH</small>{visibleNav.filter(([id])=>!['findings','questionnaire','tariffs','mail','settings','users','account'].includes(id)).map(([id,label,Icon])=><button key={id} aria-label={label} title={label} className={page===id?'active':''} aria-current={page===id?'page':undefined} onClick={()=>navigate(id)}><Icon size={19}/><span className="navText">{label}</span>{id===page&&<span className="navDot"/>}</button>)}
      <small className="navLabel second">VERWALTUNG</small>
      {visibleNav.filter(([id])=>['questionnaire','tariffs','mail','settings','users'].includes(id)).map(([id,label,Icon])=><button key={id} aria-label={label} title={label} className={page===id?'active':''} aria-current={page===id?'page':undefined} onClick={()=>navigate(id)}><Icon size={19}/><span className="navText">{label}</span></button>)}</nav>
      <div className="sidebarBottom"><button className="help" aria-label="Hilfe & Informationen" title="Hilfe & Informationen" onClick={()=>setModal({help:true})}><CircleHelp size={18}/><span className="navText">Hilfe & Informationen</span></button><button className="profile" aria-label="Profilmenü" title="Profilmenü" aria-expanded={profile} onClick={()=>setProfile(!profile)}><Avatar name={therapistName} color="pink"/><span><b>{therapistName}</b><small>{account.roleLabel}</small></span><ChevronDown size={16}/></button>{profile&&<div className="profileMenu"><button className="outline" aria-label="Mein Konto" title="Mein Konto" onClick={()=>navigate('account')}><KeyRound size={16}/><span className="navText">Mein Konto</span></button><button className="outline" aria-label="Abmelden" title="Abmelden" onClick={logout}><LogOut size={16}/><span className="navText">Abmelden</span></button></div>}</div>
    </aside>
    <div className="appMain">
      <header className="topbar"><div className="crumb"><button className="iconBtn menuToggle" aria-label="Menü öffnen" onClick={()=>setMenu(true)}><Menu size={22}/></button>
        <span>Praxis</span><ChevronRight size={14}/><b>{nav.find(item=>item[0]===page)?.[1]}</b></div><div className="topActions"><button className="searchButton" aria-label="Patienten suchen" onClick={()=>{setQuery('');setSearch(true);}}><Search size={17}/><span>Suche …</span><kbd>⌘ K</kbd></button><button className="iconBtn bell" aria-label="Erinnerungen öffnen" onClick={()=>navigate('reminders')}><Bell size={20}/><i/></button></div></header>
      <main>
        {page==='account'?<AccountPage api={api} account={account} onChanged={()=>load(false)}/>:page==='users'?<UsersPage api={api} Dialog={Dialog} account={account} notify={notify}/>:page==='receipts'?<PaymentReceipts api={api} Dialog={Dialog} patients={data.patients}/>:page==='mail'?<SentMail api={api} Dialog={Dialog}/>:page==='tariffs'?<TariffSettings api={api} today={today} onSaved={refresh}/>:page==='questionnaire'?<QuestionnaireBuilder api={api}/>:page==='patients'&&patientId&&patientView==='zahlungen'?<PatientPayments key={patientId} api={api} patientId={patientId} revision={data.invoices} openInvoice={item=>setModal({invoice:{...item,displayStatus:invoicePaymentStatus(item,item)}})}/>:page==='patients'&&patientId?<PatientPage billing={account.permissions.includes('billing')} clinical={account.permissions.includes('clinical')} key={protocolAppointment?protocolAppointment.id:patientId} protocolAppointment={protocolAppointment} patient={activePatient} data={data} refresh={refresh} edit={edit} bookAppointment={id=>{setError('');setModal({booking:id});}} openInvoice={item=>setModal({invoice:item})}
          saveEntry={savePatientEntry} removePatient={confirmPatientDeletion} removeInvoiceDraft={confirmInvoiceDraftDeletion}
          removeEntry={item=>{setError('');setModal({confirm:{type:item.type,id:item.id,title:item.kind==='session'?'Behandlung vom '+short(item.date):item.title}});}}
          removeSessionPhoto={id=>perform(async()=>{await api('session-photos/'+id,'DELETE');await refresh();},()=>notify('Foto entfernt.'))}
          upload={upload} uploadPhoto={uploadPhoto} working={working} photoVersion={photoVersion}
          removePhoto={id=>perform(async()=>{await api('photo/'+id,'DELETE');await refresh();},()=>notify('Foto entfernt.'))}/>:page==='home'?<>
          <section className="hero"><div className="heroArt" aria-hidden="true"><div className="halo halo1"/><div className="halo halo2"/><div className="heroCalendar"><div className="heroCalTop"><i/><i/></div><div className="heroCalGrid">{Array.from({length:9},(_,i)=><i key={i}/>)}</div></div><div className="heroCheck"><Check size={25} strokeWidth={2.6}/></div><span className="spark spark1">✦</span><span className="spark spark2">✦</span></div>
            <div className="heroContent"><div className="heroDate"><CalendarDays size={15}/>{format(agendaToday,{weekday:'long',day:'numeric',month:'long',year:'numeric'})}</div><h1>Hallo, {therapistName.split(/\s+/)[0]}!</h1><p>{todayAppointments.length?<>Du hast heute <strong>{todayAppointments.length} {todayAppointments.length===1?'Termin':'Termine'}</strong>. Hier ist dein Praxisüberblick.</>:'Hier ist dein Praxisüberblick. Heute sind keine Termine geplant.'}</p><button className="primary" onClick={()=>edit('appointments',{date:agendaToday})}><Plus size={19}/> Neuer Termin</button></div>
          </section>
          <AppointmentAgenda appointments={data.appointments} patient={patient} edit={item=>edit('appointments',item)}/>
          <MissingProtocols appointments={data.appointments} sessions={data.findings} patients={data.patients}
            onDelete={item=>{setError('');setModal({confirm:{type:'appointments',id:item.id,title:'Termin vom '+short(item.date)+' um '+item.time+' Uhr'}});}}/>
          <div className="dashboardBilling">
            <OutstandingCard items={outstanding} error={outstandingError} api={api} onImport={refresh}/>
            <UnbilledServices api={api} revision={data} openInvoice={invoice=>setModal({invoice})} createInvoice={item=>edit('invoices',{patient:item.id,sessionIds:item.sessionIds})}/>
          </div>
        </>:<>
          <div className="pageHead"><div><h1>{nav.find(item=>item[0]===page)?.[1]}</h1><p>{{calendar:'Plane die Termine deiner Praxis.',patients:'Verwalte Patientenakten und Kontaktdaten.',findings:'Dokumentiere Befunde und Therapieverläufe.',invoices:'Behalte Rechnungen und Zahlungen im Blick.',reminders:'Verwalte SMS-Erinnerungen für geplante Termine.',settings:'Verwalte Integrationen für deine Praxis.'}[page]}</p></div>{actionLabels[page]&&<button className="primary" onClick={()=>edit(actionType)}><Plus size={18}/>{actionLabels[page]}</button>}</div>
          {page==='calendar'&&calendar}
          {page==='patients'&&<section className="panel tablePanel"><div className="panelHead"><h2>Alle Patienten <span className="count">{data.patients.length}</span></h2><label className="filter"><Search size={17}/><input aria-label="Patienten filtern" placeholder="Patienten filtern" value={query} onChange={e=>setQuery(e.target.value)}/></label></div><div className="tableScroll"><table><thead><tr><th>Name</th><th>E-Mail</th><th>Telefon</th><th>Aufgenommen am</th><th aria-label="Aktion"/></tr></thead><tbody>{searchResults.map((p,i)=><tr key={p.id}><td><a className="personLink" href={patientUrl(p.id)}><Avatar name={p.name} color={colors[i%colors.length]} photo={p.photo?'/api/photo/'+p.id:undefined}/>{p.name}</a></td><td>{p.email||'—'}</td><td>{p.phone||'—'}</td><td>{short(p.date)}</td><td><a className="iconBtn" aria-label={'Akte öffnen: '+p.name} href={patientUrl(p.id)}><ChevronRight size={18}/></a></td></tr>)}</tbody></table></div>{!searchResults.length&&<p className="empty">Keine Patienten gefunden.</p>}</section>}
          {['findings','invoices'].includes(page)&&<section className="panel tablePanel"><div className="panelHead"><h2>{page==='invoices'?'Alle Rechnungen':'Alle Befunde'} <span className="count">{data[page].length}</span></h2>{page==='invoices'&&<a className="outline small" href="/api/invoices/export.csv" download><Download size={15}/> Als CSV exportieren</a>}</div><div className="tableScroll"><table><thead><tr><th>{page==='invoices'?'Rechnung':'Befund'}</th><th>Patient</th><th>Datum</th>{page==='invoices'&&<><th>Betrag</th><th>Status</th></>}<th aria-label="Aktion"/></tr></thead><tbody>{[...data[page]].sort(page==='invoices'?compareInvoicesDescending:(a,b)=>order(b,a)).map(item=><tr key={item.id}><td><button className="personLink" onClick={()=>page==='invoices'?setModal({invoice:item}):edit(page,item)}>{page==='invoices'&&!isDraftInvoice(item)?(item.creditFor?'Gutschrift ':'')+item.number+' · ':''}{item.title}</button></td><td><a className="patientLink" href={patientUrl(item.patient)}>{patient(item.patient)?.name}</a></td><td>{short(item.date)}</td>{page==='invoices'&&<><td>{money(item.amount)}</td><td><Status value={invoiceState(item)}/></td></>}<td><button className="iconBtn" aria-label={page==='invoices'?'Rechnung öffnen':'Bearbeiten'} onClick={()=>page==='invoices'?setModal({invoice:item}):edit(page,item)}><ChevronRight size={18}/></button></td></tr>)}</tbody></table></div>{!data[page].length&&<p className="empty">Es wurden noch keine Einträge angelegt.</p>}</section>}
          {page==='reminders'&&<section className="panel"><div className="panelHead"><div><h2>Termin-Erinnerungen</h2><p>Versand innerhalb von 24 Stunden vor geplanten Terminen mit SMS-Einwilligung.</p></div><Status value={data.settings.smsActive?'Aktiv':'Inaktiv'}/></div><div className="tableScroll"><table><thead><tr><th>Termin</th><th>Patient</th><th>Versandstatus</th></tr></thead><tbody>{reminders.map(a=><tr key={a.id}><td><button className="personLink" onClick={()=>edit('appointments',a)}>{short(a.date)} · {a.time}</button></td><td><a className="patientLink" href={patientUrl(a.patient)}>{patient(a.patient)?.name}</a></td><td><Status value={a.smsStatus||(!patient(a.patient)?.sms?'Einwilligung fehlt':a.date<today?'Termin vergangen':!data.settings.smsActive?'Versand inaktiv':'Geplant')}/></td></tr>)}</tbody></table></div>{!reminders.length&&<p className="empty">Noch keine SMS-Erinnerungen geplant.</p>}<div className="sectionActions"><button className="outline" onClick={()=>navigate('settings')}>SMS-Einstellungen <ArrowRight size={16}/></button></div></section>}
          {page==='settings'&&<div className="settingsGrid"><BankSettings api={api}/><InvoiceSettings api={api} onSaved={settings=>setData(previous=>({...previous,settings:{...previous.settings,therapistName:settings.name,practiceName:settings.practiceName}}))}/><BillingScheduleSettings api={api}/><CardPaymentSettings api={api} onSaved={refresh}/><PatientImport api={api} patients={data.patients} onImported={refresh}/><section className="panel integration"><span className="metricIcon blue"><CalendarDays size={23}/></span><h2>Google Kalender</h2><p>Zeige belegte Zeiten aus deinem Google-Kalender in der Wochenansicht. Die App liest nur Zeitblöcke.</p><Status value={data.settings.googleConnected?'Verbunden':data.settings.googleEnabled?'Verfügbar':'Einrichtung erforderlich'}/><div className="sectionActions">{data.settings.googleConnected?<button className="outline" onClick={()=>perform(async()=>{await api('google','DELETE');await refresh();},()=>notify('Google-Kalender getrennt.'))}>Verbindung trennen</button>:data.settings.googleEnabled?<a className="primary" href="/api/google/connect">Google verbinden <MoveUpRight size={15}/></a>:<p>Für die Verbindung werden OAuth-Zugangsdaten benötigt.</p>}</div></section>
          <section className="panel integration"><span className="metricIcon mint"><Bell size={23}/></span><h2>SMS-Erinnerungen</h2><p>Erinnere Patienten mit dokumentierter Einwilligung automatisch an geplante Termine.</p><Status value={data.settings.smsActive?'Aktiv':'Inaktiv'}/><div className="sectionActions">{data.settings.smsEnabled?<button className="outline" onClick={()=>perform(async()=>{await api('sms','POST',{active:!data.settings.smsActive});await refresh();})}>{data.settings.smsActive?'Versand deaktivieren':'Versand aktivieren'}</button>:<p>Für den Versand werden Twilio-Zugangsdaten benötigt.</p>}</div></section></div>}
        </>}
      </main>
    </div>
    {search&&<Dialog title="Patienten suchen" onClose={()=>setSearch(false)}><label className="filter dialogFilter"><Search size={18}/><input autoFocus aria-label="Name suchen" placeholder="Name eingeben …" value={query} onChange={e=>setQuery(e.target.value)}/></label><div className="results">{searchResults.map((p,i)=><a key={p.id} href={patientUrl(p.id)} onClick={()=>setSearch(false)}><Avatar name={p.name} color={colors[i%colors.length]}/>{p.name}<ChevronRight size={17}/></a>)}{!searchResults.length&&<p className="empty">Keine Treffer.</p>}</div></Dialog>}
    {modal?.booking&&<Dialog title="Neuen Termin vereinbaren" className="bookingDialog" onClose={()=>{if(!working){setModal(null);setError('');}}}>
      <p className="bookingIntro">Wähle ein freies Zeitfenster für <strong>{patient(modal.booking)?.name}</strong>. Der Termin dauert {quickAppointmentDuration} Minuten.</p>
      {error&&<p role="alert" className="error">{error}</p>}
      <label className="checkbox"><input type="checkbox" checked={!!modal.houseVisit} onChange={event=>setModal({...modal,houseVisit:event.target.checked})}/> Hausbesuch</label>
      <Calendar appointments={data.appointments} patients={data.patients} booking working={working} google={data.settings.googleConnected} onError={setError}
        onAdd={(date,time)=>perform(async()=>{
          try{
            await api('records/appointments','POST',{quickBooking:true,patient:modal.booking,date,time,title:'Einzeltherapie',duration:quickAppointmentDuration,houseVisit:!!modal.houseVisit});
          }catch(cause){
            await refresh().catch(()=>{});
            throw cause;
          }
          await refresh();
        },()=>{setModal(null);notify('Termin vereinbart: '+short(date)+' um '+time+' Uhr.');})}/>
    </Dialog>}
    {modal&&!modal.booking&&<Dialog className={draftInvoice?'invoiceDraftDialog':undefined} title={modal.type?(modal.form.id?titles[modal.type]+' bearbeiten':{patients:'Patient hinzufügen',appointments:'Neuer Termin',findings:'Neuer Befund',invoices:'Neue Rechnung'}[modal.type]):invoice?invoiceTitle(invoice):modal.confirm?(modal.confirm.type==='patients'?'Patient löschen':'Eintrag löschen'):'Hilfe & Informationen'} onClose={()=>{setModal(null);setError('');}}>
      {error&&<p role="alert" className="error">{error}</p>}
      {modal.type&&<form className="recordForm" onSubmit={submit}>
        <RecordFields type={modal.type} form={modal.form} patients={data.patients} findings={data.findings} invoices={data.invoices} prescriptions={data.prescriptions||[]}
          change={(key,value)=>setModal({...modal,form:{...modal.form,...(modal.type==='invoices'&&key==='patient'?{sessionIds:[],prescription:''}:{}),
            ...(modal.type==='invoices'&&key==='prescription'?{sessionIds:[]}:{} ),
            ...(modal.type==='patients'&&key==='email'?{emailConsent:false}:{}),[key]:value}})}/>
        {modal.type==='appointments'&&modal.form.id&&<GoogleExport appointment={modal.form}/>}
        <div className="dialogActions">{modal.form.id&&(modal.type!=='patients'||canDeletePatient(data,modal.form.id))&&<button type="button" className="danger iconBtn" aria-label={modal.type==='patients'?'Patient löschen':'Eintrag löschen'} onClick={()=>modal.type==='patients'?confirmPatientDeletion(patient(modal.form.id)):setModal({confirm:{type:modal.type,id:modal.form.id}})}><Trash2 size={18}/></button>}<button type="button" className="outline" onClick={()=>setModal(null)}>Abbrechen</button><button className="primary" disabled={working||modal.type!=='patients'&&!data.patients.length||modal.type==='invoices'&&!modal.form.prescription&&!modal.form.sessionIds.length&&!isManualInvoice(modal.form,data.invoices)} type="submit">{modal.type==='invoices'?'Entwurf speichern':'Speichern'}</button></div>
      </form>}
      {invoice&&<>
        <div className="invoiceSummary">
          <p>{patient(invoice.patient)?.name}{!draftInvoice&&' · Rechnungsdatum '+short(invoice.date)}</p>
          {invoice.referenceNumber&&<p>Bezug zur Rechnung {invoice.referenceNumber}</p>}
          <h3>{invoice.title}</h3>
          {draftInvoice&&!modal.invoiceAction?<InvoiceDraftEditor key={invoice.id+':'+invoice.revision} invoice={invoice} api={api}
            onDirty={()=>setModal(current=>current?.invoice?.id===invoice.id&&!current.draftDirty?{...current,draftDirty:true}:current)}
            onSaved={async saved=>{
              setModal(current=>current?.invoice?.id===saved.id?{...current,invoice:saved,draftDirty:false}:current);
              await refresh();
              notify('Rechnungsentwurf gespeichert.');
            }}>
              <InvoiceDraftNotes prescription={invoice.prescription} sessionIds={invoice.sessionIds}
                findings={data.findings} prescriptions={data.prescriptions||[]}/>
            </InvoiceDraftEditor>:<>
          <InvoicePositionTable positions={invoice.positions} mode={invoice.positionMode} editedRows={invoice.editedRows}/>
          {draftInvoice&&<InvoiceDraftNotes positions={invoice.positions} prescription={invoice.prescription} sessionIds={invoice.sessionIds}
            findings={data.findings} prescriptions={data.prescriptions||[]} editedRows={invoice.editedRows}/>}
          {invoice.footerText&&<p className="invoiceFooterText">{invoice.footerText}</p>}
          <strong>{money(invoice.amount)}</strong>
          </>}
          <div className="invoiceStatuses"><Status value={invoiceState(invoice)}/>
            {isIssuedInvoice(invoice)&&!invoice.creditFor&&<Status value={hasCredit?'Gutgeschrieben':invoice.displayStatus||invoice.status}/>}
          </div>
        </div>
        {!draftInvoice&&isIssuedInvoice(invoice)&&!invoice.creditFor&&!modal.invoiceAction&&<CardPayment api={api} invoice={invoice} configured={data.settings.cardPayment}
          payable={invoice.status==='Offen'&&!hasCredit&&!['Bezahlt','Gutgeschrieben'].includes(invoice.displayStatus)}
          onPaid={async()=>{setModal(current=>current?.invoice?.id===invoice.id?{...current,invoice:{...current.invoice,displayStatus:'Bezahlt'}}:current);notify('Kartenzahlung erfolgreich. Die Rechnung ist bezahlt.');await refresh();}}/>}
        {modal.invoiceAction?<div className="invoiceActionConfirm">
          <p>{{delete:'Rechnungsentwurf dauerhaft löschen? Die zugehörigen Behandlungen sind danach wieder für eine neue Rechnung auswählbar.',issue:'Rechnung verbindlich ausstellen? Sie erhält eine Rechnungsnummer und wird für Änderungen gesperrt.',cancel:'Diesen Beleg verbindlich stornieren? Die Nummer bleibt vergeben.',credit:'Eine Gutschrift über den gesamten Rechnungsbetrag mit eigener Nummer ausstellen?'}[modal.invoiceAction]}</p>
          <div className="dialogActions">
            <button type="button" className="outline" disabled={working} onClick={()=>{setError('');setModal({invoice});}}>Abbrechen</button>
            <button type="button" className={modal.invoiceAction==='delete'?'primary dangerFill':'primary'} disabled={working}
              onClick={()=>modal.invoiceAction==='delete'?remove('invoices',invoice.id):applyInvoiceAction(invoice,modal.invoiceAction)}>{{delete:'Entwurf löschen',issue:'Jetzt ausstellen',cancel:'Storno bestätigen',credit:'Gutschrift ausstellen'}[modal.invoiceAction]}</button>
          </div>
        </div>:<div className="dialogActions invoiceDetailActions">
          {draftInvoice&&<button type="button" className="outline" disabled={modal.draftDirty} onClick={()=>edit('invoices',invoice)}>Behandlungsauswahl ändern</button>}
          {draftInvoice&&<button type="button" className="outline danger" onClick={()=>confirmInvoiceDraftDeletion(invoice)}>Entwurf löschen</button>}
          {draftInvoice&&<button type="button" className="primary" disabled={modal.draftDirty} onClick={()=>setModal({...modal,invoiceAction:'issue'})}>Rechnung ausstellen</button>}
          {correctable&&<button type="button" className="outline danger" onClick={()=>setModal({...modal,invoiceAction:'cancel'})}>Stornieren</button>}
          {correctable&&!invoice.creditFor&&<button type="button" className="outline" onClick={()=>setModal({...modal,invoiceAction:'credit'})}>Gutschrift erstellen</button>}
          {!draftInvoice&&<button type="button" ref={invoiceMailButton} className="outline" aria-haspopup="dialog" onClick={()=>setModal({...modal,mailOpen:true})}><Mail size={16}/> Per E-Mail versenden</button>}
          <button type="button" ref={invoicePdfButton} className={draftInvoice?'outline':'primary'} aria-haspopup="dialog" disabled={modal.draftDirty} onClick={()=>setModal({...modal,pdfOpen:true})}>PDF anzeigen</button>
        </div>}
      </>}
      {modal.confirm&&<>{modal.confirm.type==='patients'?<>
        <p>Patientenakte von <strong>{modal.confirm.title}</strong> dauerhaft löschen?</p>
        <p>Vorhandene Termine und ihre Anhänge werden mitgelöscht.</p>
      </>:<p>Möchtest du {modal.confirm.title?<strong>„{modal.confirm.title}“ und die zugehörigen Anhänge</strong>:'diesen Eintrag'} dauerhaft löschen?</p>}<div className="dialogActions"><button className="outline" onClick={()=>setModal(null)}>Abbrechen</button><button className="primary dangerFill" disabled={working} onClick={()=>remove(modal.confirm.type,modal.confirm.id)}>Löschen</button></div></>}
      {modal.help&&<><p>Öffne unter <b>Patienten</b> eine Akte, um Fotos, Dokumente, Termine, Befunde und Rechnungen zu verwalten.</p><p>Unter <b>Einstellungen</b> findest du Google Kalender, SMS-Erinnerungen, die Kartenzahlung und den Import von Patientenordnern.</p>{account.demo&&<p className="demoNotice">Diese Demo ist für fiktive Daten vorgesehen.</p>}</>}
    </Dialog>}
    {invoice&&modal.pdfOpen&&<Dialog title={'PDF · '+invoiceTitle(invoice)} className="invoicePdfDialog" onClose={()=>{
      setModal({...modal,pdfOpen:false});
      requestAnimationFrame(()=>invoicePdfButton.current?.focus());
    }}>
      <InvoicePreview key={invoice.id+':'+invoice.revision} url={'/api/invoices/'+encodeURIComponent(invoice.id)+'/pdf'}/>
    </Dialog>}
    {invoice&&modal.mailOpen&&<MailComposer api={api} Dialog={Dialog} invoice={invoice}
      onClose={()=>{setModal({...modal,mailOpen:false});requestAnimationFrame(()=>invoiceMailButton.current?.focus());}}
      onSent={message=>{setModal({...modal,mailOpen:false});notify(message.mode==='smtp'?'E-Mail an den SMTP-Server übergeben.':'Testmail im Mail-Ausgang gespeichert.');requestAnimationFrame(()=>invoiceMailButton.current?.focus());}}/>}
    {toast&&<div className="toast" role="status">{toast}<button className="iconBtn" aria-label="Meldung schließen" onClick={()=>setToast('')}><X size={16}/></button></div>}
  </div>;
}
const documentationKinds={
  session:{label:'Behandlung',icon:MessagesSquare,color:'mint'},
  anamnesis:{label:'Anamnese',icon:ClipboardList,color:'blue'},
  diagnosis:{label:'Hypothese/Diagnose',icon:Lightbulb,color:'orange'},
  note:{label:'Notiz',icon:NotebookText,color:'pink'}
};
function galleryGroups(patientId,entries,photos){
  const groups=new Map(entries.map(item=>[item.type+':'+item.id,{item,photos:[]}]));
  for(const photo of photos){
    if(photo.type==='patients'){
      if(photo.entry!==patientId)continue;
      const key='patients:'+photo.date;
      if(!groups.has(key)){
        const item={type:'patients',id:photo.date,date:photo.date,title:'Importierte Fotos'};
        groups.set(key,{item,photos:[]});
      }
      groups.get(key).photos.push(photo);
    }else{
      groups.get(photo.type+':'+photo.entry)?.photos.push(photo);
    }
  }
  return [...groups.values()].filter(group=>group.photos.length).sort((a,b)=>order(b.item,a.item));
}
function PatientPage({billing,clinical,patient,protocolAppointment,data,refresh,edit,bookAppointment,openInvoice,removeInvoiceDraft,upload,uploadPhoto,removePhoto,saveEntry,removePatient,removeEntry,removeSessionPhoto,working,photoVersion}){
  const [fullscreenSidebar,setFullscreenSidebar]=useState(null);
  const patientHeader=useRef(null);
  useEffect(()=>{
    const header=patientHeader.current;
    if(!header)return;
    const page=header.parentElement;
    const update=()=>page.style.setProperty('--patient-header-height',header.offsetHeight+'px');
    update();
    const observer=new ResizeObserver(update);
    observer.observe(header);
    return ()=>observer.disconnect();
  },[patient?.id]);
  const [sidebarPinned,setSidebarPinned]=useState(false);
  const [sidebarHover,setSidebarHover]=useState(false);
  const [sidebarOpened,setSidebarOpened]=useState(false);
  const [sidebarFocus,setSidebarFocus]=useState(false);
  const sidebarRef=useRef(null);
  const sidebarOpen=sidebarPinned||sidebarHover||sidebarOpened||sidebarFocus;
  const sidebarSections=[
    ...(clinical?[[Camera,'Behandlungsfotos'],[FileText,'Dokumente'],[ClipboardList,'Befunde'],[ClipboardList,'Verordnungen']]:[]),
    [CalendarDays,'Termine'],[Receipt,'Rechnungen'],...(billing?[[Landmark,'Zahlungseingänge']]:[])
  ];
  function closeSidebar(){
    setSidebarHover(false);
    setSidebarOpened(false);
    setSidebarFocus(false);
  }
  function showSidebarSection(label){
    setSidebarOpened(true);
    requestAnimationFrame(()=>sidebarRef.current?.querySelector('[aria-label="'+label+'"]')?.scrollIntoView({block:'nearest'}));
  }
  const [newKind,setNewKind]=useState(protocolAppointment?'session':null);
  const [treatmentAppointment,setTreatmentAppointment]=useState(protocolAppointment);
  const newEntry=useRef(null);
  useEffect(()=>{
    if(treatmentAppointment)newEntry.current?.scrollIntoView({block:'start'});
  },[treatmentAppointment]);
  function closeNewEntry(){
    setNewKind(null);
    setTreatmentAppointment(undefined);
    if(protocolAppointment)location.hash=patientUrl(patient.id);
  }
  const [timelineNow,setTimelineNow]=useState(()=>agendaClock.format());
  useEffect(()=>{
    const timer=setInterval(()=>setTimelineNow(agendaClock.format()),15000);
    return ()=>clearInterval(timer);
  },[]);
  const [activePhoto,setActivePhoto]=useState(null);
  const photoTrigger=useRef(null);
  const {data:invoiceSummary,error:invoiceSummaryError}=usePatientInvoiceSummary(api,patient?.id,data);
  if(!patient) return <><a className="backLink" href="#patients"><ChevronLeft size={17}/> Alle Patienten</a><h1>Patientenakte nicht gefunden</h1></>;

  const appointments=data.appointments.filter(item=>item.patient===patient.id).map(item=>({...item,type:'appointments'}));
  const isUpcoming=item=>item.date+' '+item.time>timelineNow;
  const upcoming=appointments.filter(isUpcoming).sort(order);
  const past=appointments.filter(item=>!isUpcoming(item)).sort((a,b)=>order(b,a));
  const documentation=data.findings.filter(item=>item.patient===patient.id).map(item=>({...item,type:'findings'})).sort((a,b)=>order(b,a)||(b.created||0)-(a.created||0));
  const findings=documentation.filter(item=>item.kind!=='session'&&item.kind!=='note');

  const sidebarAppointments=[...upcoming,...past];
  const photoGroups=galleryGroups(patient.id,[...documentation,...sidebarAppointments],data.sessionPhotos||[]);
  function openAppointmentTreatment(appointment){
    if(!clinical||appointment.cancelled){
      edit('appointments',appointment);
      return;
    }
    const treatment=documentation.find(item=>item.kind==='session'&&item.date===appointment.date&&item.time===appointment.time);
    if(treatment){
      focusTherapyEntry(therapyEntryId(treatment));
      return;
    }
    if(newKind){
      newEntry.current?.scrollIntoView({block:'start'});
      return;
    }
    setTreatmentAppointment(appointment);
    setNewKind('session');
  }
  const profilePhotoUrl=patient.photo?'/api/photo/'+patient.id+'?v='+photoVersion:undefined;
  const viewerPhotos=activePhoto==='profile'
    ? (profilePhotoUrl?[{id:'profile',url:profilePhotoUrl,label:'Profilfoto von '+patient.name}]:[])
    : photoGroups.flatMap(({item,photos})=>photos.filter(photo=>photo.mime!=='application/pdf').map((photo,index)=>({
      id:photo.id,url:'/api/session-photos/'+photo.id,label:photo.label||(item.kind==='session'?'Behandlung vom '+short(item.date):item.title)+' · Foto '+(index+1)
    })));
  function openPhoto(event,id){
    photoTrigger.current=event.currentTarget;
    setActivePhoto(id);
  }
  function closePhoto(){
    setActivePhoto(null);
    requestAnimationFrame(()=>photoTrigger.current?.focus());
  }
  const invoices=data.invoices.filter(item=>item.patient===patient.id).sort(compareInvoicesDescending);
  const invoiced=invoicedSessionIds(invoices,patient.id);
  const draftSessions=draftSessionIds(invoices,patient.id);
  const prescriptions=(data.prescriptions||[]).filter(entry=>entry.patient===patient.id);
  const entryProps={prescriptions,patientName:patient.name,timelineNow,treatmentRates:data.treatmentRates||[],saveEntry,removeEntry,upload,uploadPhoto,working,openPhoto,invoiced,draftSessions,setFullscreenSidebar};
  const durations=new Map();
  for(const item of documentation){
    if(!isBillableSession(item,patient.id,today)||invoiced.has(item.id))continue;
    const duration=sessionDurations.includes(item.duration)?item.duration:0;
    durations.set(duration,(durations.get(duration)||0)+1);
  }
  const unbilledUnits=[...durations].sort(([first],[second])=>second-first).map(([duration,count])=>count+' × '+(duration?duration+' min':'ohne Dauer')).join(', ')||'0';

  const sidebar=<div className="patientSidebarDock" data-pinned={sidebarPinned}
        onPointerEnter={event=>{if(event.pointerType==='mouse')setSidebarHover(true);}}
        onPointerLeave={()=>setSidebarHover(false)}
        onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget)){setSidebarFocus(false);setSidebarOpened(false);}}}
        onKeyDown={event=>{if(event.key==='Escape'&&!sidebarPinned&&!event.defaultPrevented){
          sidebarRef.current?.parentElement.querySelector('.patientSidebarRail button')?.focus();
          closeSidebar();
        }}}>
        {!sidebarPinned&&<div className="patientSidebarRail panel" role="group" aria-label="Bereiche der Patientenübersicht">
          {sidebarSections.map(([Icon,label])=><button type="button" className="iconBtn" key={label} title={label} aria-label={label}
            aria-controls="patient-sidebar" aria-expanded={sidebarOpen} onClick={()=>showSidebarSection(label)}><Icon size={19}/></button>)}
        </div>}
      <aside ref={sidebarRef} id="patient-sidebar" className="patientSidebar" aria-label="Patientenübersicht"
        hidden={!sidebarOpen} onFocus={()=>setSidebarFocus(true)}>
        <div className="panel patientSidebarToolbar">
          <button type="button" className="outline small" aria-pressed={sidebarPinned} onClick={()=>{
            setSidebarPinned(!sidebarPinned);
            if(sidebarPinned){
              closeSidebar();
              requestAnimationFrame(()=>sidebarRef.current?.parentElement.querySelector('.patientSidebarRail button')?.focus());
            }
          }}>{sidebarPinned?<PinOff size={16}/>:<Pin size={16}/>}
            {sidebarPinned?'Fixierung lösen':'Übersicht fixieren'}</button>
          {!sidebarPinned&&<button type="button" className="iconBtn" aria-label="Patientenübersicht schließen" onClick={()=>{
            sidebarRef.current?.parentElement.querySelector('.patientSidebarRail button')?.focus();
            closeSidebar();
          }}><X size={17}/></button>}
        </div>
      {clinical&&<section className="panel sessionGallery" aria-label="Behandlungsfotos">
        <div className="panelHead"><h2>Behandlungsfotos</h2><Camera size={19}/></div>
        {photoGroups.length?photoGroups.map(({item,photos})=><section className="galleryGroup" key={item.type+item.id}>
          <h3>{item.kind==='session'?'Behandlung':item.title}</h3><time dateTime={item.date}>{short(item.date)}{item.time?' · '+item.time+' Uhr':''}</time>
          <div className="galleryGrid">{photos.map((photo,index)=>{
            const url='/api/session-photos/'+photo.id;
            const label=photo.label||(item.kind==='session'?'Behandlung vom '+short(item.date):item.title)+' · Foto '+(index+1);
            return <div className="galleryPhoto" key={photo.id}>
              {photo.mime==='application/pdf'
                ?<a className="galleryPdf" href={url} target="_blank" rel="noreferrer" aria-label={label+' öffnen'}><FileText size={23}/><span>PDF</span></a>
                :<button type="button" className="galleryPhotoTrigger" onClick={event=>openPhoto(event,photo.id)}><img src={url} alt={label} loading="lazy"/></button>}
              <button type="button" className="iconBtn danger" disabled={working} aria-label={(photo.label||'Foto '+(index+1)+' aus '+(item.kind==='session'?'der Behandlung vom '+short(item.date):item.title))+' entfernen'} onClick={()=>removeSessionPhoto(photo.id)}><Trash2 size={15}/></button>
            </div>;
          })}</div>
        </section>):<p className="empty">Noch keine Fotos zu Behandlungen. Lade ein Foto direkt beim passenden Eintrag hoch.</p>}
      </section>}
      {clinical&&<PatientDocuments key={patient.id+':'+prescriptions.map(entry=>entry.document).join(',')} api={api} patientId={patient.id} Dialog={Dialog} onRemoved={refresh}/>}
      {clinical&&<PatientSidebarList title="Befunde" icon={FileText} items={findings} empty="Keine Befunde vorhanden." onOpen={item=>focusTherapyEntry(therapyEntryId(item))}/>}
      {clinical&&<PrescriptionPanel api={api} Dialog={Dialog} patientId={patient.id} prescriptions={prescriptions}
        documentation={documentation} now={timelineNow} onSaved={refresh}/>}
      <PatientSidebarList title="Termine" icon={CalendarDays} items={sidebarAppointments} empty="Keine Termine vorhanden." onOpen={openAppointmentTreatment}
        action={<button className="primary small" onClick={()=>bookAppointment(patient.id)}><CalendarDays size={15}/> Neuen Termin vereinbaren</button>}/>
      <section className="panel" aria-label="Rechnungen">
        <div className="panelHead"><h2>Rechnungen</h2><button className="outline small" onClick={()=>edit('invoices',{patient:patient.id})}><Plus size={16}/> Neue Rechnung</button></div>
        {invoices.length?<div className="relatedRows">{invoices.map(item=>{
          const payment=invoiceSummary?.invoices.find(invoice=>invoice.id===item.id);
          const displayStatus=invoicePaymentStatus(item,payment);
          return <div key={item.id} className="patientInvoiceActions"><button type="button" className="patientRow patientInvoiceRow" onClick={()=>openInvoice({...item,displayStatus})}>
            <span className="patientInvoiceTitle">{!isDraftInvoice(item)&&((item.creditFor?'Gutschrift ':'')+item.number+' · ')}{item.title}</span>
            <span className="patientInvoiceAmount"><Status value={invoiceState(item)}/>{isIssuedInvoice(item)&&!item.creditFor&&<Status value={displayStatus}/>} {money(item.amount)}
              {displayStatus==='Teilbezahlt'&&<small>{formatCents(payment.openCents)} offen</small>}
            </span>
          </button>
          {isDraftInvoice(item)&&<button type="button" className="outline small danger" disabled={working} aria-haspopup="dialog"
            onClick={()=>removeInvoiceDraft(item)}><Trash2 size={15}/> Entwurf löschen</button>}
          </div>;
        })}</div>:<p className="empty">Keine Rechnungen vorhanden.</p>}
        <PatientPdfPassword key={patient.id} api={api} patientId={patient.id} practice={data.settings.practiceName||''}/>
      </section>
      {billing&&<PatientReceiptSidebar patientId={patient.id} receipts={invoiceSummary?.receipts} error={invoiceSummaryError}/>}
      </aside>
      </div>;

  return <div className="patientPage">
    <a className="backLink" href="#patients"><ChevronLeft size={17}/> Alle Patienten</a>
    <header ref={patientHeader} className="panel patientSummaryHead">
        {profilePhotoUrl?<button type="button" className="profilePhotoTrigger" aria-label="Profilfoto ansehen" onClick={event=>openPhoto(event,'profile')}><Avatar name={patient.name} photo={profilePhotoUrl}/></button>:<Avatar name={patient.name}/>}
        <div><h1>{patient.name}</h1><p>{patient.number?'Patientennummer '+patientNumberLabel(patient.number)+' · ':''}Aufgenommen am {short(patient.date)}</p></div>
        <button className="outline" onClick={()=>edit('patients',patient)}>Stammdaten bearbeiten</button>
        {canDeletePatient(data,patient.id)&&<button type="button" className="outline danger" disabled={working} onClick={()=>removePatient(patient)}><Trash2 size={16}/> Patient löschen</button>}
    </header>
    <section className="panel patientSummary">
      <dl className="patientDetails">
        <div><dt>Telefon</dt><dd>{patient.phone?<a href={'tel:'+patient.phone}>{patient.phone}</a>:'—'}</dd></div>
        <div><dt>E-Mail</dt><dd>{patient.email?<a href={'mailto:'+patient.email}>{patient.email}</a>:'—'}</dd></div>
        <div><dt>Anschrift</dt><dd>{[patient.street,[patient.postcode,patient.city].filter(Boolean).join(' '),patient.country].filter(Boolean).join(', ')||'—'}</dd></div>
        <div><dt>Geburtsdatum</dt><dd>{short(patient.birth)}</dd></div>
        <div><dt>Patienten-IBAN</dt><dd>{patient.iban?patient.iban.replace(/.{4}(?=.)/g,'$& '):'—'}</dd></div>
        <div><dt>SMS-Einwilligung</dt><dd>{patient.sms?'Vorhanden':'Nicht hinterlegt'}</dd></div>
        <div><dt>E-Mail-Einwilligung für Rechnungen</dt><dd>{allowedRecipients(patient).length?'Vorhanden':'Nicht hinterlegt'}</dd></div>
      </dl>
      <PatientBalance data={invoiceSummary} error={invoiceSummaryError} unbilledUnits={unbilledUnits}/>
      <div className="photoActions">
        <a className="outline" href={'#patients/'+patient.id+'/zahlungen'}><Receipt size={16}/> Rechnungen und Zahlungen</a>
        <PhotoCamera disabled={working} onPhoto={file=>uploadPhoto(file,patient.id)}/>
        <label className="outline upload"><Upload size={17}/> Datei wählen<input type="file" accept="image/*" disabled={working} onChange={e=>upload(e,patient.id)}/></label>
        {patient.photo&&<button className="iconBtn danger" aria-label="Foto entfernen" disabled={working} onClick={()=>removePhoto(patient.id)}><Trash2 size={17}/></button>}
      </div>
    </section>
    <div className="therapyLayout" data-sidebar-pinned={sidebarPinned}>
      <div className="therapyMain">
        {clinical?<section className="panel">
          <PatientQuestionnaires patient={patient} api={api} Dialog={Dialog} onRefresh={refresh}>
            {({responses,openResponse,openHistory,actions,details:questionnaireDetails})=><>
              <div className="panelHead timelineHead">
                <h2>Verlauf</h2>
                <div className="timelineActions">
                  <button className="primary small" disabled={!!newKind} onClick={()=>setNewKind('session')}><MessagesSquare size={16} aria-hidden="true"/> Neue Behandlung</button>
                  <button className="outline small" disabled={!!newKind} onClick={()=>setNewKind('anamnesis')}><ClipboardList size={16} aria-hidden="true"/> Anamnese erfassen</button>
                  <button className="outline small" disabled={!!newKind} onClick={()=>setNewKind('diagnosis')}><Lightbulb size={16} aria-hidden="true"/> Hypothese/Diagnose erfassen</button>
                  <button className="outline small" disabled={!!newKind} onClick={()=>setNewKind('note')}><NotebookText size={16} aria-hidden="true"/> Notiz erfassen</button>
                </div>
              </div>
              {newKind&&<div className="inlineNewEntry" ref={newEntry}><TherapyEntry key={newKind} item={{
                type:'findings',kind:newKind,patient:patient.id,notes:'',
                ...(newKind!=='session'?{date:today,title:documentationKinds[newKind].label}:treatmentAppointment?{
                  date:treatmentAppointment.date,time:treatmentAppointment.time,duration:treatmentAppointment.duration,houseVisit:treatmentAppointment.houseVisit
                }:{})
              }} {...entryProps} finish={closeNewEntry}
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
        </section>:<section className="panel"><div className="panelHead"><h2>Verlauf</h2></div><p className="empty">Verlauf, Befunde und Anamnese sind für deine Rolle nicht sichtbar.</p></section>}
      </div>
      {fullscreenSidebar?createPortal(sidebar,fullscreenSidebar):sidebar}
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
function treatmentOptions(rates,date){
  const options=new Map();
  for(const {therapy,duration,starts} of rates){
    if(starts>date||!selectablePrescriptionTypes.includes(therapy))continue;
    if(!options.has(therapy))options.set(therapy,new Set());
    options.get(therapy).add(duration);
  }
  return options;
}
function withTreatmentRate(entry,options){
  const therapy=[entry.therapy,defaultTherapyType,...options.keys()].find(type=>options.has(type))||'';
  const durations=options.get(therapy);
  const duration=durations?.has(entry.duration)?entry.duration:sessionDurations.find(value=>durations?.has(value));
  return {...entry,therapy,duration};
}
function TherapyEntry({item,prescriptions,patientName,timelineNow,treatmentRates,saveEntry,removeEntry,upload,uploadPhoto,working,finish,invoiced,draftSessions,attachments=[],onViewResponse,onViewHistory,openPhoto,questionnaireActions,setFullscreenSidebar}){
  const [details,setDetails]=useState(!item.id);
  const [draft,setDraft]=useState(()=>{
    if(item.kind!=='session'||item.id)return item;
    const entry={...sessionStart(),duration:defaultSessionDuration,...item};
    return withTreatmentRate(entry,treatmentOptions(treatmentRates,entry.date));
  });
  const savedDraft=useRef(draft);
  function discardChanges(){
    setDraft(savedDraft.current);
    setPendingPhotos([]);
    setDetails(!item.id);
    finish?.();
  }
  const [pendingPhotos,setPendingPhotos]=useState([]);
  const notesField=useRef(null);
  const [notesExpanded,setNotesExpanded]=useState(()=>!item.id);
  const [confirmExit,setConfirmExit]=useState(false);
  const [confirmFree,setConfirmFree]=useState(false);
  const showExitPrompt=useCallback(dialog=>{if(dialog&&!dialog.open)dialog.showModal();},[]);
  const fullscreenNotesField=useRef(null);
  function continueEditing(){
    setConfirmExit(false);
    requestAnimationFrame(()=>fullscreenNotesField.current?.focus());
  }
  function handleFullscreenEscape(){
    if(working)return;
    if(confirmExit)return;
    if(item.id&&draft===savedDraft.current&&!pendingPhotos.length){closeNotes();return;}
    setConfirmExit(true);
  }

  function closeNotes(){
    setConfirmExit(false);
    setNotesExpanded(false);
    requestAnimationFrame(()=>notesField.current?.focus({preventScroll:true}));
  }
  const isFinding=item.type==='findings';
  const session=item.kind==='session';
  const prescription=prescriptions.find(entry=>entry.id===draft.prescription);
  const selectedService=prescription&&prescriptionService(prescription.services,draft.therapy,draft.prescriptionService);
  const selectedPosition=prescription&&selectedService?prescription.id+':'+selectedService.therapy:'';
  function selectPrescriptionPosition(value){
    const [prescription='',prescriptionService='']=value.split(':');
    setDraft(previous=>({...previous,prescription,prescriptionService}));
  }
  const options=session?treatmentOptions(treatmentRates,draft.date):new Map();
  const therapy=draft.therapy??defaultTherapyType;
  const durations=options.get(therapy);
  const hasRate=durations?.has(draft.duration);
  const existingSelection=item.id&&draft.date===item.date&&therapy===(item.therapy||defaultTherapyType)&&draft.duration===item.duration;
  const missingRate=session&&!hasRate&&!existingSelection;
  const deleteBlocked=item.kind==='session'&&(invoiced.has(item.id)?'Bereits verrechnet':draftSessions.has(item.id)?'Im Rechnungsentwurf':null);
  const kind=documentationKinds[item.kind];
  const Icon=kind?.icon||(isFinding?FileText:CalendarDays);
  const change=(key,value)=>setDraft(previous=>({...previous,[key]:value}));
  const notesLabel=['anamnesis','diagnosis','note'].includes(item.kind)?kind?.label:'Therapieanmerkungen';
  const photoActions=<>
    <PhotoCamera small disabled={working} onPhoto={file=>{
      if(item.id)uploadPhoto(file,item.id,item.type);
      else setPendingPhotos(previous=>[...previous,file]);
    }}/>
    <label className="outline small upload"><Upload size={16}/> Fotos hochladen
      <input type="file" accept="image/*" multiple disabled={working} onChange={event=>{
        if(item.id){upload(event,item.id,item.type);return;}
        const files=Array.from(event.target.files||[]);
        event.target.value='';
        setPendingPhotos(previous=>[...previous,...files]);
      }}/>
    </label>
  </>;
  const selectedPhotos=pendingPhotos.length>0&&<ul className="pendingPhotos" aria-label="Ausgewählte Fotos">
      {pendingPhotos.map((file,index)=><li key={file.name+':'+index}>
        <span>{file.name}</span>
        <button type="button" className="iconBtn" disabled={working} aria-label={file.name+' aus der Auswahl entfernen'} onClick={()=>setPendingPhotos(previous=>previous.filter((_,position)=>position!==index))}><X size={15}/></button>
      </li>)}
    </ul>;
  const discardDisabled=working||(!finish&&draft===savedDraft.current&&!pendingPhotos.length);
  function saveDraft(complete=false,entry=draft){
    if(missingRate)return;
    saveEntry(item.type,{...entry,complete},saved=>{
      savedDraft.current=saved;
      setDraft(saved);
      setPendingPhotos([]);
      setDetails(false);
      if(notesExpanded)closeNotes();
      finish?.();
    },pendingPhotos);
  }
  function saveFullscreen(complete){
    const form=notesField.current.form;
    if(!form.checkValidity()){
      closeNotes();
      requestAnimationFrame(()=>form.reportValidity());
      return;
    }
    saveDraft(complete);
  }
  const entryHeader=<div className="therapyEntryHead">
      <span className={'metricIcon '+(kind?.color||(isFinding?'purple':'mint'))}><Icon size={17} aria-hidden="true"/></span>
      <div className="therapyEntryHeading">
        <div className="therapyMeta">
          <span className="therapyEntryType">{session&&item.planned?'Vorbereitungsnotiz':isFinding?(kind?.label||'Befund'):'Termin'}</span>
          <time dateTime={draft.date+(draft.time?'T'+draft.time:'')}>{short(draft.date)}{draft.time?' · '+draft.time+' Uhr':''}</time>
          {draft.date+' '+(draft.time||'')>timelineNow&&<span className="therapyFuture"><Clock3 size={13} aria-hidden="true"/> Zukünftig</span>}
          {item.kind==='session'&&draft.duration&&<span>{draft.duration} min</span>}
          {session&&<PrescriptionDurationWarning duration={draft.duration} prescription={selectedService}/>}
          {draft.houseVisit&&<span>Hausbesuch</span>}
          {draft.freeOfCharge&&<Status value="Gratis"/>}
          {session&&item.id&&!item.planned&&!item.freeOfCharge&&<span className={'therapyBillingStatus'+(invoiced.has(item.id)?' therapyBillingStatusDone':'')}>
            {invoiced.has(item.id)?'Verrechnet':draftSessions.has(item.id)?'Im Rechnungsentwurf':'Nicht verrechnet'}
          </span>}
        </div>
        {(!isFinding||item.kind!=='session')&&<h3>{draft.title}</h3>}
      </div>
      {item.id&&<button type="button" className="outline small" aria-expanded={details} onClick={()=>setDetails(!details)}>{details?'Details ausblenden':'Details bearbeiten'}</button>}
    </div>;
  const entryDetails=<div className="formGrid recordForm inlineDetails">
      {isFinding&&item.kind!=='session'&&<label>Titel<input required value={draft.title} onChange={event=>change('title',event.target.value)}/></label>}
      <label>Datum<input type="date" required value={draft.date} onChange={event=>{
        const date=event.target.value;
        setDraft(previous=>session?withTreatmentRate({...previous,date},treatmentOptions(treatmentRates,date)):{...previous,date});
      }}/></label>
      {session&&<label>Uhrzeit<input type="time" required={!item.id} value={draft.time||''} onChange={event=>change('time',event.target.value)}/></label>}
      {session&&<>
        <label>Therapieart<select value={options.has(therapy)?therapy:''} disabled={!options.size} onChange={event=>{
          const therapy=event.target.value;
          setDraft(previous=>withTreatmentRate({...previous,therapy},options));
        }}>
          {!options.has(therapy)&&<option value="" disabled>{therapyTypes[therapy]||'Therapieart auswählen'}</option>}
          {Object.entries(therapyTypes).filter(([key])=>options.has(key)).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </select></label>
        <label>Dauer<select value={hasRate?draft.duration:''} disabled={!durations?.size} onChange={event=>change('duration',Number(event.target.value))}>
          {!hasRate&&<option value="" disabled>{draft.duration?draft.duration+' min (ohne Tarif)':'Dauer auswählen'}</option>}
          {sessionDurations.filter(duration=>durations?.has(duration)).map(duration=><option key={duration} value={duration}>{duration} min</option>)}
        </select></label>
        {prescriptions.length>0&&<label>Verordnungsposition<select value={selectedPosition} onChange={event=>selectPrescriptionPosition(event.target.value)}>
          <option value="">Keine Verordnungsposition</option>
          {prescriptions.flatMap(entry=>entry.services.map(service=>{
            const value=entry.id+':'+service.therapy;
            const eligible=entry.date&&entry.date<=draft.date&&selectablePrescriptionTypes.includes(service.therapy);
            if(!eligible&&value!==selectedPosition)return null;
            return <option key={value} value={value} disabled={!eligible}>
              {compactPrescription(entry,[service])}
            </option>;
          }))}
        </select></label>}
        {!hasRate&&<p className="hint">{options.size?'Für diese Kombination gibt es am Behandlungstag keinen Tarif.':'Für diesen Behandlungstag sind keine Tarife hinterlegt.'}</p>}
      </>}
      {(!isFinding||item.kind==='session')&&<label className="checkbox"><input type="checkbox" checked={!!draft.houseVisit} onChange={event=>change('houseVisit',event.target.checked)}/> Hausbesuch</label>}
      {!isFinding&&<>
        <label>Uhrzeit<input type="time" required value={draft.time} onChange={event=>change('time',event.target.value)}/></label>
        <label>Dauer (Min.)<input type="number" min={5} max={480} required value={draft.duration} onChange={event=>change('duration',event.target.value)}/></label>
        <label className="checkbox"><input type="checkbox" checked={draft.sms} onChange={event=>change('sms',event.target.checked)}/> SMS-Erinnerung</label>
      </>}
    </div>;
  const entryAttachments=(attachments.length>0||onViewResponse||onViewHistory)&&<section className="timelineAttachments" aria-label="Fragebogen und Anhänge">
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
    </section>;
  const entryActions=fullscreen=><div className="therapyEntryActions">
      {!fullscreen&&<button type="button" className="outline small" aria-haspopup="dialog" onClick={()=>setNotesExpanded(true)}>
        <Maximize size={16}/> Im Vollbild öffnen
      </button>}
      <button type={fullscreen?'button':'submit'} className="primary small" disabled={working||missingRate} onClick={fullscreen?()=>saveFullscreen(false):undefined}>Speichern</button>
      {session&&item.planned&&draft.date<=today&&<button type={fullscreen?'button':'submit'} value="complete" onClick={fullscreen?()=>saveFullscreen(true):undefined} className="outline small" disabled={working||missingRate}>Als Behandlung dokumentieren</button>}
      <button type="button" className="outline small" disabled={discardDisabled} onClick={()=>{discardChanges();if(fullscreen)closeNotes();}}>Verwerfen</button>
      {photoActions}
      {session&&!deleteBlocked&&<button type="button" className="outline small" disabled={working} aria-haspopup="dialog"
        onClick={()=>setConfirmFree(true)}>{draft.freeOfCharge?'Gratis-Markierung aufheben':'Als gratis markieren'}</button>}
      {item.id&&<>
        {deleteBlocked?<span className="therapyMeta">{deleteBlocked}</span>:<button type="button" className="outline danger small" aria-haspopup="dialog" disabled={working} onClick={()=>removeEntry(item)}><Trash2 size={15}/> Eintrag löschen</button>}
      </>}
    </div>;
  return <><form className="therapyEntry" data-tone={kind?.color||(isFinding?'purple':'mint')} id={item.id?therapyEntryId(item):undefined} tabIndex={item.id?-1:undefined} onSubmit={event=>{
    event.preventDefault();
    const complete=event.nativeEvent.submitter?.value==='complete';
    saveDraft(complete);
  }}>
    {entryHeader}
    {!notesExpanded&&questionnaireActions}
    {details&&entryDetails}
    <label className="therapyNotesLabel">{notesLabel}<textarea ref={notesField} rows={6} required={item.kind==='diagnosis'} maxLength={20000} value={draft.notes||''} onChange={event=>change('notes',event.target.value)} placeholder={item.kind==='anamnesis'?'Beschwerden, Vorgeschichte und relevante Angaben …':item.kind==='diagnosis'?'Hypothese oder Diagnose mit Begründung …':item.kind==='note'?'Notiz schreiben …':'Beobachtungen, Maßnahmen und nächste Schritte …'}/></label>
    {!notesExpanded&&entryActions(false)}
    {!notesExpanded&&selectedPhotos}
    {!notesExpanded&&entryAttachments}
  </form>
    {notesExpanded&&<Dialog title={notesLabel+' '+patientName} className="therapyNotesFullscreen" onClose={handleFullscreenEscape} onEscape={handleFullscreenEscape}
      onKeyDown={event=>{
        if(event.key!=='Escape'||event.defaultPrevented)return;
        event.preventDefault();
        event.stopPropagation();
        handleFullscreenEscape();
      }}>
      <div className="therapyEntry fullscreenEntryDetails" data-tone={kind?.color||(isFinding?'purple':'mint')}>
        {entryHeader}
        {questionnaireActions}
        {details&&entryDetails}
      </div>
      <div className="fullscreenNotesLayout">
      <textarea ref={fullscreenNotesField} aria-label={notesLabel} autoFocus maxLength={20000} value={draft.notes||''}
        onChange={event=>change('notes',event.target.value)}/>
      <div className="fullscreenSidebarSlot" ref={setFullscreenSidebar}/>
      </div>
      <div className="fullscreenNotesActions">
        {selectedPhotos}
        {entryActions(true)}
        {entryAttachments}
      </div>
      {confirmExit&&<dialog ref={showExitPrompt} className="fullscreenExitPrompt" aria-label="Vollbild verlassen" closedby="none"
        onKeyDown={event=>{
          if(event.key!=='Escape')return;
          event.preventDefault();
          event.stopPropagation();
        }}
        onCancel={event=>{event.preventDefault();event.stopPropagation();}}>
        <div className="dialogBody">
          <h2>Änderungen speichern?</h2>
          <p>Wähle, wie du mit dem Entwurf fortfahren möchtest.</p>
          <div className="dialogActions">
            <button type="button" className="primary small" disabled={working||missingRate} onClick={()=>saveFullscreen(false)}>Speichern</button>
            <button type="button" className="outline small" disabled={working} onClick={()=>{discardChanges();closeNotes();}}>Verwerfen</button>
            <button autoFocus type="button" className="outline small" onClick={continueEditing}>Weiter bearbeiten</button>
          </div>
        </div>
      </dialog>}
    </Dialog>}
    {confirmFree&&<Dialog title={draft.freeOfCharge?'Gratis-Markierung aufheben?':'Behandlung als gratis markieren?'} onClose={()=>setConfirmFree(false)}>
      <p>{draft.freeOfCharge?'Die Behandlung kann danach wieder verrechnet werden.':'Die Behandlung bleibt im Verlauf und wird bei der Abrechnung nicht berücksichtigt.'}</p>
      <div className="dialogActions">
        <button type="button" className="outline" onClick={()=>setConfirmFree(false)}>Abbrechen</button>
        <button type="button" className="primary" disabled={working} onClick={()=>{
          const entry={...draft,freeOfCharge:!draft.freeOfCharge};
          setConfirmFree(false);
          if(item.id&&draft===savedDraft.current)saveDraft(false,entry);
          else setDraft(entry);
        }}>{draft.freeOfCharge?'Markierung aufheben':'Als gratis markieren'}</button>
      </div>
    </Dialog>}
  </>;
}
function Brand(){return <div className="brand"><span><Activity size={24} strokeWidth={2.5}/></span><b>Praxisraum<small>PRAXISVERWALTUNG</small></b></div>;}
function MissingProtocols({appointments,sessions,patients,onDelete}){
  const [now,setNow]=useState(()=>new Date());
  useEffect(()=>{
    const timer=setInterval(()=>setNow(new Date()),30000);
    return ()=>clearInterval(timer);
  },[]);
  const missing=appointmentsWithoutProtocol(appointments,sessions,now);
  const names=new Map(patients.map(patient=>[patient.id,patient.name]));
  return <section className="panel missingProtocols" aria-label="Termine ohne Behandlungsprotokoll">
    <div className="panelHead"><h2>Termine ohne Behandlungsprotokoll <span className="count">{missing.length}</span></h2></div>
    {missing.length?<div className="tableScroll"><table>
      <thead><tr><th>Patient</th><th>Datum</th><th>Uhrzeit</th><th>Dauer</th><th aria-label="Aktionen"/></tr></thead>
      <tbody>{missing.map(item=><tr key={item.id}>
        <td><a className="patientLink" href={patientUrl(item.patient)}>{names.get(item.patient)}</a></td>
        <td>{short(item.date)}</td><td>{item.time} Uhr</td><td>{item.duration} Min.</td>
        <td><div className="missingProtocolActions">
          <button type="button" className="outline small danger" onClick={()=>onDelete(item)}><Trash2 size={15}/> Termin löschen</button>
          <a className="primary small" href={patientUrl(item.patient)+'/protokoll/'+encodeURIComponent(item.id)}>Behandlungsprotokoll erfassen</a>
        </div></td>
      </tr>)}</tbody>
    </table></div>:<p className="empty">Keine vergangenen Termine ohne Behandlungsprotokoll.</p>}
  </section>;
}
const agendaClock=new Intl.DateTimeFormat('sv-SE',{
  timeZone:'Europe/Berlin',dateStyle:'short',timeStyle:'short'
});
function AppointmentAgenda({appointments,patient,edit}){
  const [now,setNow]=useState(()=>agendaClock.format());
  useEffect(()=>{
    const timer=setInterval(()=>setNow(agendaClock.format()),15000);
    return ()=>clearInterval(timer);
  },[]);
  const next=appointments.filter(item=>!item.cancelled&&item.date+' '+item.time>now).sort(order).slice(0,10);
  const groups=new Map();
  for(const item of next){
    if(!groups.has(item.date))groups.set(item.date,[]);
    groups.get(item.date).push(item);
  }
  return <section className="panel todayPanel dashboardAppointments" aria-label="Als Nächstes auf dem Plan">
    <div className="panelHead"><h2>Als Nächstes auf dem Plan</h2><span className="metricIcon purple"><CalendarDays size={18}/></span></div>
    <div className="todayList agendaDays">{groups.size?[...groups].map(([date,items])=><div key={date} className="agendaDateGroup">
      <h3><time dateTime={date}>{format(date,{weekday:'long',day:'numeric',month:'long',year:'numeric'})}</time></h3>
      {items.map((item,index)=>{
        const person=patient(item.patient);
        return <div className="todayItem" key={item.id}>
          <Avatar name={person?.name} color={colors[index%colors.length]}/>
          <span className="todayName"><a className="patientLink" href={patientUrl(item.patient)}>{person?.name}</a>
            <small>{item.duration} Min.{item.houseVisit?' · Hausbesuch':''}</small>
          </span>
          <button type="button" className="time appointmentLink" aria-label={'Termin für '+person?.name+' am '+short(item.date)+' um '+item.time+' bearbeiten'}
            onClick={()=>edit(item)}><Clock3 size={13}/>{item.time}</button>
        </div>;
      })}
    </div>):<p className="empty">Keine weiteren Termine geplant.</p>}</div>
  </section>;
}
function isManualInvoice(form,invoices){
  const original=invoices.find(item=>item.id===form.id);
  return Boolean(original&&!original.prescription&&!original.sessionIds?.length&&!form.prescription&&!form.sessionIds?.length);
}
function RecordFields({type,form,patients,findings,invoices,prescriptions,change}){
  const input=(key,label,options={})=><label>{label}<input value={form[key]??''} onChange={e=>change(key,e.target.value)} {...options}/></label>;
  const select=(key,label,options)=><label>{label}<select required value={form[key]||''} onChange={e=>change(key,e.target.value)}>{options}</select></label>;
  const checkbox=(label,key='sms')=><label className="checkbox"><input type="checkbox" checked={!!form[key]} onChange={e=>change(key,e.target.checked)}/>{label}</label>;
  const manualInvoice=isManualInvoice(form,invoices);
  const patientPrescriptions=prescriptions.filter(entry=>entry.patient===form.patient&&entry.date&&entry.date<=today);
  if(type==='patients')return <>{input('name','Vollständiger Name',{required:true,maxLength:150})}<div className="formGrid">{input('email','E-Mail',{type:'email'})}{input('phone','Telefon (z. B. +491701234567)',{type:'tel'})}</div>{input('birth','Geburtsdatum',{type:'date',max:today})}{input('street','Straße und Hausnummer',{maxLength:160,autoComplete:'street-address'})}<div className="formGrid">{input('postcode','Postleitzahl',{maxLength:20,autoComplete:'postal-code'})}{input('city','Ort',{maxLength:100,autoComplete:'address-level2'})}</div>{input('country','Land',{maxLength:100,autoComplete:'country-name'})}{input('iban','Patienten-IBAN',{placeholder:'AT…',autoCapitalize:'characters',spellCheck:false})}{checkbox('Einwilligung für SMS-Erinnerungen liegt vor')}{checkbox('Einwilligung für Rechnungsversand per E-Mail liegt vor','emailConsent')}{form.emailConsent&&input('emailAlternate','Weitere freigegebene Empfängeradresse',{type:'email',maxLength:254})}</>;
  return <>{select('patient','Patient',[<option key="" value="">Patient auswählen</option>,...patients.map(p=><option key={p.id} value={p.id}>{p.name}</option>)])}{!patients.length&&<p>Lege zuerst einen Patienten an.</p>}
    {type==='appointments'?<><div className="formGrid">{input('date','Datum',{type:'date',required:true})}{input('time','Uhrzeit',{type:'time',required:true})}{input('duration','Dauer (Min.)',{type:'number',min:5,max:480,required:true})}</div>{checkbox('Hausbesuch','houseVisit')}{checkbox('SMS-Erinnerung für diesen Termin planen')}</>:<>
      {input('title',type==='findings'?'Titel':'Betreff',{required:true})}{type==='findings'&&input('date','Datum',{type:'date',required:true})}{type==='invoices'&&manualInvoice&&input('amount','Betrag (€)',{type:'number',min:0.01,max:1000000,step:0.01,required:true})}
      {type==='invoices'&&form.patient&&(patientPrescriptions.length>0||form.prescription)&&<label>Abrechnung nach
        <select value={form.prescription||''} onChange={event=>change('prescription',event.target.value)}>
          <option value="">Dokumentierte Behandlungen</option>
          {form.prescription&&!patientPrescriptions.some(entry=>entry.id===form.prescription)&&<option value={form.prescription} disabled>Verordnung nicht verfügbar</option>}
          {patientPrescriptions.map(entry=><option key={entry.id} value={entry.id}>Ganze Verordnung · {compactPrescription(entry)}</option>)}
        </select>
      </label>}
      {type==='invoices'&&form.prescription&&<p className="hint">Die verordnete Anzahl und Dauer bestimmen die Rechnungsposition. Die aufgeführten Behandlungstage stammen aus der Dokumentation.</p>}
      {type==='invoices'&&form.patient&&!form.prescription&&<InvoiceSessionFields form={form} findings={findings} invoices={invoices} prescriptions={prescriptions} change={change}/>}
      {type==='invoices'&&!manualInvoice&&<>
        {!form.prescription&&select('positionMode','Positionen',Object.entries(positionModes).map(([key,label])=><option key={key} value={key}>{label}</option>))}
        <InvoiceQuote api={api} invoice={form.id} patient={form.patient} sessionIds={form.sessionIds} prescription={form.prescription} findings={findings} prescriptions={prescriptions} mode={form.prescription?'grouped':form.positionMode}/>
      </>}
      {type==='findings'&&<label>Befund und Verlauf<textarea rows={6} value={form.notes} onChange={e=>change('notes',e.target.value)} required/></label>}
    </>}
  </>;
}
function InvoiceSessionFields({form,findings,invoices,prescriptions,change}){
  const selected=form.sessionIds||[];
  const billed=invoicedSessionIds(invoices,form.patient,form.id);
  const sessions=findings.filter(item=>isBillableSession(item,form.patient,today)&&(!billed.has(item.id)||selected.includes(item.id))).sort((a,b)=>order(b,a));
  const missing=selected.filter(id=>!sessions.some(session=>session.id===id));
  const prescriptionsById=new Map(prescriptions.filter(entry=>entry.patient===form.patient).map(entry=>[entry.id,entry]));
  if(!sessions.length&&!missing.length)return <p>Für diesen Patienten sind keine unverrechneten Behandlungen verfügbar.</p>;
  const allSelected=sessions.every(session=>selected.includes(session.id));
  return <fieldset className="invoiceSessionOptions">
    <legend>Behandlungen zur Verrechnung</legend>
    <div><button type="button" className="outline small" onClick={()=>change('sessionIds',allSelected?[]:[...missing,...sessions.map(session=>session.id)])}>
      {allSelected?'Auswahl aufheben':'Alle auswählen'}
    </button></div>
    {sessions.map(item=>{
      const prescription=prescriptionsById.get(item.prescription);
      const service=prescription&&prescriptionService(prescription.services,item.therapy,item.prescriptionService);
      return <label className="checkbox" key={item.id}>
      <input type="checkbox" checked={selected.includes(item.id)} onChange={event=>change('sessionIds',event.target.checked?[...selected,item.id]:selected.filter(id=>id!==item.id))}/>
      <span>{short(item.date)}{item.time?' · '+item.time+' Uhr':''}{item.duration?' · '+item.duration+' min':''} · {therapyTypes[item.therapy||defaultTherapyType]}{item.houseVisit?' · Hausbesuch':''}
        {service&&<small className="hint invoiceSessionPrescription">Verordnungsposition: {compactPrescription(prescription,[service])}</small>}
        <PrescriptionDurationWarning duration={item.duration} prescription={service}/>
      </span>
    </label>;})}
    {missing.map(id=><label className="checkbox" key={id}>
      <input type="checkbox" checked onChange={()=>change('sessionIds',selected.filter(item=>item!==id))}/>
      Behandlung nicht mehr verfügbar
    </label>)}
  </fieldset>;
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
  if(/^\/rechnung\/?$/.test(location.pathname)){
    const code=location.hash.slice(1);
    return <PublicDownload token={/^[A-Za-z0-9_-]{43}$/.test(code)?code:null} Brand={Brand}/>;
  }
  return <MainRoot/>;
}
function MainRoot(){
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
