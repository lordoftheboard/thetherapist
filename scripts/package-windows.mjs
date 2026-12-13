// Baut das Windows-Paket (x64) auf Linux, macOS oder Windows:
//   npm run package:windows
// Ergebnis in build/:
//   Praxisraum-<version>-win-x64.zip       zum Entpacken, ohne Installation
//   Praxisraum-<version>-Setup.exe         Installer (nur wenn makensis vorhanden)
// Das Paket enthält Node.js für Windows, die Anwendung, die gebaute
// Oberfläche und die Laufzeitabhängigkeiten mit Windows-Binärdateien (sharp).
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, statSync} from 'node:fs';
import {join, resolve} from 'node:path';

const root = resolve(import.meta.dirname, '..');
const build = join(root, 'build');
const cache = join(build, 'cache');
const stage = join(build, 'windows', 'Praxisraum');
const app = join(stage, 'app');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
const run = (command, args, options = {}) => execFileSync(command, args, {stdio: 'inherit', ...options});
const has = command => { try { execFileSync(command, ['-VERSION'], {stdio: 'ignore'}); return true; } catch { return false; } };
const step = text => console.log('\n» ' + text);

// Node-Version: dieselbe Hauptversion wie die, mit der gebaut wird (node:sqlite).
const nodeMajor = process.versions.node.split('.')[0];
// Laufzeitabhängigkeiten des Servers; Oberfläche und Build-Werkzeuge stecken in dist/.
const runtime = ['csv-parse', 'express', 'fflate', 'heic-convert', 'mammoth', 'nodemailer', 'pdfkit', 'qrcode', 'sharp', 'word-extractor'];
// Dateien und Ordner der Anwendung, die der Server zur Laufzeit braucht.
const appEntries = [
  ...readdirSync(root).filter(name => name.endsWith('.js') && name !== 'vite.config.js'),
  'auth', 'config', 'crypto', 'db', 'dist', 'payments', 'public/questionnaire'
];

async function download(url, file){
  if (existsSync(file)) return;
  const response = await fetch(url);
  if (!response.ok) throw Error('Download fehlgeschlagen: ' + url + ' (' + response.status + ')');
  writeFileSync(file, Buffer.from(await response.arrayBuffer()));
}

step('Oberfläche bauen');
run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], {cwd: root, shell: process.platform === 'win32'});

step('Node.js ' + nodeMajor + ' für Windows holen');
mkdirSync(cache, {recursive: true});
const releases = await (await fetch('https://nodejs.org/dist/index.json')).json();
const release = releases.find(entry => entry.version.startsWith('v' + nodeMajor + '.') && entry.files.includes('win-x64-zip'));
if (!release) throw Error('Keine Windows-Version von Node.js ' + nodeMajor + ' gefunden.');
const nodeName = 'node-' + release.version + '-win-x64';
const nodeZip = join(cache, nodeName + '.zip');
await download('https://nodejs.org/dist/' + release.version + '/' + nodeName + '.zip', nodeZip);
const sums = await (await fetch('https://nodejs.org/dist/' + release.version + '/SHASUMS256.txt')).text();
const expected = sums.split('\n').find(line => line.endsWith('  ' + nodeName + '.zip'))?.split(' ')[0];
const actual = createHash('sha256').update(readFileSync(nodeZip)).digest('hex');
if (!expected || expected !== actual) { rmSync(nodeZip); throw Error('Prüfsumme von ' + nodeName + '.zip stimmt nicht.'); }
console.log(release.version + ', SHA-256 geprüft');

step('Paketordner zusammenstellen');
rmSync(join(build, 'windows'), {recursive: true, force: true});
mkdirSync(app, {recursive: true});
for (const entry of appEntries) cpSync(join(root, entry), join(app, entry), {recursive: true});
cpSync(join(root, 'windows', 'launcher.mjs'), join(app, 'launcher.mjs'));
cpSync(join(root, 'windows', 'praxisraum.ico'), join(stage, 'praxisraum.ico'));
const version = name => lock.packages['node_modules/' + name]?.version ?? (() => { throw Error(name + ' fehlt in package-lock.json'); })();
writeFileSync(join(app, 'package.json'), JSON.stringify({
  name: 'praxisraum', version: pkg.version, private: true, type: 'module',
  dependencies: Object.fromEntries(runtime.map(name => [name, version(name)]))
}, null, 2));

step('Laufzeitabhängigkeiten für win32-x64 installieren');
run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--omit=dev', '--os=win32', '--cpu=x64', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'],
  {cwd: app, shell: process.platform === 'win32'});
if (!existsSync(join(app, 'node_modules', '@img', 'sharp-win32-x64'))) throw Error('Die Windows-Binärdateien von sharp fehlen.');
// Nicht benötigte Binärdateien anderer Plattformen entfernen, falls npm sie mitbringt.
for (const scope of ['@img']) {
  const dir = join(app, 'node_modules', scope);
  for (const name of readdirSync(dir)) if (!name.includes('win32-x64') && name !== 'colour') rmSync(join(dir, name), {recursive: true, force: true});
}

step('Node.js entpacken');
const unpack = join(build, 'windows', 'node');
run('unzip', ['-q', '-o', nodeZip, nodeName + '/node.exe', nodeName + '/LICENSE', '-d', unpack]);
mkdirSync(join(stage, 'node'), {recursive: true});
cpSync(join(unpack, nodeName, 'node.exe'), join(stage, 'node', 'node.exe'));
cpSync(join(unpack, nodeName, 'LICENSE'), join(stage, 'node', 'LICENSE'));
rmSync(unpack, {recursive: true, force: true});

step('Startdateien schreiben');
const crlf = lines => lines.join('\r\n') + '\r\n';
writeFileSync(join(stage, 'Praxisraum.cmd'), crlf([
  '@echo off',
  'title Praxisraum',
  'rem Startet Praxisraum. Notfallbefehle, z. B.:',
  'rem   Praxisraum.cmd reset-password <benutzer>',
  '"%~dp0node\\node.exe" "%~dp0app\\launcher.mjs" %*',
  'if errorlevel 1 pause'
]));
for (const name of ['LIESMICH.txt', 'PRAXISNETZ.txt'])
  writeFileSync(join(stage, name), crlf(readFileSync(join(root, 'windows', name), 'utf8').replaceAll('{version}', pkg.version).split(/\r?\n/)));

const size = dir => readdirSync(dir, {recursive: true}).reduce((sum, name) => { const stat = statSync(join(dir, name)); return sum + (stat.isFile() ? stat.size : 0); }, 0);
console.log('Paketordner: ' + (size(stage) / 1048576).toFixed(0) + ' MB');

step('ZIP erstellen');
const zip = join(build, 'Praxisraum-' + pkg.version + '-win-x64.zip');
rmSync(zip, {force: true});
run('zip', ['-q', '-r', '-9', zip, 'Praxisraum'], {cwd: join(build, 'windows')});
console.log(zip);

if (has('makensis')) {
  step('Installer erstellen');
  const setup = join(build, 'Praxisraum-' + pkg.version + '-Setup.exe');
  const sign = process.env.PRAXISRAUM_SIGN
    ? ['-DSIGNER="' + process.execPath + '" "' + join(root, 'scripts', 'sign-windows.mjs') + '"']
    : [];
  console.log(sign.length ? 'Installer und Deinstallationsprogramm werden signiert (PRAXISRAUM_SIGN).' : 'Ohne Signatur (PRAXISRAUM_SIGN nicht gesetzt).');
  run('makensis', ['-V2', '-DVERSION=' + pkg.version, '-DSOURCE=' + stage, '-DOUTFILE=' + setup, ...sign, join(root, 'windows', 'installer.nsi')]);
  console.log(setup);
} else {
  console.log('\nmakensis nicht gefunden: kein Installer, nur das ZIP. (Linux: apt install nsis, Windows: NSIS installieren)');
}
