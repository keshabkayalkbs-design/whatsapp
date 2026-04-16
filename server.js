const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { Client, LocalAuth } = require('whatsapp-web.js');
const QRCode = require('qrcode');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
const PORT = process.env.PORT || 3000;

// Serve frontend
app.use(express.static(__dirname));

// ─── Active WhatsApp clients ───
const waClients = {}; // { phoneId: { client, status, phoneNumber } }

function getAllStatus() {
  const out = {};
  for (const [id, d] of Object.entries(waClients)) {
    out[id] = { status: d.status, phoneNumber: d.phoneNumber || null };
  }
  return out;
}

// ─── Create / restore a WhatsApp session ───
function initSession(phoneId) {
  const existing = waClients[phoneId];
  if (existing && existing.status === 'ready') {
    io.emit('session-ready', { phoneId, phoneNumber: existing.phoneNumber });
    return;
  }
  if (existing) {
    try { existing.client.destroy(); } catch (_) {}
  }

  const client = new Client({
    authStrategy: new LocalAuth({ clientId: `phone-${phoneId}` }),
    puppeteer: { executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--no-first-run',
        '--no-zygote'
      ]
    }
  });

  waClients[phoneId] = { client, status: 'initializing', phoneNumber: null };
  io.emit('session-status', { phoneId, status: 'initializing' });

  client.on('qr', async (qr) => {
    try {
      const url = await QRCode.toDataURL(qr, {
        width: 256, margin: 2,
        color: { dark: '#134e4a', light: '#ffffff' }
      });
      waClients[phoneId].status = 'qr';
      io.emit('session-qr', { phoneId, qr: url });
    } catch (e) {
      console.error(`QR error phone ${phoneId}:`, e);
    }
  });

  client.on('authenticated', () => {
    console.log(`Phone ${phoneId}: authenticated`);
    waClients[phoneId].status = 'authenticated';
    io.emit('session-authenticated', { phoneId });
  });

  client.on('ready', () => {
    console.log(`Phone ${phoneId}: ready`);
    waClients[phoneId].status = 'ready';
    try {
      waClients[phoneId].phoneNumber = client.info.wid.user;
    } catch (_) {}
    io.emit('session-ready', { phoneId, phoneNumber: waClients[phoneId].phoneNumber });
  });

  client.on('auth_failure', (msg) => {
    console.error(`Phone ${phoneId}: auth failure`, msg);
    waClients[phoneId].status = 'auth_failure';
    io.emit('session-auth-failure', { phoneId, message: String(msg) });
  });

  client.on('disconnected', (reason) => {
    console.log(`Phone ${phoneId}: disconnected`, reason);
    waClients[phoneId].status = 'disconnected';
    io.emit('session-disconnected', { phoneId, reason });
  });

  client.initialize().catch((err) => {
    console.error(`Phone ${phoneId}: init error`, err.message);
    waClients[phoneId].status = 'error';
    io.emit('session-error', { phoneId, error: err.message });
  });
}

// ─── Socket.IO ───
io.on('connection', (socket) => {
  console.log('Dashboard connected:', socket.id);
  socket.emit('all-sessions-status', getAllStatus());

  socket.on('start-session', (phoneId) => {
    console.log(`Request: start session phone ${phoneId}`);
    initSession(phoneId);
  });

  socket.on('disconnect-session', async (phoneId) => {
    const d = waClients[phoneId];
    if (!d) return;
    try { await d.client.logout(); } catch (_) {}
    try { await d.client.destroy(); } catch (_) {}
    d.status = 'disconnected';
    io.emit('session-disconnected', { phoneId, reason: 'user' });
  });

  socket.on('destroy-session', async (phoneId) => {
    const d = waClients[phoneId];
    if (d) {
      try { await d.client.destroy(); } catch (_) {}
      delete waClients[phoneId];
    }
    const authDir = path.join(__dirname, '.wwebjs_auth', `session-phone-${phoneId}`);
    if (fs.existsSync(authDir)) fs.rmSync(authDir, { recursive: true, force: true });
    io.emit('session-destroyed', { phoneId });
  });

  socket.on('send-message', async ({ phoneId, number, message }, cb) => {
    const d = waClients[phoneId];
    if (!d || d.status !== 'ready') {
      if (cb) cb({ success: false, error: 'Session not ready' });
      return;
    }
    try {
      const chatId = number.includes('@c.us') ? number : `${number}@c.us`;
      await d.client.sendMessage(chatId, message);
      if (cb) cb({ success: true });
    } catch (err) {
      console.error(`Send fail phone ${phoneId}:`, err.message);
      if (cb) cb({ success: false, error: err.message });
    }
  });

  socket.on('get-all-status', () => socket.emit('all-sessions-status', getAllStatus()));
});

server.listen(PORT, () => {
  console.log(`\n  ╔══════════════════════════════════════════════╗`);
  console.log(`  ║  WhatsApp Bulk Sender — http://localhost:${PORT}  ║`);
  console.log(`  ╚══════════════════════════════════════════════╝\n`);
});
