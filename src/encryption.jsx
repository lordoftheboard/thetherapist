import React,{useEffect,useState} from 'react';

function useAction(){
  const [error,setError]=useState(''), [working,setWorking]=useState(false);
  async function run(action){
    if(working)return;
    setWorking(true);setError('');
    try{await action();}
    catch(cause){setError(cause.message);}
    finally{setWorking(false);}
  }
  return {error,working,run,setError};
}

export function UnlockScreen({api,account,onUnlocked,onLogout,Brand}){
  const [recovery,setRecovery]=useState(false);
  const {error,working,run,setError}=useAction();
  return <div className="loading"><Brand/><form className="panel login" onSubmit={event=>{
    event.preventDefault();
    const values=Object.fromEntries(new FormData(event.currentTarget));
    run(async()=>{
      try{await api('unlock','POST',values);}
      catch(cause){if(cause.result?.recoveryNeeded)setRecovery(true);throw cause;}
      await onUnlocked();
    });
  }}>
    <h1>Praxisdaten entsperren</h1>
    <p>Die Patientendaten von {account.name} sind verschlüsselt. Nach einem Neustart des Servers oder wenn noch niemand angemeldet war, entsperrt dein Passwort sie wieder.</p>
    <label>Dein Passwort<input type="password" name="password" required autoFocus autoComplete="current-password"/></label>
    {recovery&&<label>Wiederherstellungsschlüssel<input name="recoveryKey" required autoComplete="off" spellCheck={false} placeholder="XXXX-XXXX-…"/></label>}
    {error&&<p className="error" role="alert">{error}</p>}
    <button className="primary" disabled={working}>Entsperren</button>
    {!recovery&&<button type="button" className="outline" onClick={()=>{setError('');setRecovery(true);}}>Mit Wiederherstellungsschlüssel</button>}
    <button type="button" className="outline" onClick={onLogout}>Abmelden</button>
  </form></div>;
}

export function RecoveryKey({value,onDone}){
  const [stored,setStored]=useState(false);
  return <div className="recoveryKey">
    <p><b>Wiederherstellungsschlüssel.</b> Er wird nur jetzt angezeigt. Drucke ihn aus oder schreibe ihn ab und verwahre ihn getrennt vom Computer, etwa im Praxistresor. Ohne ihn sind die Daten verloren, wenn alle Passwörter vergessen werden.</p>
    <p>Im Alltag brauchst du ihn nicht, die Anmeldung mit Passwort genügt. Du gibst ihn nur ein, wenn kein Passwort mehr funktioniert, etwa nachdem ein Passwort zurückgesetzt wurde.</p>
    <code>{value}</code>
    <div className="formActions">
      <button type="button" className="outline" onClick={()=>navigator.clipboard?.writeText(value)}>Kopieren</button>
      <button type="button" className="outline" onClick={()=>{
        const win=window.open('','_blank');
        if(!win)return;
        win.document.title='Wiederherstellungsschlüssel';
        const pre=win.document.createElement('pre');
        pre.style.font='20px monospace';
        pre.textContent='Praxisraum – Wiederherstellungsschlüssel\n\n'+value+'\n\nNur nötig, wenn kein Passwort mehr funktioniert,\netwa nachdem ein Passwort zurückgesetzt wurde.\nGetrennt vom Computer aufbewahren.\n\nErstellt am '+new Date().toLocaleString('de-AT');
        win.document.body.append(pre);
        win.print();
      }}>Drucken</button>
    </div>
    <label className="checkbox"><input type="checkbox" checked={stored} onChange={event=>setStored(event.target.checked)}/>Ich habe den Schlüssel sicher verwahrt.</label>
    <button type="button" className="primary" disabled={!stored} onClick={onDone}>Fertig</button>
  </div>;
}

function ConfirmDialog({Dialog,title,children,action,onClose,onDone,api,danger}){
  const {error,working,run}=useAction();
  return <Dialog title={title} onClose={onClose}>
    <form className="recordForm" onSubmit={event=>{
      event.preventDefault();
      const password=new FormData(event.currentTarget).get('password');
      run(async()=>onDone(await api(action.url,'POST',{...action.body,password})));
    }}>
      {children}
      <label>Zur Bestätigung dein Passwort<input type="password" name="password" required autoFocus autoComplete="current-password"/></label>
      {error&&<p className="error" role="alert">{error}</p>}
      <div className="formActions"><button className={danger?'primary danger':'primary'} disabled={working}>{action.label}</button><button type="button" className="outline" onClick={onClose}>Abbrechen</button></div>
    </form>
  </Dialog>;
}

export function EncryptionPanel({api,Dialog,account,notify}){
  const [state,setState]=useState(null), [modal,setModal]=useState(null), [recoveryKey,setRecoveryKey]=useState(''), [error,setError]=useState('');
  const load=()=>api('encryption').then(setState).catch(cause=>setError(cause.message));
  useEffect(()=>{load();},[]);
  useEffect(()=>{
    if(!state?.switching)return;
    const id=setTimeout(load,1000);
    return ()=>clearTimeout(id);
  },[state]);
  const enabled=state?.mode==='aead';
  const missing=state?.users.filter(user=>!user.hasKey)||[];
  return <section className="panel encryptionPanel">
    <div className="panelHead"><div><h2>Verschlüsselung der Patientendaten</h2><p>Patientenakten, Verlauf, Fotos, Rechnungsinhalte, Mails und Bankbuchungen werden in der Datenbank verschlüsselt gespeichert. Einstellungen, Tarife und Vorlagen bleiben lesbar.</p></div>
      {state&&<span className={'status '+(enabled?'mint':'orange')}><i/>{state.switching?(state.switching==='aead'?'Wird verschlüsselt':'Wird entschlüsselt'):enabled?'Eingeschaltet':'Ausgeschaltet'}</span>}</div>
    <div className="encryptionBody">
      {error&&<p className="error" role="alert">{error}</p>}
      {recoveryKey&&<RecoveryKey value={recoveryKey} onDone={()=>setRecoveryKey('')}/>}
      {state&&!recoveryKey&&<>
        {state.switching&&<p>Die bestehenden Daten werden umgeschrieben. Noch {state.remaining} Werte. Du kannst dabei normal weiterarbeiten.</p>}
        {enabled?<>
          <p>Der Schlüssel liegt nur im Arbeitsspeicher, solange jemand angemeldet ist. Nach einem Neustart des Servers entsperrt die nächste Anmeldung die Daten. Eine gestohlene Datenbankdatei oder Sicherung ist ohne Passwort oder Wiederherstellungsschlüssel nicht lesbar.</p>
          {missing.length>0&&<p className="demoNotice">Noch ohne Schlüssel: {missing.map(user=>user.displayName).join(', ')}. Sie bekommen ihn bei der nächsten Anmeldung, solange die Praxis entsperrt ist.</p>}
          {!state.recovery&&<p className="error">Es gibt keinen Wiederherstellungsschlüssel. Bitte erzeuge einen.</p>}
          {state.inbox>0&&<p>{state.inbox} Eingänge warten auf die Verarbeitung.</p>}
        </>:<p>Empfohlen, sobald die Praxis Patientendaten erfasst. Beim Einschalten erhältst du einen Wiederherstellungsschlüssel, den du getrennt verwahren musst. Ein vergessenes Passwort kann ohne ihn niemand ersetzen, auch nicht der Support.</p>}
      </>}
    </div>
    {state&&!recoveryKey&&!account.demo&&!state.switching&&<div className="sectionActions formActions">
      {enabled?<>
        <button className="outline" onClick={()=>setModal('recovery')}>Neuen Wiederherstellungsschlüssel erzeugen</button>
        {!state.required&&<button className="outline danger" onClick={()=>setModal('disable')}>Verschlüsselung ausschalten</button>}
      </>:<button className="primary" onClick={()=>setModal('enable')}>Verschlüsselung einschalten</button>}
    </div>}
    {modal==='enable'&&<ConfirmDialog Dialog={Dialog} api={api} title="Verschlüsselung einschalten" onClose={()=>setModal(null)}
      action={{url:'encryption',body:{mode:'aead'},label:'Einschalten'}}
      onDone={result=>{setModal(null);setRecoveryKey(result.recoveryKey);setState(result);notify('Die Verschlüsselung ist eingeschaltet.');}}>
      <p>Danach erzeugt Praxisraum einen Wiederherstellungsschlüssel. Er wird nur einmal angezeigt.</p>
    </ConfirmDialog>}
    {modal==='recovery'&&<ConfirmDialog Dialog={Dialog} api={api} title="Neuer Wiederherstellungsschlüssel" onClose={()=>setModal(null)}
      action={{url:'encryption/recovery',body:{},label:'Erzeugen'}}
      onDone={result=>{setModal(null);setRecoveryKey(result.recoveryKey);load();}}>
      <p>Der bisherige Wiederherstellungsschlüssel ist danach ungültig.</p>
    </ConfirmDialog>}
    {modal==='disable'&&<ConfirmDialog Dialog={Dialog} api={api} title="Verschlüsselung ausschalten" danger onClose={()=>setModal(null)}
      action={{url:'encryption',body:{mode:'none'},label:'Ausschalten'}}
      onDone={result=>{setModal(null);setState(result);notify('Die Daten werden entschlüsselt.');}}>
      <p>Alle Patientendaten werden wieder im Klartext gespeichert. Schlüssel und Wiederherstellungsschlüssel werden gelöscht.</p>
    </ConfirmDialog>}
  </section>;
}
