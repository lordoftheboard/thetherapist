// Zugriffsprotokoll je Praxis. Enthält nur IDs, Routen und Status, keine Inhalte.

export const audit={
  log:(db,{at=Date.now(),user,userName,role,method,route,target,status})=>db.prepare(`INSERT INTO audit_log
    (at,user,user_name,role,method,route,target,status) VALUES (?,?,?,?,?,?,?,?)`).run(at,user??null,userName??null,role??null,method,route,target??null,status),
  // Neueste Einträge zuerst; before ist die ID des ältesten bereits geladenen Eintrags.
  list:(db,{before=null,limit=100,target=null}={})=>db.prepare(`SELECT id,at,user,user_name AS userName,role,method,route,target,status
    FROM audit_log WHERE (? IS NULL OR id<?) AND (? IS NULL OR target=?) ORDER BY id DESC LIMIT ?`).all(before,before,target,target,limit),
  all:db=>db.prepare('SELECT at,user_name AS userName,role,method,route,target,status FROM audit_log ORDER BY id').all(),
  // Löscht Einträge, die älter als die Aufbewahrungsfrist sind.
  prune:(db,before)=>db.prepare('DELETE FROM audit_log WHERE at<?').run(before).changes
};
