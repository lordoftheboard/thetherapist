// Dokumente in der Patientenakte und Import von Patientenordnern
// (Einstellungen → Patientenordner importieren).
import React,{useEffect,useMemo,useState} from 'react';
import {FileText, FolderInput, Image as ImageIcon, Trash2, Upload, Download, Undo2} from 'lucide-react';
import {parseFolderName,matchPatients,skipReason,maxDocumentBytes,isPhotoFile} from '../patient-import.js';
import {isTextDocument} from '../history-blocks.js';
import {DocumentViewer} from './document-viewer.jsx';

const berlinDate=time=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin'}).format(time);
const shortDate=value=>value?new Intl.DateTimeFormat('de-AT',{day:'2-digit',month:'2-digit',year:'numeric'}).format(new Date(value)):'—';
const count=(value,one,many)=>value+' '+(value===1?one:many);
const dateTime=value=>new Intl.DateTimeFormat('de-AT',{dateStyle:'short',timeStyle:'short'}).format(value);
export function fileSize(bytes){
  if(bytes<1024)return bytes+' B';
  if(bytes<1024*1024)return Math.round(bytes/1024)+' KB';
  return (bytes/1024/1024).toLocaleString('de-AT',{maximumFractionDigits:1})+' MB';
}

// Lädt eine Datei als Rohdaten hoch; Name und Änderungsdatum gehen in die Adresse.
function sendFile(api,path,file,params){
  const query=new URLSearchParams({...params,name:params.name??file.name,modified:berlinDate(file.lastModified||Date.now())});
  return api(path+'?'+query,'POST',new Blob([file],{type:'application/octet-stream'}));
}

export function PatientDocuments({api,patientId,Dialog,onRemoved}){
  const [documents,setDocuments]=useState(null), [busy,setBusy]=useState(false), [error,setError]=useState(''), [confirm,setConfirm]=useState(null);
  const [viewing,setViewing]=useState(null);
  const load=()=>api('patients/'+encodeURIComponent(patientId)+'/documents').then(setDocuments).catch(cause=>setError(cause.message));
  useEffect(()=>{load();},[patientId]);
  async function upload(event){
    const files=[...event.target.files];
    event.target.value='';
    setBusy(true);setError('');
    const problems=[];
    for(const file of files){
      if(file.size>maxDocumentBytes){problems.push(file.name+': größer als 50 MB');continue;}
      try{
        const result=await sendFile(api,'patients/'+encodeURIComponent(patientId)+'/documents',file,{});
        if(result.skipped)problems.push(file.name+': liegt schon in der Akte');
      }catch(cause){problems.push(file.name+': '+cause.message);if(cause.status===423)break;}
    }
    await load();
    setBusy(false);
    if(problems.length)setError(problems.join(' · '));
  }
  async function remove(id){
    setBusy(true);setError('');
    try{await api('documents/'+encodeURIComponent(id),'DELETE');setConfirm(null);await load();await onRemoved?.();}
    catch(cause){setError(cause.message);}
    finally{setBusy(false);}
  }
  return <section className="panel patientDocuments" aria-label="Dokumente">
    <div className="panelHead"><h2>Dokumente {documents?.length?<span className="count">{documents.length}</span>:null}</h2>
      <label className="outline small upload"><Upload size={15}/> Hochladen<input type="file" multiple disabled={busy} onChange={upload}/></label></div>
    {error&&<p className="error" role="alert">{error}</p>}
    {documents===null?<p className="empty">Wird geladen …</p>:documents.length?<ul className="documentList">{documents.map(item=>{
      const url='/api/documents/'+encodeURIComponent(item.id);
      const Icon=item.mime.startsWith('image/')?ImageIcon:FileText;
      const base=item.name.split('/').pop(), folder=item.name.includes('/')?item.name.slice(0,item.name.lastIndexOf('/')):'';
      return <li key={item.id}>
        <Icon size={18} aria-hidden="true"/>
        <div className="documentName">
          <button type="button" className="documentOpen" onClick={()=>setViewing(documents.indexOf(item))} title="Ansehen">{base}</button>
          <small>{folder&&folder+' · '}{shortDate(item.modified||item.created)} · {fileSize(item.size)}{item.imported?' · importiert':''}</small>
        </div>
        {confirm===item.id
          ?<span className="documentConfirm"><button type="button" className="outline small danger" disabled={busy} onClick={()=>remove(item.id)}>Löschen</button><button type="button" className="outline small" onClick={()=>setConfirm(null)}>Behalten</button></span>
          :<span className="documentActions">
            <a className="iconBtn" href={url+'?download'} download={base} aria-label={base+' herunterladen'}><Download size={15}/></a>
            <button type="button" className="iconBtn danger" disabled={busy} aria-label={base+' löschen'} onClick={()=>setConfirm(item.id)}><Trash2 size={15}/></button>
          </span>}
      </li>;
    })}</ul>:<p className="empty">Noch keine Dokumente. Lade Befunde, Bilder oder Schriftverkehr hoch.</p>}
    {viewing!==null&&documents?.[viewing]&&<DocumentViewer documents={documents} index={viewing} onIndex={setViewing} Dialog={Dialog} onClose={()=>setViewing(null)}/>}
  </section>;
}

// Gruppiert die gewählten Dateien nach Patientenordner.
export function groupFiles(files,patients){
  const groups=new Map(), skipped=[];
  for(const file of files){
    const path=(file.webkitRelativePath||file.name).split('/');
    const relative=path.slice(1).join('/');
    if(path.length<3){skipped.push({path:path.join('/'),reason:'Liegt nicht in einem Patientenordner'});continue;}
    const reason=skipReason(relative,file.size)||(file.size>maxDocumentBytes?'Größer als 50 MB':null);
    if(reason){skipped.push({path:path.join('/'),reason});continue;}
    const folder=path[1];
    if(!groups.has(folder)){
      const parsed=parseFolderName(folder);
      const candidates=matchPatients(parsed,patients);
      groups.set(folder,{folder,parsed,name:parsed.name,candidates,target:candidates.length===1?candidates[0].id:candidates.length?'':'new',include:true,files:[]});
    }
    groups.get(folder).files.push({file,name:path.slice(2).join('/')});
  }
  return {groups:[...groups.values()].sort((a,b)=>a.name.localeCompare(b.name,'de')),skipped,root:files[0]?.webkitRelativePath?.split('/')[0]||''};
}

export function PatientImport({api,patients,onImported}){
  const [selection,setSelection]=useState(null), [progress,setProgress]=useState(null), [report,setReport]=useState(null);
  const [extract,setExtract]=useState(false);
  const [history,setHistory]=useState([]), [error,setError]=useState(''), [undoing,setUndoing]=useState(null), [confirmUndo,setConfirmUndo]=useState(null);
  const loadHistory=()=>api('imports').then(setHistory).catch(cause=>setError(cause.message));
  useEffect(()=>{loadHistory();},[]);
  const update=(folder,change)=>setSelection(previous=>({...previous,groups:previous.groups.map(group=>group.folder===folder?{...group,...change}:group)}));
  const chosen=useMemo(()=>selection?.groups.filter(group=>group.include)||[],[selection]);
  const unresolved=chosen.filter(group=>!group.target||(group.target==='new'&&!group.name.trim()));
  const fileCount=chosen.reduce((sum,group)=>sum+group.files.length,0);
  const chosenFiles=chosen.flatMap(group=>group.files);
  const photoCount=chosenFiles.filter(item=>isPhotoFile(item.name)).length;
  const textCount=chosenFiles.filter(item=>isTextDocument(item.name)).length;

  function choose(event){
    const files=[...event.target.files];
    event.target.value='';
    setReport(null);setError('');
    if(!files.length)return;
    setSelection(groupFiles(files,patients));
  }

  async function run(){
    setError('');
    const result={created:0,matched:0,documents:0,photos:0,entries:0,duplicates:0,unreadable:[],problems:[]};
    setProgress({done:0,total:fileCount});
    let done=0;
    // Textdokumente zuerst, Fotos zuletzt: Fotos kommen dann zum Verlaufseintrag
    // desselben Tages, falls der Import einen angelegt hat.
    const order=item=>isTextDocument(item.name)?0:isPhotoFile(item.name)?2:1;
    try{
      const {id}=await api('imports','POST',{});
      for(const group of chosen){
        let patient=group.target;
        try{
          if(patient==='new'){
            patient=(await api('imports/'+id+'/patients','POST',{name:group.name.trim(),birth:group.parsed.birth||''})).id;
            result.created++;
          }else result.matched++;
        }catch(cause){
          result.problems.push(group.folder+': '+cause.message);
          done+=group.files.length;setProgress({done,total:fileCount});
          if(cause.status===423)throw cause;
          continue;
        }
        for(const {file,name} of [...group.files].sort((a,b)=>order(a)-order(b))){
          try{
            const stored=await sendFile(api,'imports/'+id+'/documents',file,{patient,name,...(extract?{history:'1'}:{})});
            if(stored.skipped)result.duplicates++;
            else if(stored.kind==='photo')result.photos++;
            else result.documents++;
            result.entries+=stored.entries||0;
            if(stored.history==='unreadable')result.unreadable.push(group.folder+'/'+name);
          }catch(cause){
            result.problems.push(group.folder+'/'+name+': '+cause.message);
            if(cause.status===423)throw cause;
          }
          done++;setProgress({done,total:fileCount});
        }
      }
    }catch(cause){setError(cause.message);}
    setReport({...result,skipped:selection.skipped});
    setSelection(null);setProgress(null);
    await loadHistory();
    onImported?.();
  }

  async function undo(id){
    setUndoing(id);setError('');
    try{
      const result=await api('imports/'+id,'DELETE');
      setReport({undone:result});
      setConfirmUndo(null);
      await loadHistory();
      onImported?.();
    }catch(cause){setError(cause.message);}
    finally{setUndoing(null);}
  }

  return <section className="panel patientImport" aria-label="Patientenordner importieren">
    <div className="panelHead"><div className="bankHeading"><span className="metricIcon purple"><FolderInput size={21}/></span><div><h2>Patientenordner importieren</h2>
      <p>Wähle einen Ordner mit einem Unterordner je Patient, zum Beispiel „Anna Huber“. Fotos kommen zu den Behandlungsfotos, alle anderen Dateien unverändert zu den Dokumenten der Akte; fehlende Patienten werden angelegt. Ordner aus iCloud Drive oder Google Drive vorher vollständig auf den Rechner laden.</p></div></div>
    </div>
    {error&&<p className="error bankMessage" role="alert">{error}</p>}
    {!selection&&!progress&&<label className="primary upload folderPicker"><FolderInput size={16}/> Ordner wählen
      <input type="file" webkitdirectory="" directory="" multiple onChange={choose}/></label>}

    {selection&&!progress&&<div className="importPreview">
      <p><b>{selection.root||'Ordner'}</b>: {selection.groups.length} Patientenordner, {count(selection.groups.reduce((sum,group)=>sum+group.files.length,0),'Datei','Dateien')}
        {selection.skipped.length?', außerdem '+count(selection.skipped.length,'übersprungene Datei','übersprungene Dateien'):''}.</p>
      {selection.groups.length?<div className="tableScroll"><table className="importTable">
        <thead><tr><th scope="col"><span className="visuallyHidden">Übernehmen</span></th><th scope="col">Ordner</th><th scope="col">Patient</th><th scope="col">Zuordnung</th><th scope="col">Dateien</th></tr></thead>
        <tbody>{selection.groups.map(group=><tr key={group.folder} className={group.include?'':'excluded'}>
          <td><input type="checkbox" aria-label={group.folder+' übernehmen'} checked={group.include} onChange={event=>update(group.folder,{include:event.target.checked})}/></td>
          <td>{group.folder}</td>
          <td>{group.target==='new'
            ?<input aria-label={'Name für '+group.folder} value={group.name} maxLength={150} onChange={event=>update(group.folder,{name:event.target.value})}/>
            :patients.find(patient=>patient.id===group.target)?.name||'—'}
            {group.target==='new'&&(group.parsed.swapped||group.parsed.uncertain)&&<small className={group.parsed.uncertain?'warning':'hint'}>
              {!group.name.trim().includes(' ')?'Nur ein Namensteil, bitte ergänzen':group.parsed.uncertain?'Reihenfolge von Vor- und Nachname unsicher, bitte prüfen':'Vor- und Nachname getauscht'}</small>}
            {group.target==='new'&&group.parsed.birth&&<small className="hint">Geburtsdatum {shortDate(group.parsed.birth)}</small>}</td>
          <td><select aria-label={'Zuordnung für '+group.folder} value={group.target} onChange={event=>update(group.folder,{target:event.target.value})}>
            {!group.target&&<option value="">Bitte wählen …</option>}
            {group.candidates.map(patient=><option key={patient.id} value={patient.id}>Vorhanden: {patient.name}{patient.birth?' ('+shortDate(patient.birth)+')':''}</option>)}
            <option value="new">Neu anlegen</option>
          </select>{group.candidates.length>1&&<small className="warning">{group.candidates.length} Akten mit diesem Namen</small>}</td>
          <td>{group.files.length}</td>
        </tr>)}</tbody>
      </table></div>:<p className="empty">Keine Patientenordner gefunden. Wähle den Ordner, der die Patientenordner enthält, nicht einen einzelnen Patientenordner.</p>}
      {selection.skipped.length>0&&<details className="importSkipped"><summary>{count(selection.skipped.length,'Datei wird','Dateien werden')} übersprungen</summary>
        <ul>{selection.skipped.map(item=><li key={item.path}>{item.path} – {item.reason}</li>)}</ul></details>}
      <div className="importOptions">
        <label className="checkbox"><input type="checkbox" checked={extract} onChange={event=>setExtract(event.target.checked)}/> <span><b>Verlauf extrahieren</b> – Textdokumente (Word, Pages, OpenDocument, RTF, Text) lesen und je Datumsblock einen Verlaufseintrag anlegen</span></label>
        <p className="hint">{extract
          ?(textCount?count(textCount,'Textdokument wird','Textdokumente werden')+' gelesen. Ein Block beginnt mit einer Zeile, die mit einem Datum anfängt (z. B. „22.02.2023“); Text davor wird als Vorgeschichte übernommen, ohne Datum wird alles ein Eintrag. Die Einträge erscheinen im Verlauf als „Verlaufsnotiz“ und werden nicht verrechnet. Google Docs vorher als Word-Datei herunterladen.':'In den gewählten Ordnern gibt es keine Textdokumente.')
          :'Die Dokumente werden nur abgelegt, nicht gelesen.'}
          {photoCount>0&&' '+count(photoCount,'Foto kommt','Fotos kommen')+' zu den Behandlungsfotos, sortiert nach Aufnahmetag.'}</p>
      </div>
      {unresolved.length>0&&<p className="error">Bitte für {unresolved.map(group=>group.folder).join(', ')} eine Zuordnung oder einen Namen wählen.</p>}
      <div className="dialogActions">
        <button type="button" className="outline" onClick={()=>setSelection(null)}>Abbrechen</button>
        <button type="button" className="primary" disabled={!chosen.length||unresolved.length>0} onClick={run}>{count(chosen.length,'Patient','Patienten')} mit {count(fileCount,'Datei','Dateien')} importieren</button>
      </div>
    </div>}

    {progress&&<div className="importProgress" role="status">
      <p>Dateien werden übernommen … {progress.done} von {progress.total}</p>
      <progress max={progress.total||1} value={progress.done}/>
      <p className="hint">Bitte das Fenster bis zum Abschluss geöffnet lassen.</p>
    </div>}

    {report&&!report.undone&&<div className="importReport" role="status">
      <p><b>Import abgeschlossen.</b> {count(report.documents,'Dokument','Dokumente')} und {count(report.photos,'Foto','Fotos')} übernommen{extract||report.entries?', '+count(report.entries,'Verlaufseintrag','Verlaufseinträge')+' angelegt':''}. Neu angelegt: {count(report.created,'Patient','Patienten')}, bestehenden Akten zugeordnet: {report.matched}.
        {report.duplicates?' '+count(report.duplicates,'Datei lag','Dateien lagen')+' schon in der Akte und wurde'+(report.duplicates===1?'':'n')+' übersprungen.':''}</p>
      {report.unreadable.length>0&&<details><summary className="warning">{count(report.unreadable.length,'Textdokument war','Textdokumente waren')} nicht lesbar und {report.unreadable.length===1?'liegt':'liegen'} nur als Dokument in der Akte</summary><ul>{report.unreadable.map(item=><li key={item}>{item}</li>)}</ul></details>}
      {report.problems.length>0&&<details open><summary className="error">{report.problems.length} Fehler</summary><ul>{report.problems.map(problem=><li key={problem}>{problem}</li>)}</ul></details>}
      {report.skipped.length>0&&<details><summary>{report.skipped.length} übersprungene Dateien</summary><ul>{report.skipped.map(item=><li key={item.path}>{item.path} – {item.reason}</li>)}</ul></details>}
    </div>}
    {report?.undone&&<p className="importReport" role="status">Import rückgängig gemacht: {count(report.undone.documents,'Dokument','Dokumente')}, {count(report.undone.photos,'Foto','Fotos')}, {count(report.undone.entries,'Verlaufseintrag','Verlaufseinträge')} und {count(report.undone.patients,'Patient','Patienten')} entfernt.
      {report.undone.kept.length?' Behalten, weil dort inzwischen anderes erfasst wurde: '+report.undone.kept.join(', ')+'.':''}</p>}

    {history.length>0&&<div className="importHistory"><h3>Bisherige Importe</h3><ul>{history.map(item=><li key={item.id}>
      <span>{dateTime(item.created)}{item.userName?' · '+item.userName:''} · {count(item.documents,'Dokument','Dokumente')}, {count(item.photos,'Foto','Fotos')}{item.entries?', '+count(item.entries,'Verlaufseintrag','Verlaufseinträge'):''}, {count(item.patients,'neuer Patient','neue Patienten')}{item.undone?' · rückgängig gemacht':''}</span>
      {!item.undone&&(confirmUndo===item.id
        ?<span className="documentConfirm"><button type="button" className="outline small danger" disabled={!!undoing} onClick={()=>undo(item.id)}>Wirklich rückgängig machen</button><button type="button" className="outline small" onClick={()=>setConfirmUndo(null)}>Abbrechen</button></span>
        :<button type="button" className="outline small" disabled={!!undoing||!!progress} onClick={()=>setConfirmUndo(item.id)}><Undo2 size={14}/> Rückgängig</button>)}
    </li>)}</ul></div>}
  </section>;
}
