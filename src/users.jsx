import React,{useEffect,useState} from 'react';
import {EncryptionPanel} from './encryption.jsx';

const dateTime=new Intl.DateTimeFormat('de-AT',{dateStyle:'short',timeStyle:'medium'});

function useAction(){
  const [error,setError]=useState(''), [notice,setNotice]=useState(''), [working,setWorking]=useState(false);
  async function run(action,success){
    if(working)return;
    setWorking(true);setError('');setNotice('');
    try{await action();if(success)setNotice(success);}
    catch(cause){setError(cause.message);}
    finally{setWorking(false);}
  }
  return {error,notice,working,run};
}

function Messages({error,notice}){
  return <>{error&&<p className="error" role="alert">{error}</p>}{notice&&<p className="notice" role="status">{notice}</p>}</>;
}

export function PasswordForm({api,onChanged,forced}){
  const {error,notice,working,run}=useAction();
  return <form className="recordForm" onSubmit={event=>{
    event.preventDefault();
    const form=event.currentTarget;
    const values=Object.fromEntries(new FormData(form));
    if(values.next!==values.repeat)return run(async()=>{throw Error('Die beiden neuen Passwörter stimmen nicht überein.');});
    run(async()=>{await api('account/password','POST',{current:values.current,next:values.next});form.reset();await onChanged?.();},forced?'':'Das Passwort wurde geändert. Andere Sitzungen wurden abgemeldet.');
  }}>
    <label>{forced?'Vorläufiges Passwort':'Bisheriges Passwort'}<input type="password" name="current" required autoComplete="current-password"/></label>
    <label>Neues Passwort<input type="password" name="next" required minLength={12} autoComplete="new-password"/></label>
    <label>Neues Passwort wiederholen<input type="password" name="repeat" required minLength={12} autoComplete="new-password"/></label>
    <small className="hint">Mindestens 12 Zeichen. Ein Satz aus mehreren Wörtern ist leichter zu merken.</small>
    <Messages error={error} notice={notice}/>
    <button className="primary" disabled={working}>Passwort ändern</button>
  </form>;
}

export function PasswordChangeScreen({api,account,onChanged,onLogout,Brand}){
  return <div className="loading"><Brand/><section className="panel login">
    <h1>Neues Passwort festlegen</h1>
    <p>Hallo {account.displayName}, dein Passwort wurde von der Praxisleitung vergeben. Bitte lege vor dem ersten Arbeiten ein eigenes fest.</p>
    <PasswordForm api={api} onChanged={onChanged} forced/>
    <button type="button" className="outline" onClick={onLogout}>Abmelden</button>
  </section></div>;
}

export function MfaRequiredScreen({api,account,onChanged,onLogout,Brand}){
  return <div className="loading"><Brand/><section className="panel login">
    <h1>Zwei-Faktor-Anmeldung einrichten</h1>
    <p>Hallo {account.displayName}, in dieser Praxis ist die Zwei-Faktor-Anmeldung Pflicht. Richte sie bitte vor dem ersten Arbeiten ein.</p>
    <MfaSettings api={api} account={account} onChanged={onChanged}/>
    <button type="button" className="outline" onClick={onLogout}>Abmelden</button>
  </section></div>;
}

function MfaSettings({api,account,onChanged}){
  const [setup,setSetup]=useState(null);
  const {error,notice,working,run}=useAction();
  if(account.mfa)return <>
    <p>Die Zwei-Faktor-Anmeldung ist aktiv. Bei jeder Anmeldung brauchst du zusätzlich den Code aus deiner Authenticator-App.</p>
    <form className="recordForm" onSubmit={event=>{
      event.preventDefault();
      const password=new FormData(event.currentTarget).get('password');
      run(async()=>{await api('account/mfa/disable','POST',{password});await onChanged();},'Die Zwei-Faktor-Anmeldung wurde ausgeschaltet.');
    }}>
      <label>Zum Ausschalten Passwort bestätigen<input type="password" name="password" required autoComplete="current-password"/></label>
      <Messages error={error} notice={notice}/>
      <button className="outline" disabled={working}>Zwei-Faktor-Anmeldung ausschalten</button>
    </form>
  </>;
  if(!setup)return <>
    <p>Schütze dein Konto zusätzlich mit einer Authenticator-App (z. B. Aegis, Google Authenticator oder 1Password). Für Konten mit Zugriff auf Patientendaten empfohlen.</p>
    <Messages error={error} notice={notice}/>
    <button className="primary" disabled={working} onClick={()=>run(async()=>setSetup(await api('account/mfa/setup','POST',{})))}>Einrichten</button>
  </>;
  return <>
    <p>Scanne den QR-Code mit deiner Authenticator-App und gib danach den angezeigten sechsstelligen Code ein.</p>
    <div className="mfaSetup">
      <span className="qr" role="img" aria-label="QR-Code für die Authenticator-App" dangerouslySetInnerHTML={{__html:setup.qr}}/>
      <div><small>Oder den Schlüssel manuell eingeben:</small><code>{setup.secret.match(/.{1,4}/g).join(' ')}</code></div>
    </div>
    <form className="recordForm" onSubmit={event=>{
      event.preventDefault();
      const code=new FormData(event.currentTarget).get('code');
      run(async()=>{await api('account/mfa/enable','POST',{code});setSetup(null);await onChanged();},'Die Zwei-Faktor-Anmeldung ist jetzt aktiv.');
    }}>
      <label>Code aus der App<input name="code" required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}"/></label>
      <Messages error={error} notice={notice}/>
      <div className="formActions"><button className="primary" disabled={working}>Aktivieren</button><button type="button" className="outline" onClick={()=>setSetup(null)}>Abbrechen</button></div>
    </form>
  </>;
}

export function AccountPage({api,account,onChanged}){
  return <>
    <div className="pageHead"><div><h1>Mein Konto</h1><p>{account.displayName} · {account.username} · {account.roleLabel}</p></div></div>
    {account.demo?<section className="panel accountPanel"><p>In der Demo-Praxis gibt es keine Anmeldedaten. Passwort und Zwei-Faktor-Anmeldung verwaltest du in einer echten Praxis hier.</p></section>:
    <div className="settingsGrid">
      <section className="panel accountPanel"><h2>Passwort</h2><PasswordForm api={api}/></section>
      <section className="panel accountPanel"><h2>Zwei-Faktor-Anmeldung</h2><MfaSettings api={api} account={account} onChanged={onChanged}/></section>
    </div>}
  </>;
}

function UserDialog({Dialog,api,user,roles,onClose,onSaved,self}){
  const {error,working,run}=useAction();
  const creating=!user.id;
  return <Dialog title={creating?'Benutzer anlegen':user.displayName} onClose={onClose}>
    <form className="recordForm" onSubmit={event=>{
      event.preventDefault();
      const values=Object.fromEntries(new FormData(event.currentTarget));
      run(async()=>{
        const saved=creating
          ?await api('users','POST',{username:values.username.trim(),displayName:values.displayName,role:values.role,password:values.password})
          :await api('users/'+user.id,'PUT',{displayName:values.displayName,role:values.role,active:values.active==='on'});
        onSaved(saved,creating?'Benutzer angelegt. Das Passwort muss bei der ersten Anmeldung geändert werden.':'Gespeichert.');
      });
    }}>
      <label>Name<input name="displayName" required maxLength={150} defaultValue={user.displayName}/></label>
      {creating&&<label>Benutzername<input name="username" required pattern="[a-zA-Z0-9._@\-]{2,60}" autoComplete="off"/></label>}
      <label>Rolle<select name="role" defaultValue={user.role||'therapist'} disabled={self}>{roles.map(role=><option key={role.id} value={role.id}>{role.label}</option>)}</select></label>
      {self&&<input type="hidden" name="role" value={user.role}/>}
      {creating?<label>Vorläufiges Passwort<input name="password" required minLength={12} autoComplete="new-password"/></label>
        :<label className="checkbox"><input type="checkbox" name="active" defaultChecked={user.active} disabled={self}/>Aktiv (darf sich anmelden)</label>}
      {self&&!creating&&<input type="hidden" name="active" value="on"/>}
      {error&&<p className="error" role="alert">{error}</p>}
      <div className="formActions"><button className="primary" disabled={working}>Speichern</button><button type="button" className="outline" onClick={onClose}>Abbrechen</button></div>
    </form>
  </Dialog>;
}

function ResetDialog({Dialog,api,user,onClose,onSaved}){
  const {error,working,run}=useAction();
  return <Dialog title={'Passwort für '+user.displayName} onClose={onClose}>
    <form className="recordForm" onSubmit={event=>{
      event.preventDefault();
      const password=new FormData(event.currentTarget).get('password');
      run(async()=>onSaved(await api('users/'+user.id+'/password','POST',{password}),'Vorläufiges Passwort gesetzt. Alle Sitzungen dieses Benutzers wurden beendet.'));
    }}>
      <p>Gib das vorläufige Passwort persönlich oder telefonisch weiter. Bei der nächsten Anmeldung muss ein eigenes festgelegt werden.</p>
      <label>Vorläufiges Passwort<input name="password" required minLength={12} autoComplete="new-password"/></label>
      {error&&<p className="error" role="alert">{error}</p>}
      <div className="formActions"><button className="primary" disabled={working}>Passwort setzen</button><button type="button" className="outline" onClick={onClose}>Abbrechen</button></div>
    </form>
  </Dialog>;
}

function SecurityPanel({api,account}){
  const [state,setState]=useState(null);
  const {error,notice,working,run}=useAction();
  useEffect(()=>{run(async()=>setState(await api('security')));},[]);
  if(account.demo)return null;
  return <section className="panel securityPanel">
    <div className="panelHead"><div><h2>Anmeldung und Protokoll</h2><p>Regeln für alle Benutzer der Praxis.</p></div></div>
    <div className="securityBody">
      {state&&<>
        <label className="checkbox"><input type="checkbox" checked={state.mfaRequired} disabled={working||state.mfaForced} onChange={event=>{
          const mfaRequired=event.target.checked;
          run(async()=>setState(await api('security','PUT',{mfaRequired})),mfaRequired?'Die Zwei-Faktor-Anmeldung ist jetzt Pflicht.':'Die Zwei-Faktor-Anmeldung ist jetzt freiwillig.');
        }}/>Zwei-Faktor-Anmeldung für alle Benutzer verpflichtend</label>
        {state.mfaForced&&<p>In diesem Betrieb ist sie immer Pflicht.</p>}
        {state.mfaRequired&&state.withoutMfa.length>0&&<p>Noch nicht eingerichtet: {state.withoutMfa.join(', ')}. Diese Benutzer werden bei der nächsten Anmeldung zur Einrichtung aufgefordert.</p>}
        <p>Das Zugriffsprotokoll wird {state.auditRetentionDays>=365&&state.auditRetentionDays%365===0?state.auditRetentionDays/365+' Jahre':state.auditRetentionDays+' Tage'} aufbewahrt und danach automatisch gelöscht.</p>
        <a className="outline small" href="/api/audit/export.csv" download>Zugriffsprotokoll als CSV exportieren</a>
      </>}
      <Messages error={error} notice={notice}/>
    </div>
  </section>;
}

function AuditLog({api}){
  const [entries,setEntries]=useState(null), [more,setMore]=useState(false);
  const {error,working,run}=useAction();
  const load=before=>run(async()=>{
    const page=await api('audit'+(before?'?before='+before:''));
    setEntries(previous=>before?[...previous,...page]:page);
    setMore(page.length===100);
  });
  useEffect(()=>{load();},[]);
  return <section className="panel">
    <div className="panelHead"><div><h2>Zugriffsprotokoll</h2><p>Wer hat wann welche Funktion aufgerufen. Inhalte werden nicht protokolliert.</p></div></div>
    {error&&<p className="error" role="alert">{error}</p>}
    <div className="tableScroll"><table className="auditTable"><thead><tr><th>Zeit</th><th>Benutzer</th><th>Aufruf</th><th>Datensatz</th><th>Ergebnis</th></tr></thead>
      <tbody>{entries?.map(entry=><tr key={entry.id}>
        <td>{dateTime.format(entry.at)}</td><td>{entry.userName||'–'}</td><td><code>{entry.method} {entry.route}</code></td>
        <td>{entry.target?<code title={entry.target}>{entry.target.slice(0,8)}</code>:'–'}</td>
        <td><span className={'status '+(entry.status<400?'mint':'pink')}><i/>{entry.status}</span></td>
      </tr>)}</tbody></table></div>
    {entries&&!entries.length&&<p className="empty">Noch keine Einträge.</p>}
    {more&&<div className="sectionActions"><button className="outline" disabled={working} onClick={()=>load(entries.at(-1).id)}>Ältere Einträge laden</button></div>}
  </section>;
}

export function UsersPage({api,Dialog,account,notify}){
  const [state,setState]=useState(null), [modal,setModal]=useState(null), [error,setError]=useState('');
  const reload=()=>api('users').then(setState).catch(cause=>setError(cause.message));
  useEffect(()=>{reload();},[]);
  const saved=(user,message)=>{setModal(null);notify(message);reload();};
  return <>
    <div className="pageHead"><div><h1>Benutzer & Rollen</h1><p>Lege fest, wer in der Praxis arbeitet und welche Bereiche jede Rolle sieht.</p></div>{state&&!account.demo&&<button className="primary" onClick={()=>setModal({edit:{}})}>Benutzer anlegen</button>}</div>
    {error&&<p className="error" role="alert">{error}</p>}
    {account.demo&&<p className="demoNotice">In der Demo-Praxis kannst du Benutzer ansehen, aber keine Anmeldedaten vergeben.</p>}
    {state&&<section className="panel">
      <div className="tableScroll"><table><thead><tr><th>Name</th><th>Benutzername</th><th>Rolle</th><th>Zwei-Faktor</th><th>Status</th><th/></tr></thead>
        <tbody>{state.users.map(user=><tr key={user.id}>
          <td><button className="personLink" onClick={()=>setModal({edit:user})}>{user.displayName}</button>{user.id===account.id&&<small> (du)</small>}</td>
          <td>{user.username}</td>
          <td>{state.roles.find(role=>role.id===user.role)?.label}</td>
          <td>{user.mfa?'Aktiv':'–'}</td>
          <td><span className={'status '+(user.active?(user.mustChangePassword?'orange':'mint'):'pink')}><i/>{user.active?(user.mustChangePassword?'Passwort vorläufig':'Aktiv'):'Deaktiviert'}</span></td>
          <td className="rowActions">{user.id!==account.id&&!account.demo&&<>
            <button className="outline" onClick={()=>setModal({reset:user})}>Passwort setzen</button>
            {user.mfa&&<button className="outline" onClick={()=>api('users/'+user.id+'/mfa','DELETE').then(()=>saved(user,'Zwei-Faktor-Anmeldung zurückgesetzt.')).catch(cause=>setError(cause.message))}>Zwei-Faktor zurücksetzen</button>}
          </>}</td>
        </tr>)}</tbody></table></div>
      <div className="roleList">{state.roles.map(role=><p key={role.id}><b>{role.label}:</b> {role.permissions.join(', ')}</p>)}</div>
    </section>}
    <EncryptionPanel api={api} Dialog={Dialog} account={account} notify={notify}/>
    <SecurityPanel api={api} account={account}/>
    <AuditLog api={api}/>
    {modal?.edit&&<UserDialog Dialog={Dialog} api={api} user={modal.edit} roles={state.roles} self={modal.edit.id===account.id} onClose={()=>setModal(null)} onSaved={saved}/>}
    {modal?.reset&&<ResetDialog Dialog={Dialog} api={api} user={modal.reset} onClose={()=>setModal(null)} onSaved={saved}/>}
  </>;
}

// Ersteinrichtung der Praxis (Profile local und lan).
export function SetupScreen({api,setup,profile,Brand,RecoveryKey,onDone}){
  const [recoveryKey,setRecoveryKey]=useState(null);
  const [encrypt,setEncrypt]=useState(true);
  const {error,working,run}=useAction();
  if(recoveryKey)return <div className="loading"><Brand/><section className="panel login">
    <h1>Praxis eingerichtet</h1>
    <RecoveryKey value={recoveryKey} onDone={onDone}/>
  </section></div>;
  return <div className="loading"><Brand/><form className="panel login setupForm" onSubmit={event=>{
    event.preventDefault();
    const values=Object.fromEntries(new FormData(event.currentTarget));
    run(async()=>{
      if(values.password!==values.repeat)throw Error('Die Passwörter stimmen nicht überein.');
      const result=await api('setup','POST',{code:values.code,practiceName:values.practiceName,username:values.username,displayName:values.displayName,password:values.password,encrypt});
      if(result.recoveryKey)setRecoveryKey(result.recoveryKey);else await onDone();
    });
  }}>
    <h1>Praxis einrichten</h1>
    <p>{profile==='lan'?'Praxisraum läuft als Server im Praxisnetz. Lege die Praxis und das Konto der Praxisleitung an; weitere Benutzer folgen danach unter „Benutzer & Rollen“.':
      'Praxisraum läuft auf diesem Computer. Lege die Praxis und dein Konto an.'}</p>
    {setup.code&&<label>Einrichtungscode<input name="code" required autoComplete="off" inputMode="numeric" placeholder="000000-000000-000000"/><small>Steht in der Konsole bzw. im Protokoll des Servers.</small></label>}
    <label>Name der Praxis<input name="practiceName" required maxLength={150} autoComplete="organization"/></label>
    <label>Dein Name<input name="displayName" maxLength={150} autoComplete="name"/></label>
    <label>Benutzername<input name="username" required pattern="[a-zA-Z0-9._@\-]{2,60}" autoComplete="username"/></label>
    <label>Passwort (mindestens 12 Zeichen)<input type="password" name="password" required minLength={12} autoComplete="new-password"/></label>
    <label>Passwort wiederholen<input type="password" name="repeat" required minLength={12} autoComplete="new-password"/></label>
    <label className="checkbox"><input type="checkbox" checked={encrypt} onChange={event=>setEncrypt(event.target.checked)}/>Patientendaten verschlüsseln (empfohlen)</label>
    {encrypt&&<p>Danach erhältst du einmalig einen Wiederherstellungsschlüssel, den du getrennt verwahren musst.</p>}
    <Messages error={error}/>
    <button className="primary" disabled={working}>Praxis anlegen</button>
  </form></div>;
}
