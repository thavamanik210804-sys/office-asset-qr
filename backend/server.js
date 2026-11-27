require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const os = require('os');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { initDB, readDB, writeDB } = require('./db');
const {
  parseSpreadsheetBuffer,
  mapRowsToWorkstations,
  buildSampleTemplateXlsx
} = require('./excelParser');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'office-asset-qr-local-secret-2026';

initDB();

app.use(cors());
app.use(express.json({ limit: '15mb' }));

// Serve Frontend PWA static files directly from ../frontend
const FRONTEND_DIR = path.join(__dirname, '..', 'frontend');
app.use(express.static(FRONTEND_DIR));

// Auth Middleware (Admin Only)
function requireAdmin(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) {
    return res.status(401).json({ error: 'Admin authentication required' });
  }
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.admin = decoded;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired admin session' });
  }
}

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

function formatAdmin(admin) {
  return { id: admin.id, username: admin.username, role: admin.role };
}

function signAdminToken(admin) {
  return jwt.sign(formatAdmin(admin), JWT_SECRET, { expiresIn: '12h' });
}

function findAndVerifyAdmin(adminId, currentPassword) {
  const db = readDB();
  const admin = db.admins.find((a) => a.id === adminId);
  if (!admin || !bcrypt.compareSync(String(currentPassword), admin.passwordHash)) {
    return null;
  }
  return { db, admin };
}

// Admin Login
app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password are required' });
  }

  const db = readDB();
  const admin = db.admins.find(
    (a) => a.username.toLowerCase() === String(username).trim().toLowerCase()
  );

  if (!admin || !bcrypt.compareSync(String(password), admin.passwordHash)) {
    return res.status(401).json({ error: 'Invalid username or password' });
  }

  const token = signAdminToken(admin);

  res.json({
    token,
    admin: formatAdmin(admin)
  });
});

// Verify token
app.get('/api/auth/me', requireAdmin, (req, res) => {
  const db = readDB();
  const admin = db.admins.find((a) => a.id === req.admin.id);
  if (!admin) {
    return res.status(401).json({ error: 'Admin account not found' });
  }
  res.json({ admin: formatAdmin(admin) });
});

// Update Admin Profile (Own Username & Password)
app.put('/api/auth/profile', requireAdmin, (req, res) => {
  const { currentPassword, newUsername, newPassword } = req.body || {};
  if (!currentPassword) {
    return res.status(400).json({ error: 'Current password is required' });
  }

  const trimmedUsername = newUsername !== undefined ? String(newUsername).trim() : '';
  const hasNewUsername = newUsername !== undefined && trimmedUsername.length > 0;
  const hasNewPassword = newPassword !== undefined && String(newPassword).length > 0;

  if (newUsername !== undefined && trimmedUsername.length < 2) {
    return res.status(400).json({ error: 'Admin name must be at least 2 characters' });
  }
  if (hasNewPassword && String(newPassword).length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters' });
  }
  if (!hasNewUsername && !hasNewPassword) {
    return res.status(400).json({ error: 'Provide a new admin name or new password' });
  }

  const match = findAndVerifyAdmin(req.admin.id, currentPassword);
  if (!match) {
    return res.status(401).json({ error: 'Current password is incorrect' });
  }
  const { db, admin } = match;

  if (hasNewUsername) {
    const duplicate = db.admins.some(
      (a) => a.id !== admin.id && a.username.toLowerCase() === trimmedUsername.toLowerCase()
    );
    if (duplicate) {
      return res.status(409).json({ error: 'That admin username is already taken' });
    }
    admin.username = trimmedUsername;
  }

  if (hasNewPassword) {
    admin.passwordHash = bcrypt.hashSync(String(newPassword), 10);
  }

  writeDB(db);
  const token = signAdminToken(admin);
  res.json({
    message: 'Admin account updated successfully',
    token,
    admin: formatAdmin(admin)
  });
});

// Change Admin Password (kept for backwards compatibility)
app.post('/api/auth/change-password', requireAdmin, (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!currentPassword || !newPassword || String(newPassword).length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters' });
  }

  const match = findAndVerifyAdmin(req.admin.id, currentPassword);
  if (!match) {
    return res.status(401).json({ error: 'Current password is incorrect' });
  }
  const { db, admin } = match;

  admin.passwordHash = bcrypt.hashSync(String(newPassword), 10);
  writeDB(db);
  res.json({ message: 'Password updated successfully' });
});

// PUBLIC: Get all workstations (Read-Only)
app.get('/api/workstations', (req, res) => {
  const db = readDB();
  res.json(db.workstations);
});

// PUBLIC: Get single workstation by ID (Used when scanning QR code)
app.get('/api/workstations/:id', (req, res) => {
  const db = readDB();
  const ws = db.workstations.find(
    (w) => w.id.toLowerCase() === req.params.id.toLowerCase()
  );
  if (!ws) {
    return res.status(404).json({ error: 'Workstation not found' });
  }
  res.json(ws);
});

// ADMIN: Create workstation
app.post('/api/workstations', requireAdmin, (req, res) => {
  const payload = sanitizeWorkstation(req.body);
  if (!payload.id || !payload.bay) {
    return res.status(400).json({ error: 'Workstation ID and Bay are required' });
  }

  const db = readDB();
  if (db.workstations.some((w) => w.id.toLowerCase() === payload.id.toLowerCase())) {
    return res.status(409).json({ error: `Workstation ${payload.id} already exists` });
  }

  db.workstations.unshift(payload);
  writeDB(db);
  res.status(201).json(payload);
});

// ADMIN: Update workstation
app.put('/api/workstations/:id', requireAdmin, (req, res) => {
  const targetId = req.params.id;
  const payload = sanitizeWorkstation(req.body);
  if (!payload.id || !payload.bay) {
    return res.status(400).json({ error: 'Workstation ID and Bay are required' });
  }

  const db = readDB();
  const idx = db.workstations.findIndex(
    (w) => w.id.toLowerCase() === targetId.toLowerCase()
  );
  if (idx === -1) {
    return res.status(404).json({ error: 'Workstation not found' });
  }

  db.workstations[idx] = payload;
  writeDB(db);
  res.json(payload);
});

// ADMIN: Delete workstation
app.delete('/api/workstations/:id', requireAdmin, (req, res) => {
  const targetId = req.params.id;
  const db = readDB();
  const before = db.workstations.length;
  db.workstations = db.workstations.filter(
    (w) => w.id.toLowerCase() !== targetId.toLowerCase()
  );

  if (db.workstations.length === before) {
    return res.status(404).json({ error: 'Workstation not found' });
  }

  writeDB(db);
  res.json({ deleted: targetId });
});

// ADMIN: Batch sync queued offline operations
app.post('/api/sync', requireAdmin, (req, res) => {
  const ops = Array.isArray(req.body?.operations) ? req.body.operations : [];
  const db = readDB();

  for (const op of ops) {
    if (op.type === 'UPSERT' && op.record) {
      const rec = sanitizeWorkstation(op.record);
      const matchId = (op.originalId || rec.id).toLowerCase();
      const idx = db.workstations.findIndex((w) => w.id.toLowerCase() === matchId);
      if (idx !== -1) db.workstations[idx] = rec;
      else db.workstations.unshift(rec);
    } else if (op.type === 'DELETE' && op.id) {
      db.workstations = db.workstations.filter(
        (w) => w.id.toLowerCase() !== String(op.id).toLowerCase()
      );
    } else if (op.type === 'REPLACE_ALL' && Array.isArray(op.records)) {
      db.workstations = op.records.map(sanitizeWorkstation);
    }
  }

  writeDB(db);
  res.json({ synced: ops.length, workstations: db.workstations });
});

// PUBLIC: Download sample Excel (.xlsx) import template
app.get('/api/import/template', (req, res) => {
  const xlsxBuf = buildSampleTemplateXlsx();
  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  res.setHeader('Content-Disposition', 'attachment; filename="office-assets-template.xlsx"');
  res.send(xlsxBuf);
});

// ADMIN: Preview or apply Excel (.xlsx / .xls XML/HTML) or CSV import
app.post('/api/import/excel', requireAdmin, (req, res) => {
  const { filename = '', fileBase64 = '', mode = 'merge', dryRun = false } = req.body || {};
  if (!fileBase64 || typeof fileBase64 !== 'string') {
    return res.status(400).json({ error: 'Please select a spreadsheet file (.xlsx, .csv)' });
  }
  if (mode !== 'merge' && mode !== 'replace') {
    return res.status(400).json({ error: 'Invalid import mode' });
  }

  let parsed;
  try {
    const cleanBase64 = fileBase64.includes(',') ? fileBase64.split(',').pop() : fileBase64;
    const buffer = Buffer.from(cleanBase64, 'base64');
    const rows = parseSpreadsheetBuffer(buffer, filename);
    parsed = mapRowsToWorkstations(rows, sanitizeWorkstation);
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Unable to parse spreadsheet' });
  }

  if (parsed.records.length === 0) {
    return res.status(400).json({
      error: 'No valid workstation rows found. Ensure Workstation ID values are filled.'
    });
  }

  const db = readDB();
  const existingMap = new Map(db.workstations.map((w, idx) => [w.id.toLowerCase(), idx]));
  let added = 0;
  let updated = 0;

  if (mode === 'replace') {
    added = parsed.records.length;
    if (!dryRun) {
      db.workstations = parsed.records;
      writeDB(db);
    }
  } else {
    const nextList = [...db.workstations];
    const newItems = [];
    for (const rec of parsed.records) {
      const key = rec.id.toLowerCase();
      if (existingMap.has(key)) {
        updated++;
        if (!dryRun) nextList[existingMap.get(key)] = rec;
      } else {
        added++;
        if (!dryRun) newItems.push(rec);
      }
    }
    if (!dryRun) {
      db.workstations = [...newItems, ...nextList];
      writeDB(db);
    }
  }

  res.json({
    dryRun: Boolean(dryRun),
    mode,
    stats: {
      totalParsed: parsed.records.length,
      added,
      updated,
      skipped: parsed.skippedRows.length
    },
    mappedFields: parsed.mappedFields,
    extraColumns: parsed.extraColumns,
    skippedRows: parsed.skippedRows.slice(0, 20),
    preview: parsed.records.slice(0, 10),
    ...(dryRun ? {} : { workstations: db.workstations })
  });
});

function sanitizeCustomDevices(list) {
  if (!Array.isArray(list)) return [];
  return list
    .slice(0, 20)
    .map((d) => ({
      name: String(d?.name || '').trim(),
      detail: String(d?.detail || '').trim()
    }))
    .filter((d) => d.name && d.detail);
}

function sanitizeWorkstation(body = {}) {
  return {
    id: String(body.id || '').trim().toUpperCase(),
    bay: String(body.bay || '').trim(),
    empName: String(body.empName || 'Unassigned').trim() || 'Unassigned',
    empId: String(body.empId || '-').trim() || '-',
    monitor1: String(body.monitor1 ?? body.monitor ?? '-').trim() || '-',
    monitor2: String(body.monitor2 || '-').trim() || '-',
    keyboard: String(body.keyboard || '-').trim() || '-',
    mouse: String(body.mouse || '-').trim() || '-',
    system: String(body.system || '-').trim() || '-',
    other: String(body.other || '-').trim() || '-',
    customDevices: sanitizeCustomDevices(body.customDevices),
    status: ['Active', 'Vacant', 'Maintenance'].includes(body.status) ? body.status : 'Active',
    notes: String(body.notes || '').trim(),
    updatedAt: new Date().toISOString()
  };
}

// Server network info for mobile QR generation
app.get('/api/server-info', (req, res) => {
  const candidates = getNetworkCandidates();
  const lanIp = candidates[0]?.address || 'localhost';
  const hostname = os.hostname();
  const mdnsUrl = `http://${hostname}.local:${PORT}`;
  const publicUrl = (process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  const db = readDB();
  const permanentUrl = String(db.settings?.permanentUrl || '').trim().replace(/\/+$/, '');
  const lanUrl = `http://${lanIp}:${PORT}`;
  res.json({
    port: Number(PORT),
    hostname,
    mdnsUrl,
    lanIp,
    lanUrl,
    publicUrl,
    permanentUrl,
    candidates: candidates.map((c) => ({
      name: c.name,
      address: c.address,
      isVirtual: isVirtualInterface(c.name),
      url: `http://${c.address}:${PORT}`
    }))
  });
});

// ADMIN: Save permanent QR base URL to server database
app.put('/api/settings', requireAdmin, (req, res) => {
  const raw = String(req.body?.permanentUrl || '').trim().replace(/\/+$/, '');
  let permanentUrl = '';
  if (raw) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return res.status(400).json({ error: 'URL must start with http:// or https://' });
      }
      permanentUrl = parsed.origin;
    } catch {
      return res.status(400).json({ error: 'Invalid permanent URL' });
    }
  }
  const db = readDB();
  db.settings = { ...(db.settings || {}), permanentUrl };
  writeDB(db);
  res.json({ permanentUrl });
});

// Fallback to frontend index.html
app.get('*', (req, res) => {
  res.sendFile(path.join(FRONTEND_DIR, 'index.html'));
});

function isVirtualInterface(name) {
  return /vethernet|hyper-v|wsl|docker|vmware|virtualbox|vbox|loopback|tailscale|zerotier|hamachi|tun|tap/i.test(name);
}

function getIpPriority(name, address) {
  let score = 0;
  if (isVirtualInterface(name)) score -= 100;
  if (/wi-?fi|wlan|wlp|wlx|wireless/i.test(name)) score += 30;
  else if (/ethernet|eth\d|en\d|enp|eno|ens|lan/i.test(name)) score += 20;
  if (address.startsWith('192.168.')) score += 25;
  else if (address.startsWith('10.')) score += 20;
  else if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(address)) score += 5;
  return score;
}

function getNetworkCandidates() {
  const nets = os.networkInterfaces();
  const list = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal && !net.address.startsWith('169.254.')) {
        list.push({
          name,
          address: net.address,
          score: getIpPriority(name, net.address)
        });
      }
    }
  }
  list.sort((a, b) => b.score - a.score);
  return list;
}

function getLocalIP() {
  const candidates = getNetworkCandidates();
  return candidates.length > 0 ? candidates[0].address : 'localhost';
}

app.listen(PORT, '0.0.0.0', () => {
  const candidates = getNetworkCandidates().filter((c) => !isVirtualInterface(c.name));
  const ip = candidates[0]?.address || getLocalIP();
  const host = os.hostname();
  console.log('====================================================');
  console.log(' Office IT Asset & Workstation QR Manager Running! ');
  console.log('====================================================');
  console.log(` Local PC URL  : http://localhost:${PORT}`);
  console.log(` Primary LAN   : http://${ip}:${PORT}`);
  for (const c of candidates.slice(1)) {
    console.log(` Other LAN IP  : http://${c.address}:${PORT} (${c.name})`);
  }
  console.log(` Hostname mDNS : http://${host}.local:${PORT}`);
  console.log(' Default Admin : admin / admin123');
  console.log('====================================================');
});
