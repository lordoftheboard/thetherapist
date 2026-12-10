// Zugriff auf die zentrale Registry (accounts.sqlite).
// Alle SQL-Anweisungen für Praxen, Anmeldedaten, Sitzungen und öffentliche
// Link-Tokens liegen hier, damit Routen nicht direkt auf Tabellen zugreifen.
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {migrate} from './migrate.js';
import {registryMigrations} from './registry-migrations.js';

export function openRegistry(dataDir){
  const db=new DatabaseSync(join(dataDir,'accounts.sqlite'));
  migrate(db,registryMigrations,'accounts.sqlite');
  return {
    db,
    accounts:{
      create({id,slug,name,user,salt=null,hash=null}){
        db.prepare('INSERT INTO accounts (id,slug,name,user,salt,hash) VALUES (?,?,?,?,?,?)').run(id,slug,name,user,salt,hash);
      },
      // Nur Praxen mit Passwort; Demo-Praxen haben keinen Login.
      findLogin(slug,user){
        return db.prepare('SELECT * FROM accounts WHERE slug=? AND user=? AND hash IS NOT NULL').get(slug,user);
      },
      withLogin(){
        return db.prepare('SELECT id FROM accounts WHERE hash IS NOT NULL').all().map(row=>row.id);
      }
    },
    sessions:{
      create(tokenHash,tenant,expires){
        db.prepare('INSERT INTO sessions (token,tenant,expires) VALUES (?,?,?)').run(tokenHash,tenant,expires);
      },
      // Liefert die Praxis zu einer gültigen Sitzung.
      account(tokenHash,now=Date.now()){
        return db.prepare('SELECT accounts.* FROM sessions JOIN accounts ON accounts.id=sessions.tenant WHERE token=? AND expires>?').get(tokenHash,now);
      },
      delete(tokenHash){
        db.prepare('DELETE FROM sessions WHERE token=?').run(tokenHash);
      }
    },
    // Zuordnung öffentlicher Fragebogen-Links zu einer Praxis.
    questionnaireTokens:{
      create(id,tenant,expires){
        db.prepare('DELETE FROM questionnaire_tokens WHERE expires<=?').run(Date.now());
        db.prepare('INSERT INTO questionnaire_tokens (id,tenant,expires) VALUES (?,?,?)').run(id,tenant,expires);
      },
      tenant(id,now=Date.now()){
        return db.prepare('SELECT tenant FROM questionnaire_tokens WHERE id=? AND expires>?').get(id,now)?.tenant;
      }
    }
  };
}
