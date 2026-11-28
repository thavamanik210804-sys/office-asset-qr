const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'database.json');
const DATABASE_URL = (process.env.DATABASE_URL || '').trim();

const SEED_WORKSTATIONS = [
  {
    id: 'WS-101',
    userType: 'System User',
    ownership: 'Own',
    bay: 'Floor 1 - Bay A',
    empName: 'Arun Kumar',
    empId: 'EMP-102',
    monitor1: 'Dell P2422H (SN: DL-99812)',
    monitor2: '-',
    keyboard: 'Logitech K120 Wired',
    mouse: 'Logitech B100 Optical',
    system: 'HP ProDesk 400 G7 (SN: HP-55102)',
    other: 'Jabra Evolve 20 Headset',
    customDevices: [],
    status: 'Active',
    notes: 'Dual display port cable installed',
    updatedAt: new Date().toISOString()
  },
  {
    id: 'WS-102',
    userType: 'System User',
    ownership: 'Own',
    bay: 'Floor 1 - Bay A',
    empName: 'Priya Dharshini',
    empId: 'EMP-108',
    monitor1: 'HP E24 G4 (SN: HP-44109)',
    monitor2: '-',
    keyboard: 'Dell KB216 Wired',
    mouse: 'Dell MS116 Wired',
    system: 'Lenovo ThinkCentre M70q (SN: LN-88210)',
    other: 'APC 600VA UPS',
    customDevices: [],
    status: 'Active',
    notes: 'Verified in IT Audit',
    updatedAt: new Date().toISOString()
  },
  {
    id: 'WS-103',
    userType: 'Lab User',
    ownership: 'Rental',
    bay: 'Floor 1 - Bay B',
    empName: 'Unassigned',
    empId: '-',
    monitor1: 'Dell E2222H (SN: DL-33219)',
    monitor2: '-',
    keyboard: 'Logitech K120 Wired',
    mouse: 'Logitech B100 Optical',
    system: 'Spare Desktop (SN: SP-1102)',
    other: 'None',
    customDevices: [],
    status: 'Vacant',
    notes: 'Ready for lab use',
    updatedAt: new Date().toISOString()
  }
];

let pool = null;
function getPool() {
  if (!DATABASE_URL) return null;
  if (!pool) {
    const { Pool } = require('pg');
    const isLocalPg =
      /@(localhost|127\.0\.0\.1|postgres)(:|\/)/i.test(DATABASE_URL) ||
      process.env.DATABASE_SSL === 'false';
    pool = new Pool({
      connectionString: DATABASE_URL,
      ssl: isLocalPg ? false : { rejectUnauthorized: false }
    });
  }
  return pool;
}

function usingPostgres() {
  return Boolean(DATABASE_URL);
}

// ---------- Local JSON helpers ----------
function initJsonDB() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(DB_FILE)) {
    const defaultUser = process.env.DEFAULT_ADMIN_USER || 'admin';
    const defaultPass = process.env.DEFAULT_ADMIN_PASS || 'admin123';
    const initialData = {
      admins: [
        {
          id: 1,
          username: defaultUser,
          passwordHash: bcrypt.hashSync(defaultPass, 10),
          role: 'admin',
          createdAt: new Date().toISOString()
        }
      ],
      workstations: process.env.SKIP_SEED_WORKSTATIONS === 'true' ? [] : SEED_WORKSTATIONS,
      settings: { permanentUrl: '' }
    };
    writeJsonDB(initialData);
  }
}

function readJsonDB() {
  initJsonDB();
  const raw = fs.readFileSync(DB_FILE, 'utf-8');
  const parsed = JSON.parse(raw);
  if (!parsed.settings) parsed.settings = { permanentUrl: '' };
  return parsed;
}

function writeJsonDB(data) {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const tmpFile = DB_FILE + '.tmp';
  fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmpFile, DB_FILE);
}

// ---------- PostgreSQL row mappers ----------
function rowToAdmin(row) {
  return {
    id: row.id,
    username: row.username,
    passwordHash: row.password_hash,
    role: row.role || 'admin',
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString()
  };
}

function normalizeUserTypeValue(val) {
  const v = String(val || '').trim().toLowerCase();
  if (v === 'lab' || v === 'lab user' || v === 'lab_user' || v === 'labuser') return 'Lab User';
  return 'System User';
}

function normalizeOwnershipValue(val) {
  const v = String(val || '').trim().toLowerCase();
  if (v === 'rental' || v === 'rent' || v === 'rented' || v === 'lease' || v === 'leased') {
    return 'Rental';
  }
  return 'Own';
}

function rowToWorkstation(row) {
  return {
    id: row.id,
    userType: normalizeUserTypeValue(row.user_type),
    ownership: normalizeOwnershipValue(row.ownership),
    bay: row.bay,
    empName: row.emp_name || 'Unassigned',
    empId: row.emp_id || '-',
    monitor1: row.monitor_1 || '-',
    monitor2: row.monitor_2 || '-',
    keyboard: row.keyboard || '-',
    mouse: row.mouse || '-',
    system: row.system || '-',
    other: row.other || '-',
    customDevices: Array.isArray(row.custom_devices) ? row.custom_devices : [],
    status: row.status || 'Active',
    notes: row.notes || '',
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString()
  };
}

function normalizeJsonWorkstation(w) {
  return {
    ...w,
    userType: normalizeUserTypeValue(w?.userType),
    ownership: normalizeOwnershipValue(w?.ownership)
  };
}

async function pgInsertWorkstation(client, ws, createdAt = new Date()) {
  const { rows } = await client.query(
    `INSERT INTO workstations
      (id, user_type, ownership, bay, emp_name, emp_id, monitor_1, monitor_2, keyboard, mouse, system, other, custom_devices, status, notes, updated_at, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,$16,$17)
     RETURNING *`,
    [
      ws.id,
      normalizeUserTypeValue(ws.userType),
      normalizeOwnershipValue(ws.ownership),
      ws.bay,
      ws.empName,
      ws.empId,
      ws.monitor1,
      ws.monitor2,
      ws.keyboard,
      ws.mouse,
      ws.system,
      ws.other,
      JSON.stringify(ws.customDevices || []),
      ws.status,
      ws.notes,
      ws.updatedAt || new Date().toISOString(),
      createdAt
    ]
  );
  return rowToWorkstation(rows[0]);
}

async function pgUpsertWorkstation(client, targetId, ws) {
  const { rows } = await client.query(
    `UPDATE workstations
     SET id = $2, user_type = $3, ownership = $4, bay = $5, emp_name = $6, emp_id = $7,
         monitor_1 = $8, monitor_2 = $9, keyboard = $10, mouse = $11,
         system = $12, other = $13, custom_devices = $14::jsonb,
         status = $15, notes = $16, updated_at = $17
     WHERE LOWER(id) = LOWER($1)
     RETURNING *`,
    [
      targetId,
      ws.id,
      normalizeUserTypeValue(ws.userType),
      normalizeOwnershipValue(ws.ownership),
      ws.bay,
      ws.empName,
      ws.empId,
      ws.monitor1,
      ws.monitor2,
      ws.keyboard,
      ws.mouse,
      ws.system,
      ws.other,
      JSON.stringify(ws.customDevices || []),
      ws.status,
      ws.notes,
      ws.updatedAt || new Date().toISOString()
    ]
  );
  return rows[0] ? rowToWorkstation(rows[0]) : null;
}

// ---------- Public Unified DB API (PostgreSQL or JSON) ----------
async function initDB() {
  const pg = getPool();
  if (!pg) {
    initJsonDB();
    return;
  }

  const client = await pg.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS admins (
        id SERIAL PRIMARY KEY,
        username VARCHAR(100) UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        role VARCHAR(50) DEFAULT 'admin',
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS workstations (
        id VARCHAR(50) PRIMARY KEY,
        user_type VARCHAR(50) DEFAULT 'System User',
        ownership VARCHAR(30) DEFAULT 'Own',
        bay VARCHAR(150) NOT NULL,
        emp_name VARCHAR(150) DEFAULT 'Unassigned',
        emp_id VARCHAR(50) DEFAULT '-',
        monitor_1 TEXT DEFAULT '-',
        monitor_2 TEXT DEFAULT '-',
        keyboard TEXT DEFAULT '-',
        mouse TEXT DEFAULT '-',
        system TEXT DEFAULT '-',
        other TEXT DEFAULT '-',
        custom_devices JSONB DEFAULT '[]'::jsonb,
        status VARCHAR(30) DEFAULT 'Active',
        notes TEXT DEFAULT '',
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS app_settings (
        key VARCHAR(100) PRIMARY KEY,
        value TEXT NOT NULL DEFAULT ''
      );
    `);

    await client.query(`
      ALTER TABLE workstations ADD COLUMN IF NOT EXISTS user_type VARCHAR(50) DEFAULT 'System User';
      ALTER TABLE workstations ADD COLUMN IF NOT EXISTS ownership VARCHAR(30) DEFAULT 'Own';
      ALTER TABLE workstations ADD COLUMN IF NOT EXISTS custom_devices JSONB DEFAULT '[]'::jsonb;
      ALTER TABLE workstations ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP;
    `);

    await client.query('BEGIN');

    const adminCount = await client.query('SELECT COUNT(*)::int AS cnt FROM admins');
    if (adminCount.rows[0].cnt === 0) {
      const defaultUser = process.env.DEFAULT_ADMIN_USER || 'admin';
      const defaultPass = process.env.DEFAULT_ADMIN_PASS || 'admin123';
      await client.query(
        'INSERT INTO admins (username, password_hash, role) VALUES ($1, $2, $3)',
        [defaultUser, bcrypt.hashSync(defaultPass, 10), 'admin']
      );
    }

    const initFlag = await client.query("SELECT value FROM app_settings WHERE key = 'initialized'");
    if (initFlag.rowCount === 0) {
      if (process.env.SKIP_SEED_WORKSTATIONS !== 'true') {
        const wsCount = await client.query('SELECT COUNT(*)::int AS cnt FROM workstations');
        if (wsCount.rows[0].cnt === 0) {
          const baseTime = Date.now();
          for (let i = 0; i < SEED_WORKSTATIONS.length; i++) {
            const created = new Date(baseTime - i * 1000);
            await pgInsertWorkstation(client, SEED_WORKSTATIONS[i], created);
          }
        }
      }
      await client.query(
        "INSERT INTO app_settings (key, value) VALUES ('initialized', 'true') ON CONFLICT (key) DO NOTHING"
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function getAdminByUsername(username) {
  const pg = getPool();
  if (!pg) {
    const db = readJsonDB();
    return (
      db.admins.find(
        (a) => a.username.toLowerCase() === String(username).trim().toLowerCase()
      ) || null
    );
  }
  const { rows } = await pg.query(
    'SELECT * FROM admins WHERE LOWER(username) = LOWER($1) LIMIT 1',
    [String(username).trim()]
  );
  return rows[0] ? rowToAdmin(rows[0]) : null;
}

async function getAdminById(id) {
  const pg = getPool();
  if (!pg) {
    const db = readJsonDB();
    return db.admins.find((a) => a.id === id) || null;
  }
  const { rows } = await pg.query('SELECT * FROM admins WHERE id = $1 LIMIT 1', [id]);
  return rows[0] ? rowToAdmin(rows[0]) : null;
}

async function isAdminUsernameTaken(username, excludeId) {
  const pg = getPool();
  if (!pg) {
    const db = readJsonDB();
    return db.admins.some(
      (a) => a.id !== excludeId && a.username.toLowerCase() === String(username).toLowerCase()
    );
  }
  const { rowCount } = await pg.query(
    'SELECT 1 FROM admins WHERE id <> $1 AND LOWER(username) = LOWER($2) LIMIT 1',
    [excludeId, String(username)]
  );
  return rowCount > 0;
}

async function updateAdmin(id, { username, passwordHash }) {
  const pg = getPool();
  if (!pg) {
    const db = readJsonDB();
    const admin = db.admins.find((a) => a.id === id);
    if (!admin) return null;
    if (username !== undefined) admin.username = username;
    if (passwordHash !== undefined) admin.passwordHash = passwordHash;
    writeJsonDB(db);
    return admin;
  }
  const fields = [];
  const params = [id];
  if (username !== undefined) {
    params.push(username);
    fields.push(`username = $${params.length}`);
  }
  if (passwordHash !== undefined) {
    params.push(passwordHash);
    fields.push(`password_hash = $${params.length}`);
  }
  if (fields.length === 0) return getAdminById(id);

  const { rows } = await pg.query(
    `UPDATE admins SET ${fields.join(', ')} WHERE id = $1 RETURNING *`,
    params
  );
  return rows[0] ? rowToAdmin(rows[0]) : null;
}

async function listUsers() {
  const pg = getPool();
  if (!pg) {
    return readJsonDB().admins.map(({ id, username, role, createdAt }) => ({
      id,
      username,
      role: role || 'admin',
      createdAt
    }));
  }
  const { rows } = await pg.query(
    'SELECT id, username, role, created_at FROM admins ORDER BY id ASC'
  );
  return rows.map((r) => ({
    id: r.id,
    username: r.username,
    role: r.role || 'admin',
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString()
  }));
}

async function createUser({ username, passwordHash, role }) {
  const pg = getPool();
  if (!pg) {
    const db = readJsonDB();
    if (db.admins.some((a) => a.username.toLowerCase() === username.toLowerCase())) {
      return { conflict: true };
    }
    const nextId = db.admins.reduce((max, a) => Math.max(max, Number(a.id) || 0), 0) + 1;
    const created = {
      id: nextId,
      username,
      passwordHash,
      role,
      createdAt: new Date().toISOString()
    };
    db.admins.push(created);
    writeJsonDB(db);
    return {
      user: {
        id: created.id,
        username: created.username,
        role: created.role,
        createdAt: created.createdAt
      }
    };
  }

  const existing = await pg.query(
    'SELECT 1 FROM admins WHERE LOWER(username) = LOWER($1) LIMIT 1',
    [username]
  );
  if (existing.rowCount > 0) return { conflict: true };

  const { rows } = await pg.query(
    'INSERT INTO admins (username, password_hash, role) VALUES ($1, $2, $3) RETURNING id, username, role, created_at',
    [username, passwordHash, role]
  );
  const r = rows[0];
  return {
    user: {
      id: r.id,
      username: r.username,
      role: r.role,
      createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString()
    }
  };
}

async function deleteUser(id) {
  const pg = getPool();
  if (!pg) {
    const db = readJsonDB();
    const before = db.admins.length;
    db.admins = db.admins.filter((a) => a.id !== id);
    if (db.admins.length === before) return false;
    writeJsonDB(db);
    return true;
  }
  const { rowCount } = await pg.query('DELETE FROM admins WHERE id = $1', [id]);
  return rowCount > 0;
}

async function listWorkstations() {
  const pg = getPool();
  if (!pg) {
    return readJsonDB().workstations.map(normalizeJsonWorkstation);
  }
  const { rows } = await pg.query(
    'SELECT * FROM workstations ORDER BY created_at DESC, id ASC'
  );
  return rows.map(rowToWorkstation);
}

async function getWorkstationById(id) {
  const pg = getPool();
  if (!pg) {
    const db = readJsonDB();
    const found = db.workstations.find((w) => w.id.toLowerCase() === String(id).toLowerCase());
    return found ? normalizeJsonWorkstation(found) : null;
  }
  const { rows } = await pg.query(
    'SELECT * FROM workstations WHERE LOWER(id) = LOWER($1) LIMIT 1',
    [String(id)]
  );
  return rows[0] ? rowToWorkstation(rows[0]) : null;
}

async function createWorkstation(ws) {
  const pg = getPool();
  if (!pg) {
    const db = readJsonDB();
    if (db.workstations.some((w) => w.id.toLowerCase() === ws.id.toLowerCase())) {
      return { conflict: true };
    }
    db.workstations.unshift(ws);
    writeJsonDB(db);
    return { record: ws };
  }

  const existing = await pg.query(
    'SELECT 1 FROM workstations WHERE LOWER(id) = LOWER($1) LIMIT 1',
    [ws.id]
  );
  if (existing.rowCount > 0) return { conflict: true };
  const record = await pgInsertWorkstation(pg, ws, new Date());
  return { record };
}

async function updateWorkstation(targetId, ws) {
  const pg = getPool();
  if (!pg) {
    const db = readJsonDB();
    const idx = db.workstations.findIndex(
      (w) => w.id.toLowerCase() === String(targetId).toLowerCase()
    );
    if (idx === -1) return { notFound: true };
    const collision = db.workstations.some(
      (w, i) => i !== idx && w.id.toLowerCase() === ws.id.toLowerCase()
    );
    if (collision) return { conflict: true };
    db.workstations[idx] = ws;
    writeJsonDB(db);
    return { record: ws };
  }

  const current = await pg.query(
    'SELECT id FROM workstations WHERE LOWER(id) = LOWER($1) LIMIT 1',
    [String(targetId)]
  );
  if (current.rowCount === 0) return { notFound: true };

  if (current.rows[0].id.toLowerCase() !== ws.id.toLowerCase()) {
    const clash = await pg.query(
      'SELECT 1 FROM workstations WHERE LOWER(id) = LOWER($1) LIMIT 1',
      [ws.id]
    );
    if (clash.rowCount > 0) return { conflict: true };
  }

  const record = await pgUpsertWorkstation(pg, targetId, ws);
  return record ? { record } : { notFound: true };
}

async function deleteWorkstation(targetId) {
  const pg = getPool();
  if (!pg) {
    const db = readJsonDB();
    const before = db.workstations.length;
    db.workstations = db.workstations.filter(
      (w) => w.id.toLowerCase() !== String(targetId).toLowerCase()
    );
    if (db.workstations.length === before) return false;
    writeJsonDB(db);
    return true;
  }
  const { rowCount } = await pg.query(
    'DELETE FROM workstations WHERE LOWER(id) = LOWER($1)',
    [String(targetId)]
  );
  return rowCount > 0;
}

async function applySyncOperations(operations, sanitizeWorkstation) {
  const pg = getPool();
  if (!pg) {
    const db = readJsonDB();
    for (const op of operations) {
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
    writeJsonDB(db);
    return db.workstations;
  }

  const client = await pg.connect();
  try {
    await client.query('BEGIN');
    for (const op of operations) {
      if (op.type === 'UPSERT' && op.record) {
        const rec = sanitizeWorkstation(op.record);
        const matchId = String(op.originalId || rec.id);
        const updated = await pgUpsertWorkstation(client, matchId, rec);
        if (!updated) {
          const existsNew = await client.query(
            'SELECT 1 FROM workstations WHERE LOWER(id) = LOWER($1) LIMIT 1',
            [rec.id]
          );
          if (existsNew.rowCount > 0) {
            await pgUpsertWorkstation(client, rec.id, rec);
          } else {
            await pgInsertWorkstation(client, rec, new Date());
          }
        }
      } else if (op.type === 'DELETE' && op.id) {
        await client.query('DELETE FROM workstations WHERE LOWER(id) = LOWER($1)', [
          String(op.id)
        ]);
      } else if (op.type === 'REPLACE_ALL' && Array.isArray(op.records)) {
        await client.query('DELETE FROM workstations');
        const base = Date.now();
        for (let i = 0; i < op.records.length; i++) {
          const rec = sanitizeWorkstation(op.records[i]);
          await pgInsertWorkstation(client, rec, new Date(base - i * 10));
        }
      }
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  return listWorkstations();
}

async function importWorkstations(records, mode, dryRun) {
  const pg = getPool();
  if (!pg) {
    const db = readJsonDB();
    const existingMap = new Map(db.workstations.map((w, idx) => [w.id.toLowerCase(), idx]));
    let added = 0;
    let updated = 0;

    if (mode === 'replace') {
      added = records.length;
      if (!dryRun) {
        db.workstations = records;
        writeJsonDB(db);
      }
    } else {
      const nextList = [...db.workstations];
      const newItems = [];
      for (const rec of records) {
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
        writeJsonDB(db);
      }
    }
    return { added, updated, ...(dryRun ? {} : { workstations: db.workstations }) };
  }

  const existing = await pg.query('SELECT id FROM workstations');
  const existingSet = new Set(existing.rows.map((r) => r.id.toLowerCase()));
  let added = 0;
  let updated = 0;

  if (mode === 'replace') {
    added = records.length;
  } else {
    for (const rec of records) {
      if (existingSet.has(rec.id.toLowerCase())) updated++;
      else added++;
    }
  }

  if (dryRun) {
    return { added, updated };
  }

  const client = await pg.connect();
  try {
    await client.query('BEGIN');
    if (mode === 'replace') {
      await client.query('DELETE FROM workstations');
      const base = Date.now();
      for (let i = 0; i < records.length; i++) {
        await pgInsertWorkstation(client, records[i], new Date(base - i * 10));
      }
    } else {
      const base = Date.now();
      let newOffset = 0;
      for (const rec of records) {
        if (existingSet.has(rec.id.toLowerCase())) {
          await pgUpsertWorkstation(client, rec.id, rec);
        } else {
          await pgInsertWorkstation(client, rec, new Date(base + (records.length - newOffset) * 10));
          newOffset++;
        }
      }
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  const workstations = await listWorkstations();
  return { added, updated, workstations };
}

async function getSettings() {
  const pg = getPool();
  if (!pg) {
    return readJsonDB().settings || { permanentUrl: '' };
  }
  const { rows } = await pg.query("SELECT value FROM app_settings WHERE key = 'permanentUrl' LIMIT 1");
  return { permanentUrl: rows[0]?.value || '' };
}

async function saveSettings({ permanentUrl }) {
  const pg = getPool();
  if (!pg) {
    const db = readJsonDB();
    db.settings = { ...(db.settings || {}), permanentUrl };
    writeJsonDB(db);
    return db.settings;
  }
  await pg.query(
    `INSERT INTO app_settings (key, value) VALUES ('permanentUrl', $1)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [permanentUrl]
  );
  return { permanentUrl };
}

module.exports = {
  usingPostgres,
  initDB,
  readDB: readJsonDB,
  writeDB: writeJsonDB,
  getAdminByUsername,
  getAdminById,
  isAdminUsernameTaken,
  updateAdmin,
  listUsers,
  createUser,
  deleteUser,
  listWorkstations,
  getWorkstationById,
  createWorkstation,
  updateWorkstation,
  deleteWorkstation,
  applySyncOperations,
  importWorkstations,
  getSettings,
  saveSettings
};
