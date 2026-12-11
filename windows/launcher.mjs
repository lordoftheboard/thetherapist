// Startprogramm für das Windows- und das macOS-Paket. Legt die Ordner im Benutzerprofil
// fest, liest eine optionale Konfigurationsdatei, startet den Server und
// öffnet den Browser. Befehle wie "create" oder "reset-password" werden an
// server.js durchgereicht (Praxisraum.cmd reset-password <benutzer>).
import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {get as httpGet} from 'node:http';
import {get as httpsGet} from 'node:https';

const app = dirname(fileURLToPath(import.meta.url));
const mac = process.platform === 'darwin';
// Windows: %LOCALAPPDATA%\Praxisraum, macOS: ~/Library/Application Support/Praxisraum
const home = mac
  ? join(homedir(), 'Library', 'Application Support', 'Praxisraum')
  : join(process.env.LOCALAPPDATA || join(process.env.USERPROFILE || process.cwd(), 'AppData', 'Local'), 'Praxisraum');
const configFile = join(home, 'praxisraum.env');
mkdirSync(home, {recursive: true});

// Vorlage für Einstellungen, die man selten braucht (z. B. Profil lan).
if (!existsSync(configFile)) {
  writeFileSync(configFile, [
    '# Einstellungen für Praxisraum. Zeilen ohne # gelten.',
    '# Nach Änderungen Praxisraum neu starten.',
    '#',
    '# Betriebsprofil: local (nur dieser Computer) oder lan (Server im Praxisnetz).',
    '# PRAXIS_PROFILE=local',
    '# PORT=3000',
    '#',
    '# Für lan zusätzlich die Adresse und das Zertifikat (siehe ' + (mac ? 'LIESMICH.txt' : 'PRAXISNETZ.txt') + '):',
    '# PUBLIC_URL=https://praxisserver:3000',
    '# TLS_CERT_FILE=' + join(home, 'Zertifikat', 'zertifikat.pem'),
    '# TLS_KEY_FILE=' + join(home, 'Zertifikat', 'schluessel.pem'),
    '#',
    '# Speicherorte (Standard: dieser Ordner):',
    ...(mac ? [
      '# DATA_DIR=/Users/.../Praxisraum-Daten',
      '# SERVER_KEY_FILE=/Users/.../Praxisraum-Schluessel/server.key'
    ] : [
      '# DATA_DIR=D:\\Praxisraum\\Daten',
      '# SERVER_KEY_FILE=C:\\Users\\...\\Praxisraum-Schluessel\\server.key'
    ]),
    ''
  ].join(mac ? '\n' : '\r\n'));
}
// Werte aus der Umgebung haben Vorrang vor der Datei.
process.loadEnvFile(configFile);
process.env.PRAXIS_PROFILE ||= 'local';
process.env.DATA_DIR ||= join(home, 'Daten');
// Der Serverschlüssel liegt neben, nicht in den Daten: eine Sicherung des
// Datenordners enthält ihn so nicht.
process.env.SERVER_KEY_FILE ||= join(home, 'Schluessel', 'server.key');
process.env.PORT ||= '3000';

const command = process.argv[2];
const local = process.env.PRAXIS_PROFILE === 'local';
const address = local ? 'http://localhost:' + process.env.PORT : process.env.PUBLIC_URL;
const openBrowser = () => {
  if (!address || process.argv.includes('--kein-browser')) return;
  if (process.platform === 'win32') execFile('cmd.exe', ['/c', 'start', '', address], {windowsHide: true});
  if (mac) execFile('open', [address]);
};
// Läuft Praxisraum schon? Mit eigenem Zertifikat spricht der Server HTTPS.
// Die Abfrage geht nur an diesen Computer und sendet nichts; das Zertifikat
// muss dafür nicht auf 127.0.0.1 ausgestellt sein.
const running = () => new Promise(done => {
  const get = process.env.TLS_CERT_FILE ? httpsGet : httpGet;
  const request = get({host: '127.0.0.1', port: process.env.PORT, path: '/api/session', timeout: 1500, rejectUnauthorized: false},
    response => { response.resume(); done(response.statusCode === 200); });
  request.on('timeout', () => request.destroy());
  request.on('error', () => done(false));
});

process.chdir(app);
if (!command && await running()) {
  // Zweiter Start: Praxisraum läuft schon, nur den Browser öffnen.
  console.log('Praxisraum läuft bereits. Der Browser wird geöffnet.');
  openBrowser();
} else {
  if (!command) {
    process.title = 'Praxisraum';
    console.log('Praxisraum wird gestartet …');
    console.log('Daten: ' + process.env.DATA_DIR);
    console.log('Einstellungen: ' + configFile);
    console.log('Solange dieses Fenster offen ist, läuft Praxisraum. Zum Beenden das Fenster schließen.\n');
    const waitForServer = async () => {
      for (let i = 0; i < 60; i++) {
        if (await running()) return openBrowser();
        await new Promise(done => setTimeout(done, 500));
      }
    };
    waitForServer();
  }
  await import('./server.js');
}
