// Betriebsprofile (ARCHITEKTUR.md, Abschnitt 2). Ein Programm, drei Profile:
//   local  Notebook einer Therapeutin oder eines Therapeuten, nur 127.0.0.1
//   lan    Server im Praxisnetz einer Gruppenpraxis, TLS verpflichtend
//   saas   Betrieb für viele Praxen, TLS und Verschlüsselung verpflichtend
// Das Profil legt nur Rahmenbedingungen fest; die Fachlogik ist überall gleich.
import {resolve, relative, isAbsolute, join} from 'node:path';
import {homedir} from 'node:os';

export class ProfileError extends Error {}

export const profiles={
  // downloadLinks: Rechnungen per Link nur im SaaS, das ohnehin öffentlich
  // erreichbar betrieben wird. Lokal und im Praxisnetz geht die Rechnung
  // immer als kennwortgeschütztes PDF im Anhang hinaus.
  local:{label:'Einzelplatz',singlePractice:true,setup:'open',encryptionRequired:false,mfaRequired:false,demoAllowed:true,downloadLinks:false},
  lan:{label:'Praxisnetz',singlePractice:true,setup:'code',encryptionRequired:false,mfaRequired:false,demoAllowed:false,downloadLinks:false},
  saas:{label:'SaaS',singlePractice:false,setup:'cli',encryptionRequired:true,mfaRequired:true,demoAllowed:true,downloadLinks:true}
};

const loopback=address=>/^(127\.\d+\.\d+\.\d+|::1|localhost)$/.test(address);
const loopbackUrl=/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const inside=(dir,file)=>{const path=relative(dir,file);return path===''||(!path.startsWith('..')&&!isAbsolute(path));};

// Liest das Profil aus der Umgebung und prüft die Kombination. Wirft
// ProfileError mit einer Meldung, die sagt, was zu ändern ist.
export function loadProfile(env=process.env){
  const name=env.PRAXIS_PROFILE||'local';
  const profile=profiles[name];
  if(!profile)throw new ProfileError('PRAXIS_PROFILE muss local, lan oder saas sein.');
  const port=Number(env.PORT||3000);
  if(!Number.isInteger(port)||port<1||port>65535)throw new ProfileError('PORT ist ungültig.');
  const dataDir=resolve(env.DATA_DIR||'data');

  // Demo-Modus nur ausdrücklich, und nie auf einem Server im Praxisnetz.
  const demo=env.DEMO==='1';
  if(demo&&!profile.demoAllowed)throw new ProfileError('Im Profil '+name+' ist der Demo-Modus nicht erlaubt.');

  const tls=env.TLS_CERT_FILE||env.TLS_KEY_FILE?{cert:env.TLS_CERT_FILE,key:env.TLS_KEY_FILE}:null;
  if(tls&&(!tls.cert||!tls.key))throw new ProfileError('Für TLS werden TLS_CERT_FILE und TLS_KEY_FILE benötigt.');

  let bind=env.PRACTICE_BIND_ADDRESS;
  let publicUrl=env.PUBLIC_URL||'';
  if(name==='local'){
    // Ausschließlich auf dem eigenen Rechner erreichbar.
    bind??='127.0.0.1';
    if(!loopback(bind))throw new ProfileError('Im Profil local lauscht der Server nur auf 127.0.0.1. Für andere Geräte das Profil lan verwenden.');
    // Ohne PUBLIC_URL gibt es keine öffentlichen Links (Fragebögen, Downloads).
    if(publicUrl&&!loopbackUrl.test(publicUrl)&&!publicUrl.startsWith('https://'))throw new ProfileError('PUBLIC_URL muss HTTPS verwenden oder auf localhost zeigen.');
  }else{
    if(!publicUrl.startsWith('https://'))throw new ProfileError('Im Profil '+name+' ist PUBLIC_URL mit https:// erforderlich.');
    // Ohne eigenes Zertifikat steht ein TLS-Proxy auf demselben Rechner davor.
    // Dann bleibt der unverschlüsselte Port auf 127.0.0.1, damit niemand im
    // Netz am Proxy vorbei Klartext sendet.
    bind??=tls?'0.0.0.0':'127.0.0.1';
    if(!tls&&!loopback(bind)&&env.ALLOW_PLAIN_HTTP_BEHIND_PROXY!=='1'){
      throw new ProfileError('Ohne TLS_CERT_FILE/TLS_KEY_FILE lauscht der Server nur auf 127.0.0.1 hinter einem TLS-Proxy. '+
        'Steht der Proxy auf einem anderen Rechner, ALLOW_PLAIN_HTTP_BEHIND_PROXY=1 setzen und das Netz dazwischen absichern.');
    }
  }
  if(publicUrl){
    try{new URL(publicUrl);}catch{throw new ProfileError('PUBLIC_URL ist keine gültige Adresse.');}
    publicUrl=publicUrl.replace(/\/+$/,'');
  }

  // Schlüssel des Servers für Anmeldegeheimnisse (TOTP). Er liegt nicht im
  // Datenverzeichnis, damit eine Kopie der Datenbanken ihn nicht enthält.
  const serverKeyFile=resolve(env.SERVER_KEY_FILE||(name==='saas'?'':join(env.XDG_CONFIG_HOME||join(homedir(),'.config'),'praxisraum','server.key')));
  if(name==='saas'&&!env.SERVER_KEY_FILE)throw new ProfileError('Im Profil saas ist SERVER_KEY_FILE erforderlich (Datei mit 32 zufälligen Bytes, außerhalb von DATA_DIR).');
  if(inside(dataDir,serverKeyFile))throw new ProfileError('SERVER_KEY_FILE darf nicht in DATA_DIR liegen, sonst enthält jede Sicherung der Daten auch den Schlüssel.');

  const retention=Number(env.AUDIT_RETENTION_DAYS||1095);
  if(!Number.isInteger(retention)||retention<30)throw new ProfileError('AUDIT_RETENTION_DAYS muss eine ganze Zahl ab 30 sein.');

  return {name,...profile,port,bind,publicUrl:publicUrl||null,tls,demo,dataDir,serverKeyFile,
    // In der lokalen Variante sind nur Aufrufe über localhost zulässig
    // (Schutz gegen DNS-Rebinding aus dem Browser).
    allowedHosts:name==='local'?new Set(['localhost','127.0.0.1','[::1]']):null,
    // Der Schlüssel darf bei local und lan beim ersten Start erzeugt werden;
    // im SaaS stellt ihn der Betreiber bereit.
    createServerKey:name!=='saas',
    auditRetentionDays:retention};
}

// Host-Kopfzeile ohne Port, für die Prüfung gegen DNS-Rebinding.
export function hostName(header=''){
  const value=String(header).toLowerCase();
  return value.startsWith('[')?value.slice(0,value.indexOf(']')+1):value.split(':')[0];
}
