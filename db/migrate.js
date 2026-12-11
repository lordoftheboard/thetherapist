// Versionierte Schemamigrationen für SQLite.
// Der Stand einer Datenbank steht in PRAGMA user_version. Jede Migration läuft
// in einer eigenen Transaktion und erhöht die Version um genau eins.
// Eine Migration wird nach der Veröffentlichung nicht mehr verändert: Neue
// Änderungen kommen immer als zusätzliche Migration ans Ende der Liste.

export class SchemaTooNewError extends Error{
  constructor(name,found,known){
    super(`Die Datenbank ${name} hat Schemaversion ${found}, diese Programmversion kennt nur bis ${known}. Bitte eine aktuelle Version installieren.`);
    this.found=found;
    this.known=known;
  }
}

export const schemaVersion=db=>db.prepare('PRAGMA user_version').get().user_version;

export function migrate(db,migrations,name='Datenbank'){
  migrations.forEach((migration,index)=>{
    if(migration.version!==index+1)throw Error(`Migration ${migration.name} in ${name} hat Version ${migration.version}, erwartet ${index+1}.`);
  });
  const known=migrations.length;
  const current=schemaVersion(db);
  // Eine ältere Programmversion darf ein neueres Schema nicht weiterverwenden.
  if(current>known)throw new SchemaTooNewError(name,current,known);
  for(const migration of migrations.slice(current)){
    db.exec('BEGIN IMMEDIATE');
    try{
      migration.up(db);
      db.exec(`PRAGMA user_version=${migration.version}`);
      db.exec('COMMIT');
    }catch(error){
      db.exec('ROLLBACK');
      throw Object.assign(Error(`Migration ${migration.version} (${migration.name}) in ${name} fehlgeschlagen: ${error.message}`),{cause:error});
    }
  }
  return schemaVersion(db);
}
