// Zahlungen am Kartenterminal (payments/). Nur Kennungen, Beträge und Status.
const row=item=>item&&({...item,details:JSON.parse(item.details||'{}')});
const columns='id,invoice,provider,external,details,cents,status,message,created,finished,user';

export const cardPayments={
  // Legt eine Zahlung im Zustand starting an; scheitert (UNIQUE), wenn für die
  // Rechnung schon eine läuft.
  begin:(db,{id,invoice,provider,cents,user,created=Date.now()})=>db.prepare(
    "INSERT INTO card_payments (id,invoice,provider,cents,status,created,user) VALUES (?,?,?,?,'starting',?,?)").run(id,invoice,provider,cents,created,user),
  started:(db,id,{external,details})=>db.prepare("UPDATE card_payments SET external=?,details=?,status='pending' WHERE id=? AND status='starting'")
    .run(external,JSON.stringify(details||{}),id),
  // Abschluss nur aus einem laufenden Zustand; liefert true, wenn diese Anfrage
  // ihn gesetzt hat.
  finish:(db,id,status,message=null,at=Date.now())=>db.prepare(
    "UPDATE card_payments SET status=?,message=?,finished=? WHERE id=? AND status IN ('starting','pending')").run(status,message,at,id).changes===1,
  get:(db,id)=>row(db.prepare(`SELECT ${columns} FROM card_payments WHERE id=?`).get(id)),
  forInvoice:(db,invoice)=>db.prepare(`SELECT ${columns} FROM card_payments WHERE invoice=? ORDER BY created DESC`).all(invoice).map(row),
  running:(db,invoice)=>row(db.prepare(`SELECT ${columns} FROM card_payments WHERE invoice=? AND status IN ('starting','pending')`).get(invoice)),
  // Bezahlte Beträge je Rechnung, für die Zuordnung in banking.js.
  paidByInvoice:db=>new Map(db.prepare("SELECT invoice,SUM(cents) AS cents FROM card_payments WHERE status='succeeded' GROUP BY invoice").all().map(item=>[item.invoice,item.cents]))
};
