import express from 'express';
import cors from 'cors';
import fs from 'fs';
import os from 'os';
import path from 'path';
import https from 'https';
import dgram from 'dgram';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { getHttpsCredentials, CERT_PATH } from './ssl.js';
import devicesRouter from './routes/devices.js';
import groupsRouter from './routes/groups.js';
import presetsRouter from './routes/presets.js';
import effectsRouter from './routes/effects.js';
import settingsRouter from './routes/settings.js';
import twitchRouter from './routes/twitch.js';
import backupRouter from './routes/backup.js';
import { errorMiddleware } from './errors.js';
import { startTwitchListener } from './services/twitchListener.js';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const pkg = require('../package.json');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_DIST = path.join(__dirname, '../../client/dist');

const app = express();
const PORT = process.env.PORT || 3001;

app.use(cors());
app.use(express.json());

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', version: pkg.version });
});

app.use('/api/devices', devicesRouter);
app.use('/api/groups', groupsRouter);
app.use('/api/presets', presetsRouter);
app.use('/api/effects', effectsRouter);
app.use('/api/settings', settingsRouter);
app.use('/api/twitch', twitchRouter);
app.use('/api/backup', backupRouter);

app.use(express.static(CLIENT_DIST));
app.get('*', (_req, res) => {
  res.sendFile(path.join(CLIENT_DIST, 'index.html'));
});

app.use(errorMiddleware);

const credentials = getHttpsCredentials();
console.log(`Certificat SSL: ${CERT_PATH}`);

checkGoveeListenPort();

https.createServer(credentials, app).listen(PORT, () => {
  console.log(`Govee Lighting Interaction for Twitch → https://localhost:${PORT}`);
  console.log(`Certificat auto-signé non reconnu par le navigateur ? Exécute une fois en admin : certutil -addstore Root "${CERT_PATH}"`);
  startTwitchListener();
  openBrowser(`https://localhost:${PORT}`);
});

// Le protocole LAN Govee répond toujours au port UDP 4002 : si un autre
// programme (ex. plugin Stream Deck « Govee Light Management ») occupe ce
// port, le dashboard ne peut jamais recevoir les réponses des lumières.
function checkGoveeListenPort() {
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  socket.once('error', () => {
    console.warn('⚠  Port UDP 4002 déjà occupé : le dashboard affichera les lumières « Hors ligne ». Ferme l\'autre application Govee (ex. plugin Stream Deck « Govee Light Management ») puis relance le serveur.');
    try {
      socket.close();
    } catch {
      /* ignore */
    }
  });
  socket.bind(4002, () => {
    socket.close();
  });
}

function findChrome() {
  if (process.platform !== 'win32') return null;
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    process.env.LOCALAPPDATA ? `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe` : null,
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

let browserOpened = false;

function openBrowser(url) {
  if (browserOpened || process.env.NO_BROWSER === '1') return;

  // En mode `node --watch` (npm run dev), le process redémarre à chaque
  // changement de fichier : on limite à une ouverture par 60 s. En usage
  // normal (start.bat / npm start), le navigateur s'ouvre à CHAQUE démarrage.
  const isWatch = process.execArgv.includes('--watch');
  const marker = path.join(os.tmpdir(), 'govee-twitch-browser-open');
  try {
    if (isWatch) {
      const last = fs.existsSync(marker) ? Number(fs.readFileSync(marker, 'utf8')) || 0 : 0;
      if (Date.now() - last < 60000) {
        console.log('Navigateur non rouvert (relance < 60 s en mode watch).');
        return;
      }
    }
    fs.writeFileSync(marker, String(Date.now()));
  } catch {
    /* ignore */
  }
  browserOpened = true;

  const chrome = findChrome();
  try {
    if (chrome) {
      // Process détaché : Chrome vit indépendamment du serveur et aucun
      // callback d'erreur ne peut déclencher une 2e ouverture par fallback.
      spawn(chrome, [url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      console.log(`Navigateur ouvert → ${url}`);
    } else if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      console.log(`Navigateur ouvert → ${url}`);
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
      console.log(`Navigateur ouvert → ${url}`);
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
      console.log(`Navigateur ouvert → ${url}`);
    }
  } catch (err) {
    console.error(`Impossible d'ouvrir le navigateur automatiquement (${err.message}).`);
  }
}
