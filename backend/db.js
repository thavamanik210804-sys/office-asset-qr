const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'database.json');

const SEED_WORKSTATIONS = [
  {
    id: 'WS-101',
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
    notes: 'Ready for new joiner',
    updatedAt: new Date().toISOString()
  }
];

function initDB() {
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
      workstations: SEED_WORKSTATIONS,
      settings: { permanentUrl: '' }
    };
    writeDB(initialData);
  }
}

function readDB() {
  initDB();
  const raw = fs.readFileSync(DB_FILE, 'utf-8');
  const parsed = JSON.parse(raw);
  if (!parsed.settings) parsed.settings = { permanentUrl: '' };
  return parsed;
}

function writeDB(data) {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const tmpFile = DB_FILE + '.tmp';
  fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmpFile, DB_FILE);
}

module.exports = { initDB, readDB, writeDB };
