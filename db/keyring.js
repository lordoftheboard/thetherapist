// Verpackte Schlüssel und Eingänge einer Praxis (ARCHITEKTUR.md, Abschnitt 5).

export const keyWraps={
  get:(db,holder)=>db.prepare('SELECT * FROM key_wraps WHERE holder=?').get(holder),
  holders:db=>db.prepare('SELECT holder,kind,created FROM key_wraps ORDER BY created').all(),
  put:(db,{holder,kind,salt=null,params=null,wrapped})=>db.prepare(`INSERT OR REPLACE INTO key_wraps
    (holder,kind,salt,params,wrapped,created) VALUES (?,?,?,?,?,?)`).run(holder,kind,salt,params,wrapped,Date.now()),
  delete:(db,holder)=>db.prepare('DELETE FROM key_wraps WHERE holder=?').run(holder),
  clear:db=>db.prepare('DELETE FROM key_wraps').run()
};

export const practiceKeys={
  exist:db=>Boolean(db.prepare('SELECT 1 FROM practice_keys LIMIT 1').get()),
  all:db=>db.prepare('SELECT * FROM practice_keys ORDER BY id').all(),
  nextId:db=>db.prepare('SELECT COALESCE(MAX(id),0)+1 AS id FROM practice_keys').get().id,
  add:(db,{id,purpose,publicKey=null,wrapped})=>db.prepare('INSERT INTO practice_keys VALUES (?,?,?,?,?)').run(id,purpose,publicKey,wrapped,Date.now()),
  clear:db=>db.prepare('DELETE FROM practice_keys').run()
};

// Eingänge, die ohne entsperrte Praxis ankommen (z. B. öffentliche Fragebögen).
// body ist mit dem öffentlichen Inbox-Schlüssel der Praxis verschlüsselt.
export const inbox={
  add:(db,{id,kind,body})=>db.prepare('INSERT INTO inbox VALUES (?,?,?,?)').run(id,kind,Date.now(),body),
  all:db=>db.prepare('SELECT * FROM inbox ORDER BY created').all(),
  count:db=>db.prepare('SELECT COUNT(*) AS count FROM inbox').get().count,
  delete:(db,id)=>db.prepare('DELETE FROM inbox WHERE id=?').run(id)
};
