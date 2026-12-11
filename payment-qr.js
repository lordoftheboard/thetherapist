// Zahlungsreferenz und QR-Code für Überweisungen auf Rechnungen.
//
// Der QR-Code folgt dem EPC-Standard (EPC069-12, in Österreich von Stuzza als
// „Zahlen mit Code“ verbreitet, in Deutschland als GiroCode). Banking-Apps
// übernehmen daraus Empfänger, IBAN, Betrag und Zahlungsreferenz.

// Patientennummer für Anzeige und Referenz, z. B. P0042.
export const patientNumberLabel=number=>Number.isInteger(number)&&number>0?'P'+String(number).padStart(4,'0'):'';

// Zahlungsreferenz: Patientennummer und Rechnungsnummer, z. B. „P0042 RE-2026-0120“.
export function paymentReference(patient,invoice){
  return [patientNumberLabel(patient?.number),invoice?.number].filter(Boolean).join(' ').slice(0,35);
}

// Im EPC-Code erlaubt sind Zeichen aus UTF-8; Zeilenumbrüche trennen die Felder.
const field=(value,max)=>String(value??'').replace(/[\r\n]+/g,' ').trim().slice(0,max);

// Inhalt des QR-Codes (Version 002, ohne BIC). Liefert null, wenn Angaben fehlen.
//   name       Empfänger (Kontoinhaber), höchstens 70 Zeichen
//   iban       IBAN ohne Leerzeichen
//   cents      Betrag in Cent (1 bis 99 999 999 999)
//   reference  Zahlungsreferenz, höchstens 35 Zeichen
export function epcPayload({name,iban,cents,reference}){
  const holder=field(name,70), account=String(iban||'').replace(/\s+/g,'').toUpperCase();
  if(!holder||!/^[A-Z]{2}\d{2}[A-Z0-9]{8,30}$/.test(account))return null;
  if(!Number.isSafeInteger(cents)||cents<1||cents>99999999999)return null;
  const lines=['BCD','002','1','SCT','',holder,account,'EUR'+(cents/100).toFixed(2),'',field(reference,35)];
  // Leere Felder am Ende entfallen.
  while(lines.at(-1)==='')lines.pop();
  return lines.join('\n');
}

// Patientennummern in einem Buchungstext, z. B. aus „P0042 RE-2026-0120“.
export function patientNumbersIn(text){
  return [...String(text||'').matchAll(/(?<![A-Za-z0-9])P(\d{4,6})(?!\d)/g)].map(match=>Number(match[1]));
}
