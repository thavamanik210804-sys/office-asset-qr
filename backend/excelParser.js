const zlib = require('zlib');

// Standard CRC32 table for ZIP generation
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function decodeXmlEntities(str) {
  return String(str ?? '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function extractZipEntries(buffer) {
  const minOffset = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minOffset; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Invalid .xlsx file (ZIP directory not found)');
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  const entries = new Map();
  let pos = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > buffer.length || buffer.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error('Corrupted .xlsx ZIP central directory');
    }
    const method = buffer.readUInt16LE(pos + 10);
    const compSize = buffer.readUInt32LE(pos + 20);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const localOffset = buffer.readUInt32LE(pos + 42);
    const name = buffer.toString('utf8', pos + 46, pos + 46 + nameLen);
    pos += 46 + nameLen + extraLen + commentLen;

    if (!name.endsWith('/')) {
      entries.set(name, { method, compSize, localOffset });
    }
  }

  function readEntryText(entryName) {
    const entry = entries.get(entryName);
    if (!entry) return null;
    const off = entry.localOffset;
    if (off + 30 > buffer.length || buffer.readUInt32LE(off) !== 0x04034b50) {
      throw new Error(`Corrupted ZIP entry: ${entryName}`);
    }
    const lNameLen = buffer.readUInt16LE(off + 26);
    const lExtraLen = buffer.readUInt16LE(off + 28);
    const dataStart = off + 30 + lNameLen + lExtraLen;
    const slice = buffer.subarray(dataStart, dataStart + entry.compSize);

    if (entry.method === 0) return slice.toString('utf8');
    if (entry.method === 8) return zlib.inflateRawSync(slice).toString('utf8');
    throw new Error(`Unsupported ZIP compression method (${entry.method}) in .xlsx`);
  }

  return { entries, readEntryText };
}

function getAttr(attrStr, attrName) {
  const escaped = attrName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = attrStr.match(new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*"([^"]*)"`, 'i'));
  return m ? decodeXmlEntities(m[1]) : '';
}

function colLettersToIndex(letters) {
  let idx = 0;
  const upper = String(letters || '').toUpperCase();
  for (let i = 0; i < upper.length; i++) {
    const code = upper.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      idx = idx * 26 + (code - 64);
    }
  }
  return idx - 1;
}

function indexToColLetters(index) {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function extractTextRuns(xmlFragment) {
  let out = '';
  const cleaned = xmlFragment.replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/gi, '');
  const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
  let m;
  while ((m = tRegex.exec(cleaned)) !== null) {
    out += decodeXmlEntities(m[1]);
  }
  return out;
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  const strings = [];
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/gi;
  let m;
  while ((m = siRegex.exec(xml)) !== null) {
    strings.push(extractTextRuns(m[1]));
  }
  return strings;
}

function resolveFirstSheetPath(entries, readEntryText) {
  const wbXml = readEntryText('xl/workbook.xml');
  const relsXml = readEntryText('xl/_rels/workbook.xml.rels');

  if (wbXml && relsXml) {
    const sheetMatch = wbXml.match(/<sheet\b([^>]*)\/?>/i);
    if (sheetMatch) {
      const rId = getAttr(sheetMatch[1], 'r:id') || getAttr(sheetMatch[1], 'id');
      if (rId) {
        const relRegex = /<Relationship\b([^>]*)\/?>/gi;
        let rel;
        while ((rel = relRegex.exec(relsXml)) !== null) {
          if (getAttr(rel[1], 'Id') === rId) {
            const target = getAttr(rel[1], 'Target').replace(/^\/+/, '');
            const fullPath = target.startsWith('xl/') ? target : `xl/${target}`;
            if (entries.has(fullPath)) return fullPath;
          }
        }
      }
    }
  }

  if (entries.has('xl/worksheets/sheet1.xml')) return 'xl/worksheets/sheet1.xml';
  for (const name of entries.keys()) {
    if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(name)) return name;
  }
  throw new Error('No worksheet found inside .xlsx file');
}

function parseXlsxBuffer(buffer) {
  const { entries, readEntryText } = extractZipEntries(buffer);
  const sharedStrings = parseSharedStrings(readEntryText('xl/sharedStrings.xml'));
  const sheetPath = resolveFirstSheetPath(entries, readEntryText);
  const sheetXml = readEntryText(sheetPath);
  if (!sheetXml) throw new Error('Unable to read worksheet XML from .xlsx');

  const rows = [];
  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/gi;
  let rowMatch;

  while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
    const rowCells = [];
    let autoCol = 0;
    const cellRegex = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gi;
    let cellMatch;

    while ((cellMatch = cellRegex.exec(rowMatch[1])) !== null) {
      const attrs = cellMatch[1] || '';
      const body = cellMatch[2] || '';
      const ref = getAttr(attrs, 'r');
      const type = getAttr(attrs, 't');
      const colIdx = ref ? colLettersToIndex(ref.replace(/\d+/g, '')) : autoCol;
      autoCol = colIdx + 1;

      let value = '';
      if (type === 's') {
        const vMatch = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/i);
        const sIdx = vMatch ? parseInt(vMatch[1].trim(), 10) : -1;
        value = Number.isInteger(sIdx) && sIdx >= 0 && sIdx < sharedStrings.length ? sharedStrings[sIdx] : '';
      } else if (type === 'inlineStr') {
        const isMatch = body.match(/<is\b[^>]*>([\s\S]*?)<\/is>/i);
        value = isMatch ? extractTextRuns(isMatch[1]) : extractTextRuns(body);
      } else if (type === 'b') {
        const vMatch = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/i);
        value = vMatch && vMatch[1].trim() === '1' ? 'TRUE' : 'FALSE';
      } else {
        const vMatch = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/i);
        value = vMatch ? decodeXmlEntities(vMatch[1]) : '';
      }

      if (colIdx >= 0) {
        rowCells[colIdx] = String(value ?? '').trim();
      }
    }

    for (let i = 0; i < rowCells.length; i++) {
      if (rowCells[i] === undefined) rowCells[i] = '';
    }
    if (rowCells.some((cell) => cell !== '')) {
      rows.push(rowCells);
    }
  }

  return rows;
}

function detectCsvDelimiter(text) {
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  const tabs = (firstLine.match(/\t/g) || []).length;
  const commas = (firstLine.match(/,/g) || []).length;
  const semis = (firstLine.match(/;/g) || []).length;
  if (tabs > commas && tabs >= semis) return '\t';
  if (semis > commas && semis > tabs) return ';';
  return ',';
}

function parseDelimitedText(rawText) {
  const text = rawText.replace(/^\uFEFF/, '');
  const delimiter = detectCsvDelimiter(text);
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"' && field === '') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  row.push(field.trim());
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

function parseHtmlTable(text) {
  const rows = [];
  const trRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let tr;
  while ((tr = trRegex.exec(text)) !== null) {
    const row = [];
    const tdRegex = /<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi;
    let td;
    while ((td = tdRegex.exec(tr[1])) !== null) {
      const stripped = decodeXmlEntities(td[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
      row.push(stripped);
    }
    if (row.some((c) => c !== '')) rows.push(row);
  }
  return rows;
}

function parseSpreadsheetMl(text) {
  const rows = [];
  const rowRegex = /<Row\b[^>]*>([\s\S]*?)<\/Row>/gi;
  let r;
  while ((r = rowRegex.exec(text)) !== null) {
    const row = [];
    let col = 0;
    const cellRegex = /<Cell\b([^>]*?)(?:\/>|>([\s\S]*?)<\/Cell>)/gi;
    let c;
    while ((c = cellRegex.exec(r[1])) !== null) {
      const idxAttr = getAttr(c[1] || '', 'ss:Index') || getAttr(c[1] || '', 'Index');
      if (idxAttr) {
        const parsed = parseInt(idxAttr, 10);
        if (parsed > 0) col = parsed - 1;
      }
      const dataMatch = (c[2] || '').match(/<Data\b[^>]*>([\s\S]*?)<\/Data>/i);
      const val = dataMatch ? decodeXmlEntities(dataMatch[1]).trim() : '';
      row[col] = val;
      col++;
    }
    for (let i = 0; i < row.length; i++) {
      if (row[i] === undefined) row[i] = '';
    }
    if (row.some((cell) => cell !== '')) rows.push(row);
  }
  return rows;
}

function parseSpreadsheetBuffer(buffer, filename = '') {
  if (!buffer || buffer.length === 0) {
    throw new Error('Uploaded file is empty');
  }

  // ZIP magic bytes (PK\x03\x04) -> .xlsx
  if (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04) {
    return parseXlsxBuffer(buffer);
  }

  // Legacy binary BIFF8 .xls magic bytes (D0 CF 11 E0)
  if (buffer.length >= 4 && buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0) {
    throw new Error('Legacy binary .xls format is not supported. Please save the file in Excel as .xlsx or .csv and upload again.');
  }

  const text = buffer.toString('utf8');
  if (/<Row\b[^>]*>[\s\S]*<Cell\b/i.test(text)) {
    return parseSpreadsheetMl(text);
  }
  if (/<tr\b[^>]*>[\s\S]*<t[dh]\b/i.test(text)) {
    return parseHtmlTable(text);
  }

  if (/\.xlsx$/i.test(filename)) {
    throw new Error('Invalid .xlsx file format');
  }
  return parseDelimitedText(text);
}

const HEADER_ALIASES = {
  id: ['workstationid', 'wsid', 'stationid', 'assetid', 'id', 'workstation', 'deskid', 'seatid', 'bayid', 'pcid', 'systemid'],
  userType: ['usertype', 'workstationtype', 'wstype', 'type', 'category', 'usercategory', 'laborsystem'],
  ownership: ['ownership', 'ownrental', 'ownorrental', 'assetownership', 'renttype', 'ownedorrented'],
  bay: ['bay', 'bayfloor', 'floorbay', 'baylocation', 'location', 'wing', 'desk', 'cubicle'],
  floor: ['floor', 'level'],
  empName: ['employeename', 'empname', 'employee', 'name', 'staffname', 'assignedto', 'user', 'staff', 'fullname'],
  empId: ['employeeid', 'empid', 'empno', 'employeeno', 'staffid', 'empcode', 'badgeid'],
  monitor1: ['monitor1', 'monitor', 'monitor1modelserial', 'primarymonitor', 'display1', 'display', 'screen1', 'monitor1serial'],
  monitor2: ['monitor2', 'monitor2modelserial', 'secondarymonitor', 'display2', 'screen2', 'monitor2serial'],
  keyboard: ['keyboard', 'keyboarddetails', 'kb', 'keyboardserial'],
  mouse: ['mouse', 'mousedetails', 'mouseserial'],
  system: ['cpulaptop', 'system', 'cpu', 'laptop', 'desktop', 'pc', 'computer', 'cpulaptopserial', 'systemserial', 'hostname', 'cpudetails'],
  other: ['other', 'otherassets', 'headsetupsother', 'headset', 'ups', 'accessories', 'peripherals'],
  customDevices: ['additionaldevices', 'customdevices', 'extradevices', 'manualdevices'],
  status: ['status', 'state', 'condition'],
  notes: ['notes', 'note', 'remarks', 'remark', 'comment', 'comments'],
  updatedAt: ['updated', 'updatedat', 'lastupdated']
};

function normalizeHeader(h) {
  return String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function matchColumnField(header) {
  const norm = normalizeHeader(header);
  if (!norm) return null;
  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    if (aliases.includes(norm)) return field;
  }
  return null;
}

function normalizeStatus(raw) {
  const v = String(raw || '').trim().toLowerCase();
  if (!v) return 'Active';
  if (v === 'vacant' || v === 'available' || v === 'free' || v === 'unassigned') return 'Vacant';
  if (v === 'maintenance' || v === 'repair' || v === 'faulty' || v === 'down') return 'Maintenance';
  return 'Active';
}

function parseCustomDevicesCell(raw) {
  const text = String(raw || '').trim();
  if (!text || text === '-') return [];
  return text
    .split('|')
    .map((part) => {
      const idx = part.indexOf(':');
      if (idx === -1) return null;
      const name = part.slice(0, idx).trim();
      const detail = part.slice(idx + 1).trim();
      return name && detail ? { name, detail } : null;
    })
    .filter(Boolean);
}

function mapRowsToWorkstations(rows, sanitizeWorkstation) {
  if (!Array.isArray(rows) || rows.length < 2) {
    throw new Error('Spreadsheet must have a header row and at least one data row');
  }

  // Skip an optional single-cell title banner row above the real header row
  let headerRowIdx = 0;
  if (rows.length >= 3) {
    const firstNonEmpty = rows[0].filter((c) => c !== '').length;
    const secondNonEmpty = rows[1].filter((c) => c !== '').length;
    const secondMatches = rows[1].some((c) => matchColumnField(c) !== null);
    if (firstNonEmpty <= 1 && secondNonEmpty >= 2 && secondMatches) {
      headerRowIdx = 1;
    }
  }

  const rawHeaders = rows[headerRowIdx];
  const colMapping = rawHeaders.map((h) => ({
    header: String(h || '').trim(),
    field: matchColumnField(h)
  }));

  const hasIdCol = colMapping.some((m) => m.field === 'id');
  const hasBayCol = colMapping.some((m) => m.field === 'bay');
  if (!hasIdCol && !hasBayCol) {
    throw new Error('Could not find a "Workstation ID" (or "Bay") column in the header row');
  }

  const records = [];
  const skippedRows = [];
  const seenIds = new Set();

  for (let r = headerRowIdx + 1; r < rows.length; r++) {
    const cells = rows[r];
    if (!cells || cells.every((c) => String(c || '').trim() === '')) continue;

    const rawObj = {};
    const extraDevices = [];

    for (let c = 0; c < colMapping.length; c++) {
      const val = String(cells[c] ?? '').trim();
      const { header, field } = colMapping[c];
      if (!header) continue;

      if (field) {
        if (val !== '') rawObj[field] = val;
      } else if (val && val !== '-') {
        extraDevices.push({ name: header, detail: val });
      }
    }

    const wsId = String((hasIdCol ? rawObj.id : rawObj.bay) || '').trim().toUpperCase();
    if (!wsId) {
      skippedRows.push({ row: r + 1, reason: 'Missing Workstation ID' });
      continue;
    }

    let bayVal = rawObj.bay || '';
    if (rawObj.floor && bayVal && !bayVal.toLowerCase().includes(rawObj.floor.toLowerCase())) {
      bayVal = `${rawObj.floor} - ${bayVal}`;
    } else if (!bayVal) {
      bayVal = rawObj.floor || wsId;
    }

    const parsedCustom = [
      ...parseCustomDevicesCell(rawObj.customDevices),
      ...extraDevices
    ];

    const record = sanitizeWorkstation({
      id: wsId,
      userType: rawObj.userType || 'System User',
      ownership: rawObj.ownership || 'Own',
      bay: bayVal,
      empName: rawObj.empName || 'Unassigned',
      empId: rawObj.empId || '-',
      monitor1: rawObj.monitor1 || '-',
      monitor2: rawObj.monitor2 || '-',
      keyboard: rawObj.keyboard || '-',
      mouse: rawObj.mouse || '-',
      system: rawObj.system || '-',
      other: rawObj.other || '-',
      customDevices: parsedCustom,
      status: normalizeStatus(rawObj.status),
      notes: rawObj.notes || ''
    });

    if (seenIds.has(record.id)) {
      const existingIdx = records.findIndex((item) => item.id === record.id);
      if (existingIdx !== -1) records[existingIdx] = record;
    } else {
      seenIds.add(record.id);
      records.push(record);
    }
  }

  return {
    headers: rawHeaders.filter(Boolean),
    mappedFields: colMapping.filter((m) => m.field && m.field !== 'updatedAt').map((m) => `${m.header} → ${m.field}`),
    extraColumns: colMapping.filter((m) => m.header && !m.field).map((m) => m.header),
    records,
    skippedRows
  };
}

function buildZip(files) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const rawBuf = Buffer.isBuffer(file.content) ? file.content : Buffer.from(file.content, 'utf8');
    const compBuf = zlib.deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localChunks.push(localHeader, nameBuf, compBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compBuf.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralChunks.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compBuf.length;
  }

  const centralSize = centralChunks.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, ...centralChunks, eocd]);
}

function buildXlsxFromRows(rows, sheetName = 'Workstations') {
  const rowsXml = rows
    .map((row, rIdx) => {
      const cellsXml = row
        .map((val, cIdx) => {
          const ref = `${indexToColLetters(cIdx)}${rIdx + 1}`;
          return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(val)}</t></is></c>`;
        })
        .join('');
      return `<row r="${rIdx + 1}">${cellsXml}</row>`;
    })
    .join('');

  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '</Types>';

  const rootRels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>';

  const workbook =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    `<sheets><sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/></sheets>` +
    '</workbook>';

  const wbRels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
    '</Relationships>';

  const sheet1 =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetData>${rowsXml}</sheetData>` +
    '</worksheet>';

  return buildZip([
    { name: '[Content_Types].xml', content: contentTypes },
    { name: '_rels/.rels', content: rootRels },
    { name: 'xl/workbook.xml', content: workbook },
    { name: 'xl/_rels/workbook.xml.rels', content: wbRels },
    { name: 'xl/worksheets/sheet1.xml', content: sheet1 }
  ]);
}

function buildSampleTemplateXlsx() {
  return buildXlsxFromRows([
    ['Workstation ID', 'User Type', 'Ownership', 'Bay', 'Employee Name', 'Employee ID', 'Monitor 1', 'Monitor 2', 'Keyboard', 'Mouse', 'CPU/Laptop', 'Other', 'Additional Devices', 'Status', 'Notes'],
    ['WS-201', 'System User', 'Own', 'Floor 2 - Bay A', 'Karthik R', 'EMP-201', 'Dell P2422H (SN: DL-1001)', '-', 'Logitech K120', 'Logitech B100', 'HP ProDesk 400 (SN: HP-2001)', 'Jabra Evolve 20', 'Webcam: Logitech C270', 'Active', 'New workstation'],
    ['WS-202', 'Lab User', 'Rental', 'Floor 2 - Lab B', 'Unassigned', '-', 'HP E24 G4 (SN: HP-1002)', '-', 'Dell KB216', 'Dell MS116', 'Spare Desktop (SN: SP-2002)', '-', '', 'Vacant', 'Ready for lab onboarding']
  ]);
}

module.exports = {
  parseSpreadsheetBuffer,
  mapRowsToWorkstations,
  buildXlsxFromRows,
  buildSampleTemplateXlsx
};
