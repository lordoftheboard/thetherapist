// Die Paket-Skripte für Windows und macOS installieren nur die Abhängigkeiten
// aus ihrer Liste `runtime`. Fehlt dort ein Paket, das der Server importiert,
// startet das Paket nicht oder eine Funktion fällt still aus.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync, statSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const serverDirs = ['auth', 'config', 'crypto', 'db', 'payments'];

function serverFiles(){
  const files = readdirSync(root).filter(name => name.endsWith('.js') && name !== 'vite.config.js').map(name => join(root, name));
  const walk = dir => readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : name.endsWith('.js') ? [path] : [];
  });
  return [...files, ...serverDirs.flatMap(dir => walk(join(root, dir)))];
}

function importedPackages(){
  const packages = new Set();
  for (const file of serverFiles()) {
    const source = readFileSync(file, 'utf8');
    for (const [, specifier] of source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/g)) {
      if (specifier.startsWith('.') || specifier.startsWith('node:')) continue;
      packages.add(specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]);
    }
  }
  return packages;
}

for (const script of ['package-windows.mjs', 'package-macos.mjs']) {
  test('Paket-Skript ' + script + ' enthält alle Laufzeitabhängigkeiten des Servers', () => {
    const list = readFileSync(join(root, 'scripts', script), 'utf8').match(/const runtime = \[([^\]]*)\]/)[1];
    const runtime = new Set([...list.matchAll(/'([^']+)'/g)].map(match => match[1]));
    const missing = [...importedPackages()].filter(name => !runtime.has(name));
    assert.deepEqual(missing, []);
  });
}
