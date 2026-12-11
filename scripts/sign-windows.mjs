// Signiert eine Windows-Datei (Authenticode) mit dem Befehl aus der
// Umgebungsvariable PRAXISRAUM_SIGN. Aufgerufen von makensis für den
// Installer und das Deinstallationsprogramm (installer.nsi), lässt sich aber
// auch von Hand verwenden:  node scripts/sign-windows.mjs <datei>
//
// Platzhalter im Befehl:
//   {datei}    die zu signierende Datei
//   {ausgabe}  optional: eine Zieldatei, falls das Werkzeug nicht direkt in
//              die Datei schreibt (z. B. osslsigncode -in {datei} -out {ausgabe})
// Beispiele stehen in README.md, Abschnitt „Installer signieren“.
import {execSync} from 'node:child_process';
import {renameSync, rmSync, existsSync} from 'node:fs';

const file = process.argv[2];
const template = process.env.PRAXISRAUM_SIGN;
if (!file || !existsSync(file)) {
  console.error('Aufruf: node scripts/sign-windows.mjs <datei>');
  process.exit(2);
}
if (!template) {
  console.error('PRAXISRAUM_SIGN ist nicht gesetzt.');
  process.exit(2);
}
if (!template.includes('{datei}')) {
  console.error('PRAXISRAUM_SIGN muss den Platzhalter {datei} enthalten.');
  process.exit(2);
}

// Pfade in doppelten Anführungszeichen; makensis liefert absolute Pfade ohne ".
const quote = path => '"' + path + '"';
const output = file + '.signiert';
const command = template.replaceAll('{datei}', quote(file)).replaceAll('{ausgabe}', quote(output));
rmSync(output, {force: true});
try {
  execSync(command, {stdio: 'inherit'});
} catch {
  rmSync(output, {force: true});
  console.error('Signieren fehlgeschlagen: ' + file);
  process.exit(1);
}
if (template.includes('{ausgabe}')) renameSync(output, file);
console.log('Signiert: ' + file);
