// Entsperrte Praxisschlüssel im Arbeitsspeicher, je Praxis.
// Sie liegen nur hier und nie auf der Festplatte. Ein Neustart des Servers
// sperrt alle Praxen; die nächste Anmeldung entsperrt sie wieder.
//
// Eintrag: {practiceKey, keys: Map<id,{purpose,key}>, dataKeyId, indexKey}

const unlocked=new Map();

export const vault={
  get:tenant=>unlocked.get(tenant)??null,
  isUnlocked:tenant=>unlocked.has(tenant),
  set(tenant,entry){unlocked.set(tenant,entry);},
  lock(tenant){
    const entry=unlocked.get(tenant);
    if(!entry)return false;
    // Schlüsselbytes überschreiben, soweit sie in Buffern liegen.
    entry.practiceKey?.fill?.(0);
    for(const {key} of entry.keys.values())if(Buffer.isBuffer(key))key.fill(0);
    unlocked.delete(tenant);
    return true;
  },
  tenants:()=>[...unlocked.keys()]
};
