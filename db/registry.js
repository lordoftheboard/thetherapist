// Zugriff auf die zentrale Registry (accounts.sqlite): Praxen, Benutzer,
// Sitzungen und die Zuordnung öffentlicher Links zu einer Praxis.
// Die Registry enthält keine Patientendaten.
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {migrate} from './migrate.js';
import {registryMigrations} from './registry-migrations.js';
import {savepoint} from './transaction.js';
import {seal,open,context,isSealed} from '../crypto/envelope.js';
import {serverSubkey} from '../crypto/server-key.js';

export class TotpKeyError extends Error {}

// Benutzer ohne Geheimnisse, wie ihn Routen und Oberfläche sehen.
export const publicUser=user=>user&&({
  id:user.id,username:user.username,displayName:user.display_name,role:user.role,
  active:user.active===1,mfa:Boolean(user.totp_secret),mustChangePassword:user.must_change_password===1,created:user.created
});

// serverKey schützt die TOTP-Geheimnisse. Ohne ihn (nur für Werkzeuge, die
// keine Anmeldung brauchen) bleiben neue Geheimnisse Klartext.
export function openRegistry(dataDir,{serverKey=null}={}){
  const db=new DatabaseSync(join(dataDir,'accounts.sqlite'));
  db.exec('PRAGMA foreign_keys=ON');
  migrate(db,registryMigrations,'accounts.sqlite');
  const totpKey=serverKey&&serverSubkey(serverKey,'totp');
  // Ausstehendes und aktives Geheimnis teilen sich den Kontext, weil
  // enableTotp den Wert unverändert von totp_pending nach totp_secret kopiert.
  const totpContext=id=>context('registry','users','totp',[id]);
  const sealTotp=(id,secret)=>totpKey?seal(totpKey,1,secret,totpContext(id)):secret;
  const openTotp=(id,value)=>{
    if(value==null||!isSealed(value))return value??null;
    if(!totpKey)throw new TotpKeyError('Ohne Serverschlüssel ist das TOTP-Geheimnis nicht lesbar.');
    try{return open(value,totpContext(id),()=>totpKey);}
    catch{throw new TotpKeyError('Das TOTP-Geheimnis passt nicht zum Serverschlüssel. Mit reset-mfa zurücksetzen oder den richtigen SERVER_KEY_FILE angeben.');}
  };
  const users={
    create({tenant,username,displayName,role,salt=null,hash=null,mustChangePassword=false}){
      const id=randomUUID();
      db.prepare(`INSERT INTO users (id,tenant,username,display_name,role,salt,hash,must_change_password,created)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(id,tenant,username,displayName,role,salt,hash,mustChangePassword?1:0,Date.now());
      return users.get(id);
    },
    get:id=>db.prepare('SELECT * FROM users WHERE id=?').get(id),
    inTenant:(tenant,id)=>db.prepare('SELECT * FROM users WHERE tenant=? AND id=?').get(tenant,id),
    // Aktiver Benutzer einer Praxis mit Passwort, für die Anmeldung.
    findLogin:(slug,username)=>db.prepare(`SELECT u.* FROM users u JOIN accounts a ON a.id=u.tenant
      WHERE a.slug=? AND u.username=? AND u.active=1 AND u.hash IS NOT NULL AND a.demo=0`).get(slug,username),
    list:tenant=>db.prepare('SELECT * FROM users WHERE tenant=? ORDER BY display_name COLLATE NOCASE,username').all(tenant),
    usernameTaken:(tenant,username,exceptId='')=>Boolean(db.prepare('SELECT 1 FROM users WHERE tenant=? AND username=? AND id<>?').get(tenant,username,exceptId)),
    activeOwners:tenant=>db.prepare("SELECT COUNT(*) AS n FROM users WHERE tenant=? AND role='owner' AND active=1").get(tenant).n,
    update(id,{displayName,role,active}){
      savepoint(db,()=>{
        db.prepare('UPDATE users SET display_name=?,role=?,active=? WHERE id=?').run(displayName,role,active?1:0,id);
        // Deaktivierte Benutzer verlieren sofort alle Sitzungen.
        if(!active)db.prepare('DELETE FROM sessions WHERE user=?').run(id);
      });
    },
    setPassword(id,{salt,hash},{mustChange=false,keepSession=null}={}){
      savepoint(db,()=>{
        db.prepare('UPDATE users SET salt=?,hash=?,must_change_password=? WHERE id=?').run(salt,hash,mustChange?1:0,id);
        // Nach einer Passwortänderung gelten nur noch die eigene Sitzung bzw. keine.
        db.prepare('DELETE FROM sessions WHERE user=? AND token IS NOT ?').run(id,keepSession);
      });
    },
    setPendingTotp:(id,secret)=>db.prepare('UPDATE users SET totp_pending=? WHERE id=?').run(sealTotp(id,secret),id),
    // Entschlüsselte Geheimnisse für die Prüfung eines Codes.
    totpSecret:user=>openTotp(user.id,user.totp_secret),
    totpPending:user=>openTotp(user.id,user.totp_pending),
    // Verschlüsselt Geheimnisse aus der Zeit vor dem Serverschlüssel.
    sealPlainTotp(){
      if(!totpKey)return 0;
      const rows=db.prepare("SELECT id,totp_secret,totp_pending FROM users WHERE typeof(totp_secret)='text' OR typeof(totp_pending)='text'").all();
      savepoint(db,()=>{for(const row of rows){
        db.prepare('UPDATE users SET totp_secret=?,totp_pending=? WHERE id=?').run(
          row.totp_secret==null||isSealed(row.totp_secret)?row.totp_secret:sealTotp(row.id,row.totp_secret),
          row.totp_pending==null||isSealed(row.totp_pending)?row.totp_pending:sealTotp(row.id,row.totp_pending),row.id);
      }});
      return rows.length;
    },
    enableTotp:(id,counter)=>db.prepare('UPDATE users SET totp_secret=totp_pending,totp_pending=NULL,totp_last=? WHERE id=? AND totp_pending IS NOT NULL').run(counter,id).changes>0,
    disableTotp:id=>db.prepare('UPDATE users SET totp_secret=NULL,totp_pending=NULL,totp_last=NULL WHERE id=?').run(id),
    // Merkt sich den zuletzt verwendeten Zeitschritt; false, wenn er schon verwendet wurde.
    useTotp:(id,counter)=>db.prepare('UPDATE users SET totp_last=? WHERE id=? AND (totp_last IS NULL OR totp_last<?)').run(counter,id,counter).changes>0
  };
  return {
    db,
    accounts:{
      // Legt eine Praxis mit ihrem ersten Benutzer (Praxisleitung) an.
      create({id,slug,name,demo=false,owner}){
        return savepoint(db,()=>{
          db.prepare('INSERT INTO accounts (id,slug,name,demo) VALUES (?,?,?,?)').run(id,slug,name,demo?1:0);
          return users.create({tenant:id,role:'owner',...owner});
        });
      },
      get:id=>db.prepare('SELECT * FROM accounts WHERE id=?').get(id),
      setMfaRequired:(id,required)=>db.prepare('UPDATE accounts SET mfa_required=? WHERE id=?').run(required?1:0,id),
      // Praxen mit echtem Login samt Namen, für Einzelpraxis-Profile.
      practices:()=>db.prepare('SELECT id,slug,name FROM accounts WHERE demo=0 ORDER BY rowid').all(),
      bySlug:slug=>db.prepare('SELECT * FROM accounts WHERE slug=?').get(slug),
      // Praxen mit echtem Login, z. B. für den SMS-Hintergrundjob.
      withLogin:()=>db.prepare('SELECT id FROM accounts WHERE demo=0').all().map(row=>row.id)
    },
    users,
    sessions:{
      create:(tokenHash,user,expires)=>db.prepare('INSERT INTO sessions (token,user,expires) VALUES (?,?,?)').run(tokenHash,user,expires),
      // Praxis und Benutzer zu einer gültigen Sitzung eines aktiven Benutzers.
      lookup(tokenHash,now=Date.now()){
        const row=db.prepare(`SELECT a.id AS account_id,a.slug,a.name,a.demo,a.mfa_required AS account_mfa_required,u.* FROM sessions s
          JOIN users u ON u.id=s.user JOIN accounts a ON a.id=u.tenant
          WHERE s.token=? AND s.expires>? AND u.active=1`).get(tokenHash,now);
        if(!row)return null;
        const {account_id,slug,name,demo,account_mfa_required,...user}=row;
        return {account:{id:account_id,slug,name,demo:demo===1,mfa_required:account_mfa_required},user};
      },
      delete:tokenHash=>db.prepare('DELETE FROM sessions WHERE token=?').run(tokenHash),
      prune:(now=Date.now())=>db.prepare('DELETE FROM sessions WHERE expires<=?').run(now),
      // Gültige Sitzungen einer Praxis; ohne sie wird der Praxisschlüssel gesperrt.
      activeInTenant:(tenant,now=Date.now())=>db.prepare('SELECT COUNT(*) AS count FROM sessions s JOIN users u ON u.id=s.user WHERE u.tenant=? AND u.active=1 AND s.expires>?').get(tenant,now).count
    },
    questionnaireTokens:{
      create(id,tenant,expires){
        db.prepare('DELETE FROM questionnaire_tokens WHERE expires<=?').run(Date.now());
        db.prepare('INSERT INTO questionnaire_tokens (id,tenant,expires) VALUES (?,?,?)').run(id,tenant,expires);
      },
      tenant(id,now=Date.now()){
        return db.prepare('SELECT tenant FROM questionnaire_tokens WHERE id=? AND expires>?').get(id,now)?.tenant;
      }
    },
    downloadTokens:{
      create:(id,tenant,expires)=>db.prepare('INSERT INTO download_tokens (id,tenant,expires) VALUES (?,?,?)').run(id,tenant,expires),
      tenant:(id,now=Date.now())=>db.prepare('SELECT tenant FROM download_tokens WHERE id=? AND expires>?').get(id,now)?.tenant,
      // Praxen mit abgelaufenen Links; deren Dateien werden dort gelöscht.
      expiredTenants:(now=Date.now())=>db.prepare('SELECT DISTINCT tenant FROM download_tokens WHERE expires<=?').all(now).map(row=>row.tenant),
      prune:(now=Date.now())=>db.prepare('DELETE FROM download_tokens WHERE expires<=?').run(now)
    }
  };
}
