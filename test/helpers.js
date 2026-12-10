import {spawn, execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, existsSync, writeFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {createServer} from 'node:net';

const root = resolve(import.meta.dirname, '..');

export function tempDir(){
  return mkdtempSync(join(tmpdir(), 'praxisraum-test-'));
}

function freePort(){
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const {port} = server.address();
      server.close(() => resolvePort(port));
    });
  });
}

// Der Serverschlüssel liegt neben, nicht in DATA_DIR (wie im Betrieb verlangt).
export const serverKeyFile = dataDir => dataDir + '.server.key';

export function createPractice(dataDir, slug, name, user, password, env = {}){
  execFileSync(process.execPath, ['server.js', 'create', slug, name, user], {
    cwd: root,
    env: {...process.env, DATA_DIR: dataDir, SERVER_KEY_FILE: serverKeyFile(dataDir), PRACTICE_PASSWORD: password, ...env},
    stdio: 'pipe'
  });
}

export async function startServer({dataDir = tempDir(), env = {}} = {}){
  const port = await freePort();
  // Im Profil saas stellt der Betreiber den Serverschlüssel bereit.
  if (env.PRAXIS_PROFILE === 'saas' && !existsSync(serverKeyFile(dataDir))) writeFileSync(serverKeyFile(dataDir), randomBytes(32).toString('base64'), {mode: 0o600});
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {...process.env, DATA_DIR: dataDir, SERVER_KEY_FILE: serverKeyFile(dataDir), PORT: String(port), PRACTICE_BIND_ADDRESS: '127.0.0.1', DEMO: '1', ...env},
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  await new Promise((resolveStart, reject) => {
    const timer = setTimeout(() => reject(Error('Server startet nicht:\n' + output)), 10000);
    child.stdout.on('data', () => {
      if (output.includes('Praxisraum bereit')) { clearTimeout(timer); resolveStart(); }
    });
    child.on('exit', code => { clearTimeout(timer); reject(Error('Server beendet (' + code + '):\n' + output)); });
  });
  const base = 'http://127.0.0.1:' + port;
  const stop = () => new Promise(resolveStop => {
    if (child.exitCode !== null) return resolveStop();
    child.once('exit', resolveStop);
    child.kill();
  });
  return {base, dataDir, stop, output: () => output};
}

export function client(base, initialCookie = ''){
  let cookie = initialCookie;
  async function request(method, path, body, headers = {}){
    const response = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: {
        ...(cookie ? {Cookie: cookie} : {}),
        ...(body !== undefined ? {'Content-Type': 'application/json'} : {}),
        ...headers
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const setCookie = response.headers.getSetCookie();
    for (const entry of setCookie) {
      const [pair] = entry.split(';');
      const [name, value] = pair.split('=');
      if (value) cookie = [...cookie.split('; ').filter(part => part && !part.startsWith(name + '=')), name + '=' + value].join('; ');
    }
    const type = response.headers.get('content-type') || '';
    const data = type.includes('application/json') ? await response.json() : await response.arrayBuffer();
    return {status: response.status, data, headers: response.headers};
  }
  return {
    get: (path, headers) => request('GET', path, undefined, headers),
    post: (path, body, headers) => request('POST', path, body ?? {}, headers),
    put: (path, body) => request('PUT', path, body ?? {}),
    delete: path => request('DELETE', path),
    cookie: () => cookie
  };
}

export function cleanup(dir){
  rmSync(dir, {recursive: true, force: true});
  rmSync(serverKeyFile(dir), {force: true});
}
