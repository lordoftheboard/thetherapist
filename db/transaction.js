let counter=0;

// Führt fn in einem Savepoint aus. Funktioniert innerhalb einer bereits
// laufenden Transaktion und startet sonst selbst eine.
export function savepoint(db,fn){
  const name='sp_'+(++counter);
  db.exec('SAVEPOINT '+name);
  try{
    const result=fn();
    db.exec('RELEASE '+name);
    return result;
  }catch(error){
    db.exec('ROLLBACK TO '+name);
    db.exec('RELEASE '+name);
    throw error;
  }
}
