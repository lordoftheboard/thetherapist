// Tarife, Rechnungsnummern und eingefrorene Rechnungsdokumente.
import {openValue,sealValue} from './fields.js';

export const rates={
  list:db=>db.prepare('SELECT * FROM billing_rates ORDER BY starts DESC, therapy,duration').all(),
  // Für die Preisberechnung: neueste Tarife zuerst.
  forPricing:db=>db.prepare('SELECT therapy,duration,starts,cents FROM billing_rates ORDER BY starts DESC').all(),
  get:(db,id)=>db.prepare('SELECT * FROM billing_rates WHERE id=?').get(id),
  idFor:(db,therapy,duration,starts)=>db.prepare('SELECT id FROM billing_rates WHERE therapy=? AND duration=? AND starts=?').get(therapy,duration,starts)?.id,
  put:(db,{id,therapy,duration,starts,cents})=>db.prepare(`INSERT INTO billing_rates VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
    therapy=excluded.therapy,duration=excluded.duration,starts=excluded.starts,cents=excluded.cents`).run(id,therapy,duration,starts,cents)
};

// Vergibt die nächste jährlich fortlaufende Rechnungsnummer RE-JJJJ-NNNN.
// Muss innerhalb der Transaktion laufen, die die Rechnung speichert.
export function nextInvoiceNumber(db,date){
  const year=date.slice(0,4);
  const {last}=db.prepare(`INSERT INTO invoice_sequences (year,last)
    SELECT ?,COALESCE(MAX(CAST(substr(number,9) AS INTEGER)),0)+1
    FROM invoices WHERE number GLOB ?
    ON CONFLICT(year) DO UPDATE SET last=invoice_sequences.last+1 RETURNING last`).get(year,'RE-'+year+'-[0-9]*');
  return formatInvoiceNumber(year,last);
}

// Startnummer beim Umstieg auf Praxisraum. Die Folge eines Jahres steht in
// invoice_sequences.last (zuletzt vergebene Nummer); ausgestellte Rechnungen
// tragen ihre Nummer in invoices.number.
const usedInYear=(db,year)=>db.prepare("SELECT COALESCE(MAX(CAST(substr(number,9) AS INTEGER)),0) AS used FROM invoices WHERE number GLOB ?")
  .get('RE-'+year+'-[0-9]*').used;
export const invoiceNumbering={
  // Nächste Nummer des Jahres, ohne sie zu vergeben.
  next(db,year){
    const last=db.prepare('SELECT last FROM invoice_sequences WHERE year=?').get(year)?.last??0;
    return Math.max(last,usedInYear(db,year))+1;
  },
  // Die nächste Rechnung des Jahres bekommt diese Nummer oder, falls sie oder
  // eine höhere schon vergeben ist, die nächste freie. Liefert die nächste Nummer.
  setNext(db,year,next){
    const last=Math.max(next-1,usedInYear(db,year));
    db.prepare('INSERT INTO invoice_sequences (year,last) VALUES (?,?) ON CONFLICT(year) DO UPDATE SET last=excluded.last').run(year,last);
    return last+1;
  },
  // Zuletzt vergebene Nummer des Jahres (für die Anzeige).
  used:usedInYear
};

export const formatInvoiceNumber=(year,number)=>'RE-'+year+'-'+String(number).padStart(4,'0');

// Beim Ausstellen eingefrorene Angaben zu Patient und Praxis.
export const invoiceDocuments={
  get:(db,id)=>{
    const row=db.prepare('SELECT presentation FROM invoice_documents WHERE id=?').get(id);
    return row?JSON.parse(openValue(db,'invoice_documents','presentation',[id],row.presentation)):null;
  },
  // Ein vorhandenes Dokument wird nicht überschrieben.
  add:(db,id,presentation)=>db.prepare('INSERT OR IGNORE INTO invoice_documents VALUES (?,?)').run(id,sealValue(db,'invoice_documents','presentation',[id],JSON.stringify(presentation)))
};
