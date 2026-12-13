// Baut das macOS-Paket auf Linux, macOS oder Windows:
//   npm run package:macos              Apple Silicon und Intel
//   npm run package:macos -- arm64     nur Apple Silicon
// Ergebnis in build/:
//   Praxisraum-<version>-macos-arm64.zip   für Macs mit Apple-Chip (M1 und neuer)
//   Praxisraum-<version>-macos-x64.zip     für Macs mit Intel-Prozessor
// Jedes ZIP enthält Praxisraum.app mit Node.js für macOS, der Anwendung, der
// gebauten Oberfläche und den Laufzeitabhängigkeiten mit macOS-Binärdateien
// (sharp). Die App ist nicht signiert und nicht von Apple beglaubigt; siehe
// macos/LIESMICH.txt und README.md.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, statSync} from 'node:fs';
import {join, resolve} from 'node:path';
import sharp from 'sharp';

const root = resolve(import.meta.dirname, '..');
const build = join(root, 'build');
const cache = join(build, 'cache');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
const run = (command, args, options = {}) => execFileSync(command, args, {stdio: 'inherit', ...options});
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const step = text => console.log('\n» ' + text);

const nodeMajor = process.versions.node.split('.')[0];
// Node.js 24 läuft ab macOS 13.5.
const minimumSystem = '13.5';
const runtime = ['csv-parse', 'express', 'fflate', 'heic-convert', 'mammoth', 'nodemailer', 'pdfkit', 'qrcode', 'sharp', 'word-extractor'];
const appEntries = [
  ...readdirSync(root).filter(name => name.endsWith('.js') && name !== 'vite.config.js'),
  'auth', 'config', 'crypto', 'db', 'dist', 'payments', 'public/questionnaire'
];
const architectures = {arm64: 'Macs mit Apple-Chip (M1 und neuer)', x64: 'Macs mit Intel-Prozessor'};
const wanted = process.argv.slice(2).filter(arch => architectures[arch]);
const targets = wanted.length ? wanted : Object.keys(architectures);

async function download(url, file){
  if (existsSync(file)) return;
  const response = await fetch(url);
  if (!response.ok) throw Error('Download fehlgeschlagen: ' + url + ' (' + response.status + ')');
  writeFileSync(file, Buffer.from(await response.arrayBuffer()));
}

// macOS-Symbol (.icns) aus den PNG-Bildern des Windows-Symbols.
async function icns(){
  const ico = readFileSync(join(root, 'windows', 'praxisraum.ico'));
  const images = [];
  for (let index = 0; index < ico.readUInt16LE(4); index++) {
    const entry = 6 + index * 16;
    images.push({size: ico[entry] || 256, bytes: ico.subarray(ico.readUInt32LE(entry + 12), ico.readUInt32LE(entry + 12) + ico.readUInt32LE(entry + 8))});
  }
  const source = images.sort((a, b) => b.size - a.size)[0].bytes;
  const chunks = [];
  for (const [type, size] of [['ic07', 128], ['ic08', 256], ['ic09', 512]]) {
    const png = await sharp(source).resize(size, size, {kernel: 'lanczos3'}).png().toBuffer();
    const header = Buffer.alloc(8);
    header.write(type, 0, 'ascii');
    header.writeUInt32BE(png.length + 8, 4);
    chunks.push(header, png);
  }
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(8);
  header.write('icns', 0, 'ascii');
  header.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([header, body]);
}

step('Oberfläche bauen');
run(npm, ['run', 'build'], {cwd: root, shell: process.platform === 'win32'});

const releases = await (await fetch('https://nodejs.org/dist/index.json')).json();
const release = releases.find(entry => entry.version.startsWith('v' + nodeMajor + '.') && entry.files.includes('osx-arm64-tar') && entry.files.includes('osx-x64-tar'));
if (!release) throw Error('Keine macOS-Version von Node.js ' + nodeMajor + ' gefunden.');
const sums = await (await fetch('https://nodejs.org/dist/' + release.version + '/SHASUMS256.txt')).text();
const icon = await icns();
mkdirSync(cache, {recursive: true});

for (const arch of targets) {
  step('Node.js ' + release.version + ' für macOS ' + arch + ' holen');
  const nodeName = 'node-' + release.version + '-darwin-' + arch;
  const tarball = join(cache, nodeName + '.tar.gz');
  await download('https://nodejs.org/dist/' + release.version + '/' + nodeName + '.tar.gz', tarball);
  const expected = sums.split('\n').find(line => line.endsWith('  ' + nodeName + '.tar.gz'))?.split(' ')[0];
  const actual = createHash('sha256').update(readFileSync(tarball)).digest('hex');
  if (!expected || expected !== actual) { rmSync(tarball); throw Error('Prüfsumme von ' + nodeName + '.tar.gz stimmt nicht.'); }
  console.log('SHA-256 geprüft');

  step('Praxisraum.app für ' + arch + ' zusammenstellen');
  const base = join(build, 'macos-' + arch);
  rmSync(base, {recursive: true, force: true});
  const bundle = join(base, 'Praxisraum.app');
  const contents = join(bundle, 'Contents');
  const resources = join(contents, 'Resources');
  const app = join(resources, 'app');
  mkdirSync(app, {recursive: true});
  mkdirSync(join(contents, 'MacOS'), {recursive: true});
  for (const entry of appEntries) cpSync(join(root, entry), join(app, entry), {recursive: true});
  cpSync(join(root, 'windows', 'launcher.mjs'), join(app, 'launcher.mjs'));
  const version = name => lock.packages['node_modules/' + name]?.version ?? (() => { throw Error(name + ' fehlt in package-lock.json'); })();
  writeFileSync(join(app, 'package.json'), JSON.stringify({
    name: 'praxisraum', version: pkg.version, private: true, type: 'module',
    dependencies: Object.fromEntries(runtime.map(name => [name, version(name)]))
  }, null, 2));

  step('Laufzeitabhängigkeiten für darwin-' + arch + ' installieren');
  run(npm, ['install', '--omit=dev', '--os=darwin', '--cpu=' + arch, '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'],
    {cwd: app, shell: process.platform === 'win32'});
  for (const name of ['sharp-darwin-' + arch, 'sharp-libvips-darwin-' + arch]) {
    if (!existsSync(join(app, 'node_modules', '@img', name))) throw Error('Die macOS-Binärdateien von sharp fehlen (' + name + ').');
  }
  const scope = join(app, 'node_modules', '@img');
  for (const name of readdirSync(scope)) if (!name.includes('darwin-' + arch) && name !== 'colour') rmSync(join(scope, name), {recursive: true, force: true});

  step('Node.js entpacken');
  const unpack = join(base, 'node');
  mkdirSync(unpack, {recursive: true});
  run('tar', ['-xzf', tarball, '-C', unpack, nodeName + '/bin/node', nodeName + '/LICENSE']);
  mkdirSync(join(resources, 'node', 'bin'), {recursive: true});
  cpSync(join(unpack, nodeName, 'bin', 'node'), join(resources, 'node', 'bin', 'node'));
  cpSync(join(unpack, nodeName, 'LICENSE'), join(resources, 'node', 'LICENSE'));
  rmSync(unpack, {recursive: true, force: true});

  step('Startdateien schreiben');
  const fill = text => text.replaceAll('{version}', pkg.version).replaceAll('{minimumSystem}', minimumSystem)
    .replaceAll('{arch}', arch === 'arm64' ? 'Apple-Chip' : 'Intel').replaceAll('{archText}', architectures[arch]);
  writeFileSync(join(contents, 'Info.plist'), fill(readFileSync(join(root, 'macos', 'Info.plist'), 'utf8')));
  writeFileSync(join(contents, 'PkgInfo'), 'APPL????');
  cpSync(join(root, 'macos', 'Praxisraum.sh'), join(contents, 'MacOS', 'Praxisraum'));
  cpSync(join(root, 'macos', 'Praxisraum.command'), join(resources, 'Praxisraum.command'));
  writeFileSync(join(resources, 'praxisraum.icns'), icon);
  for (const file of [join(contents, 'MacOS', 'Praxisraum'), join(resources, 'Praxisraum.command'), join(resources, 'node', 'bin', 'node')]) chmodSync(file, 0o755);
  writeFileSync(join(base, 'LIESMICH.txt'), fill(readFileSync(join(root, 'macos', 'LIESMICH.txt'), 'utf8')));

  const size = dir => readdirSync(dir, {recursive: true}).reduce((sum, name) => { const stat = statSync(join(dir, name)); return sum + (stat.isFile() ? stat.size : 0); }, 0);
  console.log('Praxisraum.app: ' + (size(bundle) / 1048576).toFixed(0) + ' MB');

  step('ZIP erstellen');
  const zip = join(build, 'Praxisraum-' + pkg.version + '-macos-' + arch + '.zip');
  rmSync(zip, {force: true});
  // -y behält symbolische Links, die Rechte (ausführbar) bleiben erhalten.
  run('zip', ['-q', '-r', '-y', '-9', zip, 'Praxisraum.app', 'LIESMICH.txt'], {cwd: base});
  console.log(zip);
}
