require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const os = require('os');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('./db');
const {
  parseSpreadsheetBuffer,
  mapRowsToWorkstations,
  buildSampleTemplateXlsx
} = require('./excelParser');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'office-asset-qr-local-secret-2026';

app.use(cors());
app.use(express.json({ limit: '15mb' }));

// Serve Frontend PWA static files directly from ../frontend
const FRONTEND_DIR = path.join(__dirname, '..', 'frontend');
app.use(express.static(FRONTEND_DIR));

const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Auth Middleware (Any logged-in user: admin, lab_user, system_user)
function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    req.admin = decoded;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }
}

function requireAdmin(req, res, next) {
  requireAuth(req, res, () => {
    if (req.user?.role !== 'admin') {
      return res.status(403).json({ error: 'Admin access required for this action' });
    }
    next();
  });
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

async function findAndVerifyAdmin(adminId, currentPassword) {
  const admin = await db.getAdminById(adminId);
  if (!admin || !bcrypt.compareSync(String(currentPassword), admin.passwordHash)) {
    return null;
  }
  return admin;
}

// Admin Login
app.post('/api/auth/login', asyncHandler(async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password are required' });
  }

  const admin = await db.getAdminByUsername(username);
  if (!admin || !bcrypt.compareSync(String(password), admin.passwordHash)) {
    return res.status(401).json({ error: 'Invalid username or password' });
  }

  const token = signAdminToken(admin);
  res.json({
    token,
    admin: formatAdmin(admin)
  });
}));

// Verify token
app.get('/api/auth/me', requireAuth, asyncHandler(async (req, res) => {
  const admin = await db.getAdminById(req.user.id);
  if (!admin) {
    return res.status(401).json({ error: 'Account not found' });
  }
  res.json({ admin: formatAdmin(admin) });
}));

// Update Own Profile (Username & Password - Admin, Lab User, System User)
app.put('/api/auth/profile', requireAuth, asyncHandler(async (req, res) => {
  const { currentPassword, newUsername, newPassword } = req.body || {};
  if (!currentPassword) {
    return res.status(400).json({ error: 'Current password is required' });
  }

  const trimmedUsername = newUsername !== undefined ? String(newUsername).trim() : '';
  const hasNewUsername = newUsername !== undefined && trimmedUsername.length > 0;
  const hasNewPassword = newPassword !== undefined && String(newPassword).length > 0;

  if (newUsername !== undefined && trimmedUsername.length < 2) {
    return res.status(400).json({ error: 'Name must be at least 2 characters' });
  }
  if (hasNewPassword && String(newPassword).length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters' });
  }
  if (!hasNewUsername && !hasNewPassword) {
    return res.status(400).json({ error: 'Provide a new name or new password' });
  }

  const admin = await findAndVerifyAdmin(req.user.id, currentPassword);
  if (!admin) {
    return res.status(401).json({ error: 'Current password is incorrect' });
  }

  if (hasNewUsername && (await db.isAdminUsernameTaken(trimmedUsername, admin.id))) {
    return res.status(409).json({ error: 'That username is already taken' });
  }

  const updated = await db.updateAdmin(admin.id, {
    ...(hasNewUsername ? { username: trimmedUsername } : {}),
    ...(hasNewPassword ? { passwordHash: bcrypt.hashSync(String(newPassword), 10) } : {})
  });

  const token = signAdminToken(updated);
  res.json({
    message: 'Account updated successfully',
    token,
    admin: formatAdmin(updated)
  });
}));

// Change Own Password (kept for backwards compatibility)
app.post('/api/auth/change-password', requireAuth, asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!currentPassword || !newPassword || String(newPassword).length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters' });
  }

  const admin = await findAndVerifyAdmin(req.user.id, currentPassword);
  if (!admin) {
    return res.status(401).json({ error: 'Current password is incorrect' });
  }

  await db.updateAdmin(admin.id, {
    passwordHash: bcrypt.hashSync(String(newPassword), 10)
  });
  res.json({ message: 'Password updated successfully' });
}));

const ALLOWED_ROLES = ['admin', 'lab_user', 'system_user'];
function normalizeRole(role) {
  const r = String(role || '').trim().toLowerCase();
  if (r === 'lab' || r === 'lab_user' || r === 'lab user') return 'lab_user';
  if (r === 'system' || r === 'system_user' || r === 'system user') return 'system_user';
  if (r === 'admin') return 'admin';
  return null;
}

// ADMIN ONLY: List all user accounts (Admin, Lab User, System User)
app.get('/api/users', requireAdmin, asyncHandler(async (req, res) => {
  res.json(await db.listUsers());
}));

// ADMIN ONLY: Create a Lab User, System User, or Admin account
app.post('/api/users', requireAdmin, asyncHandler(async (req, res) => {
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  const role = normalizeRole(req.body?.role);

  if (username.length < 2) {
    return res.status(400).json({ error: 'Username must be at least 2 characters' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters' });
  }
  if (!role || !ALLOWED_ROLES.includes(role)) {
    return res.status(400).json({ error: 'Role must be Lab User, System User, or Admin' });
  }

  const result = await db.createUser({
    username,
    passwordHash: bcrypt.hashSync(password, 10),
    role
  });
  if (result.conflict) {
    return res.status(409).json({ error: `Username "${username}" already exists` });
  }
  res.status(201).json(result.user);
}));

// ADMIN ONLY: Delete a user account
app.delete('/api/users/:id', requireAdmin, asyncHandler(async (req, res) => {
  const targetId = Number(req.params.id);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    return res.status(400).json({ error: 'Invalid user ID' });
  }
  if (targetId === req.user.id) {
    return res.status(400).json({ error: 'You cannot delete your own active account' });
  }
  const deleted = await db.deleteUser(targetId);
  if (!deleted) {
    return res.status(404).json({ error: 'User not found' });
  }
  res.json({ deleted: targetId });
}));

// AUTHENTICATED: Get all workstations (Login required)
app.get('/api/workstations', requireAuth, asyncHandler(async (req, res) => {
  res.json(await db.listWorkstations());
}));

// AUTHENTICATED: Get single workstation by ID (Login required when scanning QR code)
app.get('/api/workstations/:id', requireAuth, asyncHandler(async (req, res) => {
  const ws = await db.getWorkstationById(req.params.id);
  if (!ws) {
    return res.status(404).json({ error: 'Workstation not found' });
  }
  res.json(ws);
}));

// AUTHENTICATED (Admin / Lab User / System User): Create workstation
app.post('/api/workstations', requireAuth, asyncHandler(async (req, res) => {
  const payload = sanitizeWorkstation(req.body);
  if (!payload.id || !payload.bay) {
    return res.status(400).json({ error: 'Workstation ID and Bay are required' });
  }

  const result = await db.createWorkstation(payload);
  if (result.conflict) {
    return res.status(409).json({ error: `Workstation ${payload.id} already exists` });
  }
  res.status(201).json(result.record);
}));

// AUTHENTICATED (Admin / Lab User / System User): Update workstation
app.put('/api/workstations/:id', requireAuth, asyncHandler(async (req, res) => {
  const payload = sanitizeWorkstation(req.body);
  if (!payload.id || !payload.bay) {
    return res.status(400).json({ error: 'Workstation ID and Bay are required' });
  }

  const result = await db.updateWorkstation(req.params.id, payload);
  if (result.notFound) {
    return res.status(404).json({ error: 'Workstation not found' });
  }
  if (result.conflict) {
    return res.status(409).json({ error: `Workstation ${payload.id} already exists` });
  }
  res.json(result.record);
}));

// ADMIN ONLY: Delete workstation
app.delete('/api/workstations/:id', requireAdmin, asyncHandler(async (req, res) => {
  const targetId = req.params.id;
  const deleted = await db.deleteWorkstation(targetId);
  if (!deleted) {
    return res.status(404).json({ error: 'Workstation not found' });
  }
  res.json({ deleted: targetId });
}));

// AUTHENTICATED: Batch sync queued offline operations
app.post('/api/sync', requireAuth, asyncHandler(async (req, res) => {
  const ops = Array.isArray(req.body?.operations) ? req.body.operations : [];
  if (
    req.user?.role !== 'admin' &&
    ops.some((op) => op.type === 'DELETE' || op.type === 'REPLACE_ALL')
  ) {
    return res.status(403).json({ error: 'Admin access required for delete or replace operations' });
  }
  const workstations = await db.applySyncOperations(ops, sanitizeWorkstation);
  res.json({ synced: ops.length, workstations });
}));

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

// AUTHENTICATED: Preview or apply Excel (.xlsx / .xls XML/HTML) or CSV import
app.post('/api/import/excel', requireAuth, asyncHandler(async (req, res) => {
  const { filename = '', fileBase64 = '', mode = 'merge', dryRun = false } = req.body || {};
  if (!fileBase64 || typeof fileBase64 !== 'string') {
    return res.status(400).json({ error: 'Please select a spreadsheet file (.xlsx, .csv)' });
  }
  if (mode !== 'merge' && mode !== 'replace') {
    return res.status(400).json({ error: 'Invalid import mode' });
  }
  if (mode === 'replace' && !dryRun && req.user?.role !== 'admin') {
    return res.status(403).json({ error: 'Only Admin can use Replace All import mode' });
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

  const result = await db.importWorkstations(parsed.records, mode, Boolean(dryRun));

  res.json({
    dryRun: Boolean(dryRun),
    mode,
    stats: {
      totalParsed: parsed.records.length,
      added: result.added,
      updated: result.updated,
      skipped: parsed.skippedRows.length
    },
    mappedFields: parsed.mappedFields,
    extraColumns: parsed.extraColumns,
    skippedRows: parsed.skippedRows.slice(0, 20),
    preview: parsed.records.slice(0, 10),
    ...(dryRun ? {} : { workstations: result.workstations })
  });
}));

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

function normalizeUserType(val) {
  const v = String(val || '').trim().toLowerCase();
  if (v === 'lab' || v === 'lab user' || v === 'lab_user' || v === 'labuser') return 'Lab User';
  return 'System User';
}

function normalizeOwnership(val) {
  const v = String(val || '').trim().toLowerCase();
  if (v === 'rental' || v === 'rent' || v === 'rented' || v === 'lease' || v === 'leased') {
    return 'Rental';
  }
  return 'Own';
}

function sanitizeWorkstation(body = {}) {
  return {
    id: String(body.id || '').trim().toUpperCase(),
    userType: normalizeUserType(body.userType),
    ownership: normalizeOwnership(body.ownership),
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
app.get('/api/server-info', asyncHandler(async (req, res) => {
  const candidates = getNetworkCandidates();
  const lanIp = candidates[0]?.address || 'localhost';
  const hostname = os.hostname();
  const mdnsUrl = `http://${hostname}.local:${PORT}`;
  const publicUrl = (process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  const settings = await db.getSettings();
  const permanentUrl = String(settings?.permanentUrl || '').trim().replace(/\/+$/, '');
  const lanUrl = `http://${lanIp}:${PORT}`;
  res.json({
    port: Number(PORT),
    hostname,
    mdnsUrl,
    lanIp,
    lanUrl,
    publicUrl,
    permanentUrl,
    storage: db.usingPostgres() ? 'postgres' : 'json',
    candidates: candidates.map((c) => ({
      name: c.name,
      address: c.address,
      isVirtual: isVirtualInterface(c.name),
      url: `http://${c.address}:${PORT}`
    }))
  });
}));

// ADMIN: Save permanent QR base URL to server database
app.put('/api/settings', requireAdmin, asyncHandler(async (req, res) => {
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
  await db.saveSettings({ permanentUrl });
  res.json({ permanentUrl });
}));

// Fallback to frontend index.html
app.get('*', (req, res) => {
  res.sendFile(path.join(FRONTEND_DIR, 'index.html'));
});

app.use((err, req, res, next) => {
  console.error('Server error:', err);
  res.status(500).json({ error: 'Internal server error' });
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

async function startServer() {
  await db.initDB();
  app.listen(PORT, '0.0.0.0', () => {
    const candidates = getNetworkCandidates().filter((c) => !isVirtualInterface(c.name));
    const ip = candidates[0]?.address || getLocalIP();
    const host = os.hostname();
    console.log('====================================================');
    console.log(' Office IT Asset & Workstation QR Manager Running! ');
    console.log('====================================================');
    console.log(` Storage       : ${db.usingPostgres() ? 'PostgreSQL (Persistent)' : 'Local JSON (backend/data/database.json)'}`);
    console.log(` Local PC URL  : http://localhost:${PORT}`);
    console.log(` Primary LAN   : http://${ip}:${PORT}`);
    for (const c of candidates.slice(1)) {
      console.log(` Other LAN IP  : http://${c.address}:${PORT} (${c.name})`);
    }
    console.log(` Hostname mDNS : http://${host}.local:${PORT}`);
    console.log(' Default Admin : admin / admin123');
    console.log('====================================================');
  });
}

startServer().catch((err) => {
  console.error('Failed to initialize database or start server:', err);
  process.exit(1);
});
