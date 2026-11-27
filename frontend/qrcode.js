/*!
 * Minimal Offline QR Code Generator (Pure JS, Zero Dependencies)
 * Supports Byte Mode, ECC Level L, Versions 1-20 (up to 858 bytes)
 */
(function (global) {
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  (function () {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  })();

  function gfMul(a, b) { return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]; }
  function polyMul(p, q) {
    const res = new Uint8Array(p.length + q.length - 1);
    for (let i = 0; i < p.length; i++)
      for (let j = 0; j < q.length; j++) res[i + j] ^= gfMul(p[i], q[j]);
    return res;
  }
  function rsGenerator(degree) {
    let g = new Uint8Array([1]);
    for (let i = 0; i < degree; i++) g = polyMul(g, new Uint8Array([1, EXP[i]]));
    return g;
  }
  function rsEncode(data, ecCount) {
    const gen = rsGenerator(ecCount);
    const res = new Uint8Array(data.length + ecCount);
    res.set(data);
    for (let i = 0; i < data.length; i++) {
      const factor = res[i];
      if (factor !== 0) {
        for (let j = 0; j < gen.length; j++) res[i + j] ^= gfMul(gen[j], factor);
      }
    }
    return res.slice(data.length);
  }

  const VERSIONS_L = [
    null,
    [1, 26, 7, 1, 19, 0, 0],
    [2, 44, 10, 1, 34, 0, 0],
    [3, 70, 15, 1, 55, 0, 0],
    [4, 100, 20, 1, 80, 0, 0],
    [5, 134, 26, 1, 108, 0, 0],
    [6, 172, 18, 2, 68, 0, 0],
    [7, 196, 20, 2, 78, 0, 0],
    [8, 242, 24, 2, 97, 0, 0],
    [9, 292, 30, 2, 116, 0, 0],
    [10, 346, 18, 2, 68, 2, 69],
    [11, 404, 20, 4, 81, 0, 0],
    [12, 466, 24, 2, 92, 2, 93],
    [13, 532, 26, 4, 107, 0, 0],
    [14, 581, 30, 3, 115, 1, 116],
    [15, 655, 22, 5, 87, 1, 88],
    [16, 733, 24, 5, 98, 1, 99],
    [17, 815, 28, 1, 107, 5, 108],
    [18, 901, 30, 5, 120, 1, 121],
    [19, 991, 28, 3, 113, 4, 114],
    [20, 1085, 28, 3, 107, 5, 108]
  ];
  const ALIGN_POS = [
    [], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
    [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
    [6, 30, 54], [6, 32, 58], [6, 34, 62],
    [6, 26, 46, 66], [6, 26, 48, 70], [6, 26, 50, 74],
    [6, 30, 54, 78], [6, 30, 56, 82], [6, 30, 58, 86], [6, 34, 62, 90]
  ];

  function getUTF8Bytes(str) { return Array.from(new TextEncoder().encode(str)); }
  function chooseVersion(byteLen) {
    for (let v = 1; v <= 20; v++) {
      const spec = VERSIONS_L[v];
      const totalData = spec[3] * spec[4] + spec[5] * spec[6];
      const neededBits = 4 + (v <= 9 ? 8 : 16) + byteLen * 8;
      if (neededBits <= totalData * 8) return v;
    }
    throw new Error("Data too long for QR code");
  }
  function buildDataCodewords(bytes, version) {
    const spec = VERSIONS_L[version];
    const totalData = spec[3] * spec[4] + spec[5] * spec[6];
    const bits = [];
    const pushBits = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1); };
    pushBits(0b0100, 4);
    pushBits(bytes.length, version <= 9 ? 8 : 16);
    for (const b of bytes) pushBits(b, 8);
    const maxBits = totalData * 8;
    for (let i = 0; i < Math.min(4, maxBits - bits.length); i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    const codewords = [];
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      codewords.push(b);
    }
    const pad = [0xec, 0x11];
    let p = 0;
    while (codewords.length < totalData) codewords.push(pad[p++ % 2]);

    const blocks = [], ecBlocks = [];
    let offset = 0;
    for (const [count, size] of [[spec[3], spec[4]], [spec[5], spec[6]]]) {
      for (let i = 0; i < count; i++) {
        const blk = new Uint8Array(codewords.slice(offset, offset + size));
        offset += size;
        blocks.push(blk);
        ecBlocks.push(rsEncode(blk, spec[2]));
      }
    }
    const finalCW = [];
    const maxLen = Math.max(...blocks.map(b => b.length));
    for (let i = 0; i < maxLen; i++) for (const b of blocks) if (i < b.length) finalCW.push(b[i]);
    for (let i = 0; i < spec[2]; i++) for (const eb of ecBlocks) finalCW.push(eb[i]);
    return finalCW;
  }

  function createMatrix(version) {
    const size = version * 4 + 17;
    const mat = Array.from({ length: size }, () => new Int8Array(size).fill(-1));
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));
    const setFunc = (r, c, val) => {
      if (r >= 0 && r < size && c >= 0 && c < size) { mat[r][c] = val ? 1 : 0; isFunc[r][c] = 1; }
    };
    const drawFinder = (r0, c0) => {
      for (let r = -1; r <= 7; r++)
        for (let c = -1; c <= 7; c++)
          setFunc(r0 + r, c0 + c, r >= 0 && r <= 6 && c >= 0 && c <= 6 &&
            (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4)));
    };
    drawFinder(0, 0); drawFinder(0, size - 7); drawFinder(size - 7, 0);
    for (const r0 of ALIGN_POS[version]) {
      for (const c0 of ALIGN_POS[version]) {
        if (isFunc[r0][c0]) continue;
        for (let r = -2; r <= 2; r++)
          for (let c = -2; c <= 2; c++) setFunc(r0 + r, c0 + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
      }
    }
    for (let i = 8; i < size - 8; i++) {
      if (!isFunc[6][i]) setFunc(6, i, i % 2 === 0);
      if (!isFunc[i][6]) setFunc(i, 6, i % 2 === 0);
    }
    for (let i = 0; i <= 8; i++) { if (!isFunc[8][i]) setFunc(8, i, 0); if (!isFunc[i][8]) setFunc(i, 8, 0); }
    for (let i = size - 8; i < size; i++) { setFunc(8, i, 0); setFunc(i, 8, 0); }
    setFunc(size - 8, 8, 1);
    if (version >= 7) {
      let rem = version;
      for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >> 11) * 0x1f25);
      const bits = (version << 12) | rem;
      for (let i = 0; i < 18; i++) {
        const bit = (bits >> i) & 1, a = size - 11 + (i % 3), b = Math.floor(i / 3);
        setFunc(a, b, bit); setFunc(b, a, bit);
      }
    }
    return { mat, isFunc, size };
  }

  function placeData(mat, isFunc, size, codewords) {
    const bits = [];
    for (const cw of codewords) for (let i = 7; i >= 0; i--) bits.push((cw >> i) & 1);
    let idx = 0, upward = true;
    for (let col = size - 1; col >= 1; col -= 2) {
      if (col === 6) col--;
      for (let i = 0; i < size; i++) {
        const row = upward ? size - 1 - i : i;
        for (let dx = 0; dx < 2; dx++) {
          const c = col - dx;
          if (!isFunc[row][c]) mat[row][c] = idx < bits.length ? bits[idx++] : 0;
        }
      }
      upward = !upward;
    }
  }

  function applyFormatInfo(mat, size, maskPattern) {
    const data = (0b01 << 3) | maskPattern;
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
    const bits = ((data << 10) | rem) ^ 0x5412;
    for (let i = 0; i <= 5; i++) mat[8][i] = (bits >> (14 - i)) & 1;
    mat[8][7] = (bits >> 8) & 1; mat[8][8] = (bits >> 7) & 1; mat[7][8] = (bits >> 6) & 1;
    for (let i = 9; i < 15; i++) mat[14 - i][8] = (bits >> (14 - i)) & 1;
    for (let i = 0; i < 8; i++) mat[8][size - 1 - i] = (bits >> i) & 1;
    for (let i = 0; i < 7; i++) mat[size - 1 - i][8] = (bits >> (14 - i)) & 1;
  }

  function maskCondition(maskPattern, r, c) {
    switch (maskPattern) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2 + (r * c) % 3) === 0;
      case 6: return (((r * c) % 2 + (r * c) % 3) % 2) === 0;
      case 7: return (((r + c) % 2 + (r * c) % 3) % 2) === 0;
      default: return false;
    }
  }

  function cloneMatrix(mat) {
    return mat.map(row => new Int8Array(row));
  }

  function scoreMatrix(mat) {
    const size = mat.length;
    let penalty = 0;

    // Rule 1: 5+ consecutive same-color modules in row or col
    for (let r = 0; r < size; r++) {
      let runColor = mat[r][0], runLen = 1;
      for (let c = 1; c < size; c++) {
        if (mat[r][c] === runColor) {
          runLen++;
        } else {
          if (runLen >= 5) penalty += 3 + (runLen - 5);
          runColor = mat[r][c];
          runLen = 1;
        }
      }
      if (runLen >= 5) penalty += 3 + (runLen - 5);
    }
    for (let c = 0; c < size; c++) {
      let runColor = mat[0][c], runLen = 1;
      for (let r = 1; r < size; r++) {
        if (mat[r][c] === runColor) {
          runLen++;
        } else {
          if (runLen >= 5) penalty += 3 + (runLen - 5);
          runColor = mat[r][c];
          runLen = 1;
        }
      }
      if (runLen >= 5) penalty += 3 + (runLen - 5);
    }

    // Rule 2: 2x2 blocks
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const v = mat[r][c];
        if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) penalty += 3;
      }
    }

    // Rule 3: Finder-like 1:1:3:1:1 patterns
    const pat1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
    const pat2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
    for (let r = 0; r < size; r++) {
      for (let c = 0; c <= size - 11; c++) {
        let m1 = true, m2 = true, m3 = true, m4 = true;
        for (let k = 0; k < 11; k++) {
          if (mat[r][c + k] !== pat1[k]) m1 = false;
          if (mat[r][c + k] !== pat2[k]) m2 = false;
          if (mat[c + k][r] !== pat1[k]) m3 = false;
          if (mat[c + k][r] !== pat2[k]) m4 = false;
        }
        if (m1 || m2) penalty += 40;
        if (m3 || m4) penalty += 40;
      }
    }

    // Rule 4: Dark ratio
    let dark = 0;
    for (let r = 0; r < size; r++)
      for (let c = 0; c < size; c++)
        if (mat[r][c] === 1) dark++;
    const pct = (dark * 100) / (size * size);
    penalty += Math.floor(Math.abs(pct - 50) / 5) * 10;

    return penalty;
  }

  function generateMatrix(text) {
    const bytes = getUTF8Bytes(text);
    const version = chooseVersion(bytes.length);
    const codewords = buildDataCodewords(bytes, version);
    const { mat: baseMat, isFunc, size } = createMatrix(version);
    placeData(baseMat, isFunc, size, codewords);

    let bestMat = null;
    let bestScore = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      const candidate = cloneMatrix(baseMat);
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (!isFunc[r][c] && maskCondition(mask, r, c)) candidate[r][c] ^= 1;
        }
      }
      applyFormatInfo(candidate, size, mask);
      const score = scoreMatrix(candidate);
      if (score < bestScore) {
        bestScore = score;
        bestMat = candidate;
      }
    }
    return bestMat;
  }

  function toSVG(text, pixelSize = 240) {
    const mat = generateMatrix(text);
    const size = mat.length, quiet = 4, total = size + quiet * 2;
    const scale = Math.max(3, Math.round(pixelSize / total));
    const renderSize = total * scale;
    let paths = "";
    for (let r = 0; r < size; r++) {
      let c = 0;
      while (c < size) {
        if (mat[r][c] === 1) {
          let run = 1;
          while (c + run < size && mat[r][c + run] === 1) run++;
          paths += `M${c + quiet},${r + quiet}h${run}v1h-${run}z`;
          c += run;
        } else {
          c++;
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${renderSize}" height="${renderSize}" style="max-width:100%;height:auto;display:block;" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${paths}" fill="#000000"/></svg>`;
  }

  global.OfflineQR = { generateMatrix, toSVG };
})(window);
