(() => {
  const CACHE_KEY = 'office_asset_cache_v2';
  const QUEUE_KEY = 'office_asset_sync_queue_v2';
  const TOKEN_KEY = 'office_asset_jwt_v2';
  const QR_BASE_KEY = 'office_asset_qr_base_v1';

  const initialWsParam = new URLSearchParams(window.location.search).get('ws');

  // Clear any legacy persistent login/asset cache from localStorage
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(CACHE_KEY);
  if (initialWsParam) {
    // Always require fresh login on every QR code scan
    sessionStorage.removeItem(TOKEN_KEY);
  }

  let workstations = [];
  let syncQueue = loadQueue();
  let token = initialWsParam ? '' : (sessionStorage.getItem(TOKEN_KEY) || '');
  let currentAdmin = decodeTokenAdmin(token);
  let serverOnline = navigator.onLine;
  let serverInfo = null;
  let activeQrWsId = null;
  let activeScanWsId = null;
  let excelImportState = { filename: '', fileBase64: '', previewData: null };

  function decodeTokenAdmin(jwtToken) {
    if (!jwtToken) return null;
    try {
      const parts = jwtToken.split('.');
      if (parts.length !== 3) return null;
      const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const json = decodeURIComponent(
        atob(base64)
          .split('')
          .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
          .join('')
      );
      const payload = JSON.parse(json);
      return payload?.username ? { id: payload.id, username: payload.username, role: payload.role } : null;
    } catch {
      return null;
    }
  }

  if ('serviceWorker' in navigator && window.isSecureContext) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  function saveCache(list) {
    workstations = list;
  }
  function loadQueue() {
    try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]'); } catch { return []; }
  }
  function saveQueue() {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(syncQueue));
    updateNetworkUI();
  }

  function authHeaders() {
    return {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    };
  }

  function showToast(msg) {
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.classList.add('show');
    setTimeout(() => t.classList.remove('show'), 2800);
  }

  function updateNetworkUI() {
    const pill = document.getElementById('networkPill');
    const syncPill = document.getElementById('syncPill');

    if (serverOnline) {
      const lanLabel = serverInfo?.lanUrl ? ` (${serverInfo.lanUrl})` : '';
      pill.textContent = `● Connected${lanLabel}`;
      pill.className = 'status-pill status-online';
    } else {
      pill.textContent = '● Offline Cache';
      pill.className = 'status-pill status-offline';
    }

    if (syncQueue.length > 0) {
      syncPill.classList.remove('hidden');
      syncPill.textContent = `${syncQueue.length} Pending Sync`;
    } else {
      syncPill.classList.add('hidden');
    }
  }

  function isLoggedIn() {
    return Boolean(token);
  }

  function isAdminRole() {
    return Boolean(token && currentAdmin?.role === 'admin');
  }

  function roleLabel(role) {
    if (role === 'lab_user') return 'Lab User';
    if (role === 'system_user') return 'System User';
    return 'Admin';
  }

  function getUserType(w) {
    const v = String(w?.userType || '').trim().toLowerCase();
    if (v === 'lab' || v === 'lab user' || v === 'lab_user' || v === 'labuser') return 'Lab User';
    return 'System User';
  }

  function userTypeBadgeClass(userType) {
    return userType === 'Lab User' ? 'badge-type-lab' : 'badge-type-sys';
  }

  function getOwnership(w) {
    const v = String(w?.ownership || '').trim().toLowerCase();
    if (v === 'rental' || v === 'rent' || v === 'rented' || v === 'lease' || v === 'leased') {
      return 'Rental';
    }
    return 'Own';
  }

  function ownershipBadgeClass(ownership) {
    return ownership === 'Rental' ? 'badge-rental' : 'badge-own';
  }

  function updateAdminUI() {
    const loggedIn = isLoggedIn();
    const isAdmin = isAdminRole();
    const authBtn = document.getElementById('adminAuthBtn');
    const manageUsersBtn = document.getElementById('manageUsersBtn');
    const passBtn = document.getElementById('changePassBtn');
    const allQrBtn = document.getElementById('allQrBtn');
    const adminToolbar = document.getElementById('adminToolbar');
    const restoreLabel = document.getElementById('restoreJsonLabel');
    const statMode = document.getElementById('statMode');

    if (loggedIn) {
      const label = roleLabel(currentAdmin?.role);
      authBtn.textContent = `Logout (${label})`;
      authBtn.className = 'btn btn-danger btn-sm';
      passBtn.classList.remove('hidden');
      manageUsersBtn.classList.toggle('hidden', !isAdmin);
      if (allQrBtn) allQrBtn.classList.remove('hidden');
      adminToolbar.classList.remove('hidden');
      if (restoreLabel) restoreLabel.classList.toggle('hidden', !isAdmin);
      statMode.textContent = currentAdmin?.username ? `${label}: ${currentAdmin.username}` : label;
      statMode.style.color = isAdmin ? '#16a34a' : '#2563eb';
    } else {
      authBtn.textContent = 'Login';
      authBtn.className = 'btn btn-primary btn-sm';
      passBtn.classList.add('hidden');
      manageUsersBtn.classList.add('hidden');
      if (allQrBtn) allQrBtn.classList.add('hidden');
      adminToolbar.classList.add('hidden');
      statMode.textContent = 'Login Required';
      statMode.style.color = '#64748b';
    }
  }

  async function fetchServerInfo() {
    try {
      const res = await fetch('/api/server-info');
      if (res.ok) {
        serverInfo = await res.json();
        updateNetworkUI();
      }
    } catch {
      // Fallback to window.location.origin
    }
  }

  async function fetchWorkstations() {
    if (!token) {
      workstations = [];
      updateNetworkUI();
      renderDashboard();
      return;
    }
    try {
      const res = await fetch('/api/workstations', { headers: authHeaders() });
      if (res.status === 401) {
        logoutAdmin('Session expired. Please login again.');
        return;
      }
      if (!res.ok) throw new Error();
      const data = await res.json();
      serverOnline = true;
      saveCache(data);
    } catch {
      serverOnline = false;
    }
    updateNetworkUI();
    renderDashboard();
  }

  async function flushSyncQueue() {
    if (!token || syncQueue.length === 0) return;
    try {
      const res = await fetch('/api/sync', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ operations: syncQueue })
      });
      if (res.status === 401) {
        logoutAdmin('Session expired. Please login again to sync.');
        return;
      }
      if (!res.ok) throw new Error();
      const data = await res.json();
      syncQueue = [];
      saveQueue();
      serverOnline = true;
      saveCache(data.workstations);
      renderDashboard();
      showToast(`Synced ${data.synced} offline change(s) to server!`);
    } catch {
      serverOnline = false;
      updateNetworkUI();
    }
  }

  function logoutAdmin(msg = 'Logged out') {
    token = '';
    currentAdmin = null;
    workstations = [];
    sessionStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(CACHE_KEY);
    updateAdminUI();
    renderDashboard();
    if (!document.getElementById('scanView').classList.contains('hidden') && activeScanWsId) {
      openScanView(activeScanWsId);
    }
    showToast(msg);
  }

  async function fetchCurrentAdmin() {
    if (!token) return;
    try {
      const res = await fetch('/api/auth/me', { headers: authHeaders() });
      if (res.status === 401) {
        logoutAdmin('Session expired. Please login again.');
        return;
      }
      if (res.ok) {
        const data = await res.json();
        if (data.admin) {
          currentAdmin = data.admin;
          updateAdminUI();
        }
      }
    } catch {
      // Offline - keep cached token info
    }
  }

  function badgeClass(status) {
    if (status === 'Active') return 'badge-active';
    if (status === 'Vacant') return 'badge-vacant';
    return 'badge-maint';
  }

  function formatDate(iso) {
    if (!iso) return '-';
    const d = new Date(iso);
    return isNaN(d.getTime()) ? iso : d.toLocaleString();
  }

  function getMonitor1(w) {
    return (w?.monitor1 ?? w?.monitor ?? '-').trim() || '-';
  }

  function getMonitor2(w) {
    return (w?.monitor2 ?? '-').trim() || '-';
  }

  function getCustomDevices(w) {
    if (!Array.isArray(w?.customDevices)) return [];
    return w.customDevices.filter((d) => d && String(d.name || '').trim() && String(d.detail || '').trim());
  }

  function renderDashboard() {
    const loggedIn = isLoggedIn();
    const isAdmin = isAdminRole();
    const grid = document.getElementById('wsGrid');

    if (!loggedIn) {
      document.getElementById('statTotal').textContent = '-';
      document.getElementById('statActive').textContent = '-';
      document.getElementById('statVacant').textContent = '-';
      grid.innerHTML = `
        <div class="stat-card" style="grid-column:1/-1;text-align:center;padding:42px 24px;">
          <h3 style="margin-bottom:8px;">Login Required</h3>
          <p style="color:var(--muted);margin-bottom:16px;">Please login as Admin, Lab User, or System User to view and manage workstation asset details.</p>
          <button type="button" class="btn btn-primary" onclick="document.getElementById('adminAuthBtn').click()">Login Now</button>
        </div>
      `;
      return;
    }

    const q = document.getElementById('searchInput').value.trim().toLowerCase();
    const ut = document.getElementById('userTypeFilter').value;
    const own = document.getElementById('ownershipFilter').value;
    const st = document.getElementById('statusFilter').value;

    document.getElementById('statTotal').textContent = workstations.length;
    document.getElementById('statActive').textContent = workstations.filter(w => w.status === 'Active').length;
    document.getElementById('statVacant').textContent = workstations.filter(w => w.status === 'Vacant').length;

    const filtered = workstations.filter(w => {
      const wsUserType = getUserType(w);
      const wsOwnership = getOwnership(w);
      const matchUserType = ut === 'ALL' || wsUserType === ut;
      const matchOwnership = own === 'ALL' || wsOwnership === own;
      const matchStatus = st === 'ALL' || w.status === st;
      const customHay = getCustomDevices(w).map(d => `${d.name} ${d.detail}`).join(' ');
      const hay = `${w.id} ${wsUserType} ${wsOwnership} ${w.bay} ${w.empName} ${w.empId} ${getMonitor1(w)} ${getMonitor2(w)} ${w.keyboard} ${w.mouse} ${w.system} ${w.other} ${customHay}`.toLowerCase();
      return matchUserType && matchOwnership && matchStatus && hay.includes(q);
    });

    if (filtered.length === 0) {
      grid.innerHTML = `<div class="stat-card" style="grid-column:1/-1;text-align:center;padding:36px;color:var(--muted);">No workstations found.</div>`;
      return;
    }

    grid.innerHTML = filtered.map(w => {
      const wsUserType = getUserType(w);
      const wsOwnership = getOwnership(w);
      const customRows = getCustomDevices(w)
        .map(d => `<div class="detail-row"><span class="detail-key">${escapeHtml(d.name)}</span><span class="detail-val">${escapeHtml(d.detail)}</span></div>`)
        .join('');
      return `
      <article class="ws-card">
        <div class="ws-header">
          <div>
            <div class="ws-id">${escapeHtml(w.id)}</div>
            <div class="ws-bay">${escapeHtml(w.bay)}</div>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:4px;justify-content:flex-end;">
            <span class="badge ${userTypeBadgeClass(wsUserType)}">${escapeHtml(wsUserType)}</span>
            <span class="badge ${ownershipBadgeClass(wsOwnership)}">${escapeHtml(wsOwnership)}</span>
            <span class="badge ${badgeClass(w.status)}">${escapeHtml(w.status)}</span>
          </div>
        </div>
        <div class="ws-details">
          <div class="detail-row"><span class="detail-key">Employee</span><span class="detail-val">${escapeHtml(w.empName)} (${escapeHtml(w.empId)})</span></div>
          <div class="detail-row"><span class="detail-key">Monitor 1</span><span class="detail-val">${escapeHtml(getMonitor1(w))}</span></div>
          <div class="detail-row"><span class="detail-key">Monitor 2</span><span class="detail-val">${escapeHtml(getMonitor2(w))}</span></div>
          <div class="detail-row"><span class="detail-key">Keyboard</span><span class="detail-val">${escapeHtml(w.keyboard)}</span></div>
          <div class="detail-row"><span class="detail-key">Mouse</span><span class="detail-val">${escapeHtml(w.mouse)}</span></div>
          <div class="detail-row"><span class="detail-key">CPU / Laptop</span><span class="detail-val">${escapeHtml(w.system)}</span></div>
          ${customRows}
        </div>
        <div class="ws-actions">
          <button class="btn btn-outline btn-sm" onclick="window._app.openQr('${escapeAttr(w.id)}')">QR Sticker</button>
          <button class="btn btn-outline btn-sm" onclick="window._app.openScanView('${escapeAttr(w.id)}')">Scan View</button>
          <button class="btn btn-primary btn-sm" onclick="window._app.openEdit('${escapeAttr(w.id)}')">Edit</button>
          ${isAdmin ? `
            <button class="btn btn-danger btn-sm" onclick="window._app.deleteWs('${escapeAttr(w.id)}')">Delete</button>
          ` : ''}
        </div>
      </article>
    `;
    }).join('');
  }

  function renderScanLoginGate(wsId) {
    const card = document.getElementById('scanCard');
    card.innerHTML = `
      <div class="scan-banner">
        <img src="./office-logo.jpg" alt="Sustainable Medical Billing" class="scan-logo" />
        <div style="font-size:0.78rem;opacity:0.85;letter-spacing:1px;">LOGIN REQUIRED</div>
        <h2 style="font-size:1.7rem;margin:4px 0;">${escapeHtml(wsId)}</h2>
        <div style="font-size:0.88rem;opacity:0.9;">Please sign in to view workstation details</div>
      </div>
      <div class="scan-body">
        <form id="scanLoginForm">
          <div class="form-group" style="margin-bottom:12px;">
            <label for="scanLoginUser">Username</label>
            <input id="scanLoginUser" class="input" type="text" required placeholder="admin / lab user / system user" autocomplete="username" />
          </div>
          <div class="form-group" style="margin-bottom:12px;">
            <label for="scanLoginPass">Password</label>
            <input id="scanLoginPass" class="input" type="password" required placeholder="••••••••" autocomplete="current-password" />
          </div>
          <div id="scanLoginErr" class="import-error hidden" style="margin-bottom:12px;"></div>
          <button type="submit" class="btn btn-primary" style="width:100%;justify-content:center;padding:10px;">
            Login &amp; View Workstation Details
          </button>
        </form>
      </div>
    `;

    document.getElementById('scanLoginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = document.getElementById('scanLoginErr');
      errEl.classList.add('hidden');
      const username = document.getElementById('scanLoginUser').value.trim();
      const password = document.getElementById('scanLoginPass').value;
      const result = await performLogin(username, password);
      if (!result.ok) {
        errEl.textContent = result.error;
        errEl.classList.remove('hidden');
        return;
      }
      await openScanView(wsId);
    });
  }

  async function openScanView(wsId) {
    activeScanWsId = wsId;
    document.getElementById('dashboardView').classList.add('hidden');
    document.getElementById('scanView').classList.remove('hidden');
    const card = document.getElementById('scanCard');

    if (!token) {
      renderScanLoginGate(wsId);
      return;
    }

    let ws = null;
    try {
      const res = await fetch(`/api/workstations/${encodeURIComponent(wsId)}`, {
        headers: authHeaders()
      });
      if (res.status === 401) {
        logoutAdmin('Please login to view workstation details.');
        return;
      }
      if (res.ok) {
        ws = await res.json();
        serverOnline = true;
        updateNetworkUI();
      }
    } catch {
      serverOnline = false;
      updateNetworkUI();
    }

    if (!ws) {
      ws = workstations.find(w => w.id.toLowerCase() === wsId.toLowerCase());
    }

    if (!ws) {
      card.innerHTML = `
        <div class="scan-banner"><h2>Workstation Not Found</h2><p>${escapeHtml(wsId)}</p></div>
        <div class="scan-body" style="text-align:center;color:var(--muted);">No asset record found for this QR code.</div>
      `;
      return;
    }

    const customScanRows = getCustomDevices(ws)
      .map(d => `<div class="scan-item"><span class="detail-key">${escapeHtml(d.name)}</span><span class="detail-val">${escapeHtml(d.detail)}</span></div>`)
      .join('');

    card.innerHTML = `
      <div class="scan-banner">
        <img src="./office-logo.jpg" alt="Sustainable Medical Billing" class="scan-logo" />
        <div style="font-size:0.78rem;opacity:0.85;letter-spacing:1px;">WORKSTATION ASSET DETAILS</div>
        <h2 style="font-size:1.8rem;margin:4px 0;">${escapeHtml(ws.id)}</h2>
        <div style="font-size:0.9rem;opacity:0.9;">${escapeHtml(getUserType(ws))} • ${escapeHtml(getOwnership(ws))} • ${escapeHtml(ws.bay)} • ${escapeHtml(ws.status)}</div>
      </div>
      <div class="scan-body">
        <div class="scan-item"><span class="detail-key">User Type</span><span class="detail-val">${escapeHtml(getUserType(ws))}</span></div>
        <div class="scan-item"><span class="detail-key">Ownership</span><span class="detail-val">${escapeHtml(getOwnership(ws))}</span></div>
        <div class="scan-item"><span class="detail-key">Employee Name</span><span class="detail-val">${escapeHtml(ws.empName)}</span></div>
        <div class="scan-item"><span class="detail-key">Employee ID</span><span class="detail-val">${escapeHtml(ws.empId)}</span></div>
        <div class="scan-item"><span class="detail-key">Monitor 1</span><span class="detail-val">${escapeHtml(getMonitor1(ws))}</span></div>
        <div class="scan-item"><span class="detail-key">Monitor 2</span><span class="detail-val">${escapeHtml(getMonitor2(ws))}</span></div>
        <div class="scan-item"><span class="detail-key">Keyboard</span><span class="detail-val">${escapeHtml(ws.keyboard)}</span></div>
        <div class="scan-item"><span class="detail-key">Mouse</span><span class="detail-val">${escapeHtml(ws.mouse)}</span></div>
        <div class="scan-item"><span class="detail-key">CPU / Laptop</span><span class="detail-val">${escapeHtml(ws.system)}</span></div>
        <div class="scan-item"><span class="detail-key">Other Assets</span><span class="detail-val">${escapeHtml(ws.other || '-')}</span></div>
        ${customScanRows}
        <div class="scan-item"><span class="detail-key">Notes</span><span class="detail-val">${escapeHtml(ws.notes || '-')}</span></div>
        <div class="scan-item"><span class="detail-key">Last Updated</span><span class="detail-val">${escapeHtml(formatDate(ws.updatedAt))}</span></div>
      </div>
    `;
  }

  function closeScanView() {
    activeScanWsId = null;
    document.getElementById('scanView').classList.add('hidden');
    document.getElementById('dashboardView').classList.remove('hidden');
    if (window.location.search.includes('ws=')) {
      window.history.replaceState({}, '', window.location.origin + window.location.pathname);
    }
  }

  function isLocalhostHost(hostname) {
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
  }

  function safeHostname(urlStr) {
    try { return new URL(urlStr).hostname; } catch { return ''; }
  }

  function getAutoQrBaseUrl() {
    if (serverInfo?.publicUrl) return serverInfo.publicUrl;
    if (serverInfo?.permanentUrl) return serverInfo.permanentUrl;
    const host = window.location.hostname;
    const candidates = serverInfo?.candidates || [];
    const isAnyCandidate = candidates.some((c) => c.address === host);
    const isRealLan = candidates.some((c) => !c.isVirtual && c.address === host);
    if (isRealLan) return window.location.origin;
    if (!isLocalhostHost(host) && !isAnyCandidate && !host.endsWith('.local')) {
      return window.location.origin;
    }
    return serverInfo?.lanUrl || window.location.origin;
  }

  function isPrivateIpHost(host) {
    return /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(host || '');
  }

  function getQrBaseUrl() {
    const custom = (localStorage.getItem(QR_BASE_KEY) || '').trim().replace(/\/+$/, '');
    if (custom && serverInfo) {
      const customHost = safeHostname(custom);
      if (isPrivateIpHost(customHost) && !getRealLanCandidates().some((c) => c.address === customHost)) {
        localStorage.removeItem(QR_BASE_KEY);
        return getAutoQrBaseUrl();
      }
    }
    return custom || getAutoQrBaseUrl();
  }

  function getRealLanCandidates() {
    return (serverInfo?.candidates || []).filter((c) => !c.isVirtual);
  }

  function detectPreset(url) {
    if (!url) return getRealLanCandidates()[0] ? `lan:${getRealLanCandidates()[0].url}` : 'custom';
    const matchedLan = getRealLanCandidates().find((c) => c.url === url);
    if (matchedLan) return `lan:${matchedLan.url}`;
    if (serverInfo?.mdnsUrl && url === serverInfo.mdnsUrl) return 'mdns';
    return 'custom';
  }

  function buildQrUrl(wsId) {
    return `${getQrBaseUrl()}/?ws=${encodeURIComponent(wsId)}`;
  }

  function syncQrBaseControls() {
    const base = getQrBaseUrl();
    const preset = detectPreset(base);
    const isSavedOnServer = Boolean(serverInfo?.permanentUrl && serverInfo.permanentUrl === base);
    const isAdmin = isAdminRole();
    const lanList = getRealLanCandidates();
    let hintText = '';

    if (preset.startsWith('lan:')) {
      hintText = `Office Network IP (${base}): works across all routed office segments (e.g. 192.168.5.x ↔ 192.168.55.x) when office router & firewall allow cross-wing traffic.`;
    } else if (preset === 'mdns') {
      hintText = `Hostname (${base}): note that many Android phones or corporate Wi-Fi routers block .local mDNS or hit virtual adapters.`;
    } else if (isLocalhostHost(safeHostname(base))) {
      hintText = 'Warning: localhost only works on this PC. Choose an Office Network IP or Permanent Public URL.';
    } else {
      hintText = `Permanent Public/Custom URL (${base}): works permanently across ANY Wi-Fi and 4G/5G mobile data.`;
    }
    if (isSavedOnServer) hintText = 'Saved as Permanent QR on server. ' + hintText;

    const optionsHtml = [
      ...lanList.map((c) => `<option value="lan:${escapeHtml(c.url)}">Office IP (${escapeHtml(c.address)}) — ${escapeHtml(c.name)}</option>`),
      ...(lanList.length === 0 && serverInfo?.lanUrl ? [`<option value="lan:${escapeHtml(serverInfo.lanUrl)}">Office IP (${escapeHtml(serverInfo.lanUrl)})</option>`] : []),
      `<option value="mdns">Hostname (.local) — ${escapeHtml(serverInfo?.mdnsUrl || 'local mDNS')}</option>`,
      `<option value="custom">Custom / Permanent Cloud URL</option>`
    ].join('');

    for (const [selId, inputId, saveId, hintId] of [
      ['qrPresetSelect', 'qrBaseUrlInput', 'qrSavePermBtn', 'qrBaseHint'],
      ['allQrPresetSelect', 'allQrBaseUrlInput', 'allQrSavePermBtn', 'allQrBaseHint']
    ]) {
      const sel = document.getElementById(selId);
      const inp = document.getElementById(inputId);
      const saveBtn = document.getElementById(saveId);
      const hint = document.getElementById(hintId);
      if (sel) {
        sel.innerHTML = optionsHtml;
        sel.value = preset;
      }
      if (inp) inp.value = base;
      if (saveBtn) saveBtn.classList.toggle('hidden', !isAdmin);
      if (hint) hint.textContent = hintText;
    }
  }

  function renderSingleQr(wsId) {
    const ws = workstations.find(w => w.id === wsId);
    if (!ws) return;
    activeQrWsId = ws.id;
    const url = buildQrUrl(ws.id);
    document.getElementById('stickerWsId').textContent = ws.id;
    document.getElementById('stickerBay').textContent = ws.bay;
    document.getElementById('stickerUrl').textContent = url;
    document.getElementById('stickerQrBox').innerHTML = window.OfflineQR.toSVG(url, 220);
  }

  function renderAllQrs() {
    const grid = document.getElementById('allQrGrid');
    if (!grid) return;
    if (workstations.length === 0) {
      grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;color:var(--muted);padding:24px;">No workstations available.</div>`;
      return;
    }
    grid.innerHTML = workstations.map(ws => {
      const url = buildQrUrl(ws.id);
      return `
        <div class="sticker-preview">
          <img src="./office-logo.jpg" alt="Sustainable Medical Billing" class="sticker-logo" />
          <div class="sticker-title">IT ASSET WORKSTATION</div>
          <div class="sticker-ws">${escapeHtml(ws.id)}</div>
          <div class="sticker-qr">${window.OfflineQR.toSVG(url, 190)}</div>
          <div class="sticker-sub sticker-bay">${escapeHtml(ws.bay)}</div>
          <div class="sticker-emp">${escapeHtml(ws.empName)}</div>
          <div class="sticker-url">${escapeHtml(url)}</div>
        </div>
      `;
    }).join('');
  }

  async function openQr(wsId) {
    renderSingleQr(wsId);
    syncQrBaseControls();
    openModal('qrModal');
    await fetchServerInfo();
    if (document.getElementById('qrModal').classList.contains('open')) {
      renderSingleQr(wsId);
      syncQrBaseControls();
    }
  }

  async function openAllQrs() {
    renderAllQrs();
    syncQrBaseControls();
    openModal('allQrModal');
    await fetchServerInfo();
    if (document.getElementById('allQrModal').classList.contains('open')) {
      renderAllQrs();
      syncQrBaseControls();
    }
  }

  function addCustomDeviceRow(name = '', detail = '') {
    const list = document.getElementById('customDevicesList');
    if (!list) return;
    const row = document.createElement('div');
    row.className = 'custom-device-row';
    row.innerHTML = `
      <input class="input custom-dev-name" type="text" placeholder="Device Name (e.g. Webcam)" value="${escapeHtml(name)}" />
      <input class="input custom-dev-detail" type="text" placeholder="Model / Serial / Details" value="${escapeHtml(detail)}" />
      <button type="button" class="btn btn-danger btn-sm" title="Remove device">&times;</button>
    `;
    row.querySelector('button').addEventListener('click', () => row.remove());
    list.appendChild(row);
  }

  function renderCustomDeviceRows(devices = []) {
    const list = document.getElementById('customDevicesList');
    if (!list) return;
    list.innerHTML = '';
    for (const d of devices) {
      addCustomDeviceRow(d.name || '', d.detail || '');
    }
  }

  function collectCustomDevices() {
    const rows = document.querySelectorAll('#customDevicesList .custom-device-row');
    const result = [];
    rows.forEach((row) => {
      const name = row.querySelector('.custom-dev-name')?.value.trim() || '';
      const detail = row.querySelector('.custom-dev-detail')?.value.trim() || '';
      if (name && detail) result.push({ name, detail });
    });
    return result;
  }

  function openEdit(wsId) {
    if (!token) return showToast('Login required!');
    const ws = workstations.find(w => w.id === wsId);
    if (!ws) return;
    document.getElementById('wsModalTitle').textContent = `Edit ${ws.id}`;
    document.getElementById('editOriginalId').value = ws.id;
    document.getElementById('fWsId').value = ws.id;
    document.getElementById('fUserType').value = getUserType(ws);
    document.getElementById('fOwnership').value = getOwnership(ws);
    document.getElementById('fBay').value = ws.bay;
    document.getElementById('fEmpName').value = ws.empName;
    document.getElementById('fEmpId').value = ws.empId;
    document.getElementById('fMonitor1').value = getMonitor1(ws);
    document.getElementById('fMonitor2').value = getMonitor2(ws);
    document.getElementById('fKeyboard').value = ws.keyboard;
    document.getElementById('fMouse').value = ws.mouse;
    document.getElementById('fSystem').value = ws.system;
    document.getElementById('fOther').value = ws.other;
    document.getElementById('fStatus').value = ws.status;
    document.getElementById('fNotes').value = ws.notes;
    syncAllBrandPickers();
    renderCustomDeviceRows(getCustomDevices(ws));
    openModal('wsModal');
  }

  async function deleteWs(wsId) {
    if (!token) return showToast('Admin login required!');
    if (!confirm(`Delete workstation ${wsId}?`)) return;

    try {
      const res = await fetch(`/api/workstations/${encodeURIComponent(wsId)}`, {
        method: 'DELETE',
        headers: authHeaders()
      });
      if (res.status === 401) return logoutAdmin('Session expired. Please login again.');
      if (!res.ok) throw new Error();
      serverOnline = true;
      saveCache(workstations.filter(w => w.id !== wsId));
      renderDashboard();
      showToast(`Deleted ${wsId}`);
    } catch {
      serverOnline = false;
      saveCache(workstations.filter(w => w.id !== wsId));
      syncQueue.push({ type: 'DELETE', id: wsId });
      saveQueue();
      renderDashboard();
      showToast(`Deleted ${wsId} offline (queued for sync)`);
    }
  }

  function openModal(id) { document.getElementById(id).classList.add('open'); }
  function closeModal(id) { document.getElementById(id).classList.remove('open'); }
  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, m => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[m]));
  }
  function escapeAttr(s) { return String(s ?? '').replace(/'/g, "\\'"); }

  function applyBaseUrlChange(rawValue) {
    const cleaned = String(rawValue || '').trim().replace(/\/+$/, '');
    if (!cleaned) {
      localStorage.removeItem(QR_BASE_KEY);
    } else {
      try {
        const parsed = new URL(cleaned);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
        localStorage.setItem(QR_BASE_KEY, parsed.origin);
      } catch {
        return;
      }
    }
    if (activeQrWsId && document.getElementById('qrModal').classList.contains('open')) {
      renderSingleQr(activeQrWsId);
    }
    if (document.getElementById('allQrModal').classList.contains('open')) {
      renderAllQrs();
    }
    syncQrBaseControls();
  }

  function applyPresetChange(preset) {
    if (preset.startsWith('lan:')) {
      applyBaseUrlChange(preset.slice(4));
    } else if (preset === 'mdns' && serverInfo?.mdnsUrl) {
      applyBaseUrlChange(serverInfo.mdnsUrl);
    } else if (preset === 'custom') {
      const inp = document.getElementById('qrModal').classList.contains('open')
        ? document.getElementById('qrBaseUrlInput')
        : document.getElementById('allQrBaseUrlInput');
      if (inp) inp.focus();
    }
  }

  async function savePermanentUrlToServer(urlValue) {
    if (!token) return showToast('Admin login required to save permanent URL!');
    const cleaned = String(urlValue || '').trim().replace(/\/+$/, '');
    try {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: authHeaders(),
        body: JSON.stringify({ permanentUrl: cleaned })
      });
      const data = await res.json();
      if (res.status === 401) return logoutAdmin('Session expired. Please login again.');
      if (!res.ok) return showToast(data.error || 'Failed to save permanent URL');
      localStorage.removeItem(QR_BASE_KEY);
      await fetchServerInfo();
      if (activeQrWsId && document.getElementById('qrModal').classList.contains('open')) {
        renderSingleQr(activeQrWsId);
      }
      if (document.getElementById('allQrModal').classList.contains('open')) {
        renderAllQrs();
      }
      syncQrBaseControls();
      showToast(data.permanentUrl ? `Saved Permanent QR URL: ${data.permanentUrl}` : 'Reset to auto Permanent Hostname');
    } catch {
      showToast('Server unreachable');
    }
  }

  // Event Listeners
  document.querySelectorAll('[data-close]').forEach(btn => {
    btn.addEventListener('click', () => closeModal(btn.dataset.close));
  });
  document.getElementById('searchInput').addEventListener('input', renderDashboard);
  document.getElementById('userTypeFilter').addEventListener('change', renderDashboard);
  document.getElementById('ownershipFilter').addEventListener('change', renderDashboard);
  document.getElementById('statusFilter').addEventListener('change', renderDashboard);
  document.getElementById('backToDashBtn').addEventListener('click', closeScanView);
  document.getElementById('allQrBtn').addEventListener('click', openAllQrs);
  document.getElementById('qrPresetSelect').addEventListener('change', (e) => applyPresetChange(e.target.value));
  document.getElementById('allQrPresetSelect').addEventListener('change', (e) => applyPresetChange(e.target.value));
  document.getElementById('qrBaseUrlInput').addEventListener('change', (e) => applyBaseUrlChange(e.target.value));
  document.getElementById('allQrBaseUrlInput').addEventListener('change', (e) => applyBaseUrlChange(e.target.value));
  document.getElementById('qrSavePermBtn').addEventListener('click', () => {
    savePermanentUrlToServer(document.getElementById('qrBaseUrlInput').value);
  });
  document.getElementById('allQrSavePermBtn').addEventListener('click', () => {
    savePermanentUrlToServer(document.getElementById('allQrBaseUrlInput').value);
  });
  document.getElementById('qrBaseResetBtn').addEventListener('click', () => {
    applyBaseUrlChange('');
    showToast('QR URL reset to default Permanent Hostname');
  });
  document.getElementById('allQrBaseResetBtn').addEventListener('click', () => {
    applyBaseUrlChange('');
    showToast('QR URL reset to default Permanent Hostname');
  });
  document.getElementById('printStickerBtn').addEventListener('click', () => {
    document.body.classList.remove('printing-all');
    window.print();
  });
  document.getElementById('printAllStickersBtn').addEventListener('click', () => {
    document.body.classList.add('printing-all');
    window.print();
  });
  window.addEventListener('afterprint', () => document.body.classList.remove('printing-all'));
  document.getElementById('syncPill').addEventListener('click', flushSyncQueue);

  window.addEventListener('online', async () => {
    serverOnline = true;
    updateNetworkUI();
    await fetchServerInfo();
    await flushSyncQueue();
    await fetchWorkstations();
  });
  window.addEventListener('offline', () => {
    serverOnline = false;
    updateNetworkUI();
  });

  document.getElementById('adminAuthBtn').addEventListener('click', () => {
    if (token) logoutAdmin();
    else {
      document.getElementById('loginForm').reset();
      openModal('loginModal');
    }
  });

  async function loadUsersList() {
    if (!isAdminRole()) return;
    const tbody = document.getElementById('usersTableBody');
    tbody.innerHTML = '<tr><td colspan="4" style="text-align:center;color:var(--muted);">Loading...</td></tr>';
    try {
      const res = await fetch('/api/users', { headers: authHeaders() });
      const data = await res.json();
      if (res.status === 401) return logoutAdmin('Session expired. Please login again.');
      if (!res.ok) {
        tbody.innerHTML = `<tr><td colspan="4" style="color:var(--danger);">${escapeHtml(data.error || 'Failed to load users')}</td></tr>`;
        return;
      }
      tbody.innerHTML = data
        .map(
          (u) => `
          <tr>
            <td><strong>${escapeHtml(u.username)}</strong></td>
            <td><span class="badge ${u.role === 'lab_user' ? 'badge-type-lab' : u.role === 'system_user' ? 'badge-type-sys' : 'badge-active'}">${escapeHtml(roleLabel(u.role))}</span></td>
            <td>${escapeHtml(formatDate(u.createdAt))}</td>
            <td style="text-align:right;">
              ${u.id === currentAdmin?.id
                ? '<span style="font-size:0.75rem;color:var(--muted);">Current</span>'
                : `<button class="btn btn-danger btn-sm" onclick="window._app.deleteUser(${Number(u.id)}, '${escapeAttr(u.username)}')">Delete</button>`}
            </td>
          </tr>`
        )
        .join('');
    } catch {
      tbody.innerHTML = '<tr><td colspan="4" style="color:var(--danger);">Server unreachable</td></tr>';
    }
  }

  async function deleteUser(userId, username) {
    if (!isAdminRole()) return;
    if (!confirm(`Delete user "${username}"?`)) return;
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(userId)}`, {
        method: 'DELETE',
        headers: authHeaders()
      });
      const data = await res.json();
      if (!res.ok) return showToast(data.error || 'Delete failed');
      showToast(`Deleted user ${username}`);
      loadUsersList();
    } catch {
      showToast('Server unreachable');
    }
  }

  document.getElementById('manageUsersBtn').addEventListener('click', () => {
    if (!isAdminRole()) return showToast('Admin access required!');
    document.getElementById('createUserForm').reset();
    openModal('usersModal');
    loadUsersList();
  });

  document.getElementById('createUserForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!isAdminRole()) return;
    const username = document.getElementById('uUsername').value.trim();
    const password = document.getElementById('uPassword').value;
    const role = document.getElementById('uRole').value;
    try {
      const res = await fetch('/api/users', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ username, password, role })
      });
      const data = await res.json();
      if (!res.ok) return showToast(data.error || 'Failed to create user');
      document.getElementById('createUserForm').reset();
      showToast(`Created ${roleLabel(data.role)}: ${data.username}`);
      loadUsersList();
    } catch {
      showToast('Server unreachable');
    }
  });

  document.getElementById('changePassBtn').addEventListener('click', () => {
    document.getElementById('passForm').reset();
    document.getElementById('newUsername').value = currentAdmin?.username || '';
    openModal('passModal');
  });

  async function performLogin(username, password) {
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });
      const data = await res.json();
      if (!res.ok) return { ok: false, error: data.error || 'Login failed' };
      token = data.token;
      currentAdmin = data.admin || decodeTokenAdmin(token);
      sessionStorage.setItem(TOKEN_KEY, token);
      updateAdminUI();
      await fetchWorkstations();
      showToast(`${roleLabel(currentAdmin?.role)} Login Successful!`);
      flushSyncQueue();
      return { ok: true };
    } catch {
      return { ok: false, error: 'Cannot reach server to login. Check connection.' };
    }
  }

  document.getElementById('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = document.getElementById('loginUser').value.trim();
    const password = document.getElementById('loginPass').value;
    const result = await performLogin(username, password);
    if (!result.ok) return showToast(result.error);
    closeModal('loginModal');
    if (!document.getElementById('scanView').classList.contains('hidden') && activeScanWsId) {
      openScanView(activeScanWsId);
    }
  });

  document.getElementById('passForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const newUsername = document.getElementById('newUsername').value.trim();
    const currentPassword = document.getElementById('curPass').value;
    const newPassword = document.getElementById('newPass').value;
    if (newUsername.length < 2) {
      return showToast('Admin name must be at least 2 characters');
    }
    if (newPassword && newPassword.length < 6) {
      return showToast('New password must be at least 6 characters');
    }
    try {
      const res = await fetch('/api/auth/profile', {
        method: 'PUT',
        headers: authHeaders(),
        body: JSON.stringify({ currentPassword, newUsername, newPassword })
      });
      const data = await res.json();
      if (res.status === 401 && data.error && /session|token|not found/i.test(data.error)) {
        return logoutAdmin('Session expired. Please login again.');
      }
      if (!res.ok) return showToast(data.error || 'Update failed');
      if (data.token) {
        token = data.token;
        sessionStorage.setItem(TOKEN_KEY, token);
      }
      currentAdmin = data.admin || decodeTokenAdmin(token);
      closeModal('passModal');
      updateAdminUI();
      showToast(newPassword ? 'Admin name & password updated!' : 'Admin name updated!');
    } catch {
      showToast('Server unreachable');
    }
  });

  function syncBrandPicker(inputId) {
    const picker = document.querySelector(`.brand-picker[data-target="${inputId}"]`);
    const input = document.getElementById(inputId);
    if (!picker || !input) return;
    const raw = input.value.trim().toLowerCase();
    if (!raw) {
      picker.value = '';
      return;
    }
    const opts = Array.from(picker.options)
      .map((o) => o.value)
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
    const matched = opts.find((opt) => {
      const o = opt.toLowerCase();
      return raw === o || raw.startsWith(o + ' ') || raw.startsWith(o + '(');
    });
    picker.value = matched || '';
  }

  function syncAllBrandPickers() {
    document.querySelectorAll('.brand-picker').forEach((picker) => {
      syncBrandPicker(picker.dataset.target);
    });
  }

  document.querySelectorAll('.brand-picker').forEach((picker) => {
    const targetId = picker.dataset.target;
    const input = document.getElementById(targetId);
    picker.addEventListener('change', () => {
      if (!input) return;
      const val = picker.value;
      if (val) {
        input.value = val;
        if (val !== '-') input.focus();
      }
    });
    if (input) {
      input.addEventListener('input', () => syncBrandPicker(targetId));
    }
  });

  document.getElementById('addCustomDeviceBtn').addEventListener('click', () => {
    if (!token) return showToast('Login required!');
    addCustomDeviceRow();
  });

  document.getElementById('addWsBtn').addEventListener('click', () => {
    if (!token) return showToast('Login required!');
    document.getElementById('wsModalTitle').textContent = 'Add New Workstation';
    document.getElementById('editOriginalId').value = '';
    document.getElementById('wsForm').reset();
    document.getElementById('fUserType').value =
      currentAdmin?.role === 'lab_user' ? 'Lab User' : 'System User';
    document.getElementById('fOwnership').value = 'Own';
    syncAllBrandPickers();
    renderCustomDeviceRows([]);
    openModal('wsModal');
  });

  document.getElementById('wsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!token) return;
    const origId = document.getElementById('editOriginalId').value;
    const record = {
      id: document.getElementById('fWsId').value.trim().toUpperCase(),
      userType: document.getElementById('fUserType').value,
      ownership: document.getElementById('fOwnership').value,
      bay: document.getElementById('fBay').value.trim(),
      empName: document.getElementById('fEmpName').value.trim() || 'Unassigned',
      empId: document.getElementById('fEmpId').value.trim() || '-',
      monitor1: document.getElementById('fMonitor1').value.trim() || '-',
      monitor2: document.getElementById('fMonitor2').value.trim() || '-',
      keyboard: document.getElementById('fKeyboard').value.trim() || '-',
      mouse: document.getElementById('fMouse').value.trim() || '-',
      system: document.getElementById('fSystem').value.trim() || '-',
      other: document.getElementById('fOther').value.trim() || '-',
      customDevices: collectCustomDevices(),
      status: document.getElementById('fStatus').value,
      notes: document.getElementById('fNotes').value.trim(),
      updatedAt: new Date().toISOString()
    };

    try {
      const url = origId ? `/api/workstations/${encodeURIComponent(origId)}` : '/api/workstations';
      const method = origId ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        headers: authHeaders(),
        body: JSON.stringify(record)
      });
      const data = await res.json();
      if (res.status === 401) return logoutAdmin('Session expired. Please login again.');
      if (!res.ok) return showToast(data.error || 'Save failed');

      serverOnline = true;
      closeModal('wsModal');
      await fetchWorkstations();
      showToast(origId ? `Updated ${record.id}` : `Added ${record.id}`);
    } catch {
      serverOnline = false;
      const list = [...workstations];
      const idx = list.findIndex(w => w.id === (origId || record.id));
      if (idx !== -1) list[idx] = record;
      else list.unshift(record);
      saveCache(list);
      syncQueue.push({ type: 'UPSERT', originalId: origId || record.id, record });
      saveQueue();
      closeModal('wsModal');
      renderDashboard();
      showToast(`Saved ${record.id} offline (queued for sync)`);
    }
  });

  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function resetExcelImportModal() {
    excelImportState = { filename: '', fileBase64: '', previewData: null };
    document.getElementById('excelFileInput').value = '';
    document.getElementById('importFileName').textContent = '';
    const modeSel = document.getElementById('importModeSelect');
    modeSel.value = 'merge';
    const replaceOpt = modeSel.querySelector('option[value="replace"]');
    if (replaceOpt) replaceOpt.hidden = !isAdminRole();
    document.getElementById('importErrorBox').classList.add('hidden');
    document.getElementById('excelPreviewBox').classList.add('hidden');
    document.getElementById('confirmImportBtn').disabled = true;
  }

  async function requestExcelPreview() {
    if (!excelImportState.fileBase64) return;
    const errBox = document.getElementById('importErrorBox');
    const prevBox = document.getElementById('excelPreviewBox');
    const confirmBtn = document.getElementById('confirmImportBtn');
    const mode = document.getElementById('importModeSelect').value;

    errBox.classList.add('hidden');
    prevBox.classList.add('hidden');
    confirmBtn.disabled = true;

    try {
      const res = await fetch('/api/import/excel', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          filename: excelImportState.filename,
          fileBase64: excelImportState.fileBase64,
          mode,
          dryRun: true
        })
      });
      const data = await res.json();
      if (res.status === 401) return logoutAdmin('Session expired. Please login again.');
      if (!res.ok) {
        errBox.textContent = data.error || 'Failed to read spreadsheet';
        errBox.classList.remove('hidden');
        return;
      }

      excelImportState.previewData = data;
      const { stats, mappedFields, extraColumns, preview, skippedRows } = data;
      document.getElementById('importStatsSummary').innerHTML = `
        <span>Ready to import: <strong>${stats.totalParsed}</strong> workstation(s)</span>
        <span>• New: <strong>${stats.added}</strong></span>
        <span>• Updated: <strong>${stats.updated}</strong></span>
        ${stats.skipped ? `<span>• Skipped: <strong>${stats.skipped}</strong></span>` : ''}
      `;

      const extraHint = extraColumns.length
        ? ` | Extra columns → Additional Devices: ${extraColumns.join(', ')}`
        : '';
      document.getElementById('importColumnsHint').textContent =
        `Mapped: ${mappedFields.join(', ')}${extraHint}`;

      document.getElementById('importPreviewBody').innerHTML = preview
        .map(
          (w) => `
          <tr>
            <td><strong>${escapeHtml(w.id)}</strong></td>
            <td>${escapeHtml(getUserType(w))}</td>
            <td>${escapeHtml(getOwnership(w))}</td>
            <td>${escapeHtml(w.bay)}</td>
            <td>${escapeHtml(w.empName)}</td>
            <td>${escapeHtml(getMonitor1(w))}</td>
            <td>${escapeHtml(w.system)}</td>
            <td>${escapeHtml(w.status)}</td>
          </tr>`
        )
        .join('') +
        (stats.totalParsed > preview.length
          ? `<tr><td colspan="8" style="text-align:center;color:var(--muted);">...and ${stats.totalParsed - preview.length} more row(s)</td></tr>`
          : '');

      const skippedEl = document.getElementById('importSkippedNote');
      if (skippedRows.length > 0) {
        skippedEl.textContent = `Skipped rows: ${skippedRows.map((s) => `Row ${s.row} (${s.reason})`).join(', ')}`;
      } else {
        skippedEl.textContent = '';
      }

      prevBox.classList.remove('hidden');
      confirmBtn.disabled = false;
    } catch {
      errBox.textContent = 'Cannot reach server to parse spreadsheet. Check connection.';
      errBox.classList.remove('hidden');
    }
  }

  function handleExcelFileSelection(file) {
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      return showToast('File is too large (max 10 MB)');
    }
    document.getElementById('importFileName').textContent = `Selected: ${file.name}`;
    const reader = new FileReader();
    reader.onload = () => {
      excelImportState.filename = file.name;
      excelImportState.fileBase64 = arrayBufferToBase64(reader.result);
      requestExcelPreview();
    };
    reader.readAsArrayBuffer(file);
  }

  document.getElementById('importExcelBtn').addEventListener('click', () => {
    if (!token) return showToast('Admin login required!');
    resetExcelImportModal();
    openModal('importExcelModal');
  });

  document.getElementById('excelFileInput').addEventListener('change', (e) => {
    handleExcelFileSelection(e.target.files[0]);
    e.target.value = '';
  });

  const importDropzone = document.getElementById('importDropzone');
  importDropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    importDropzone.classList.add('dragover');
  });
  importDropzone.addEventListener('dragleave', () => importDropzone.classList.remove('dragover'));
  importDropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    importDropzone.classList.remove('dragover');
    if (e.dataTransfer.files[0]) handleExcelFileSelection(e.dataTransfer.files[0]);
  });

  document.getElementById('importModeSelect').addEventListener('change', () => {
    if (excelImportState.fileBase64) requestExcelPreview();
  });

  document.getElementById('downloadExcelTemplateBtn').addEventListener('click', () => {
    window.location.href = '/api/import/template';
  });

  document.getElementById('confirmImportBtn').addEventListener('click', async () => {
    if (!token || !excelImportState.fileBase64) return;
    const mode = document.getElementById('importModeSelect').value;
    if (
      mode === 'replace' &&
      !confirm('Replace ALL existing workstations with the rows from this spreadsheet?')
    ) {
      return;
    }
    const confirmBtn = document.getElementById('confirmImportBtn');
    confirmBtn.disabled = true;
    try {
      const res = await fetch('/api/import/excel', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          filename: excelImportState.filename,
          fileBase64: excelImportState.fileBase64,
          mode,
          dryRun: false
        })
      });
      const data = await res.json();
      if (res.status === 401) return logoutAdmin('Session expired. Please login again.');
      if (!res.ok) {
        confirmBtn.disabled = false;
        return showToast(data.error || 'Import failed');
      }
      saveCache(data.workstations);
      renderDashboard();
      closeModal('importExcelModal');
      showToast(`Imported ${data.stats.added} new, ${data.stats.updated} updated!`);
    } catch {
      confirmBtn.disabled = false;
      showToast('Server unreachable during import');
    }
  });

  document.getElementById('exportCsvBtn').addEventListener('click', () => {
    const headers = ['Workstation ID','User Type','Ownership','Bay','Employee Name','Employee ID','Monitor 1','Monitor 2','Keyboard','Mouse','CPU/Laptop','Other','Additional Devices','Status','Notes','Updated'];
    const rows = workstations.map(w => [
      w.id,
      getUserType(w),
      getOwnership(w),
      w.bay,
      w.empName,
      w.empId,
      getMonitor1(w),
      getMonitor2(w),
      w.keyboard,
      w.mouse,
      w.system,
      w.other,
      getCustomDevices(w).map(d => `${d.name}: ${d.detail}`).join(' | '),
      w.status,
      w.notes,
      w.updatedAt
    ]);
    const csv = [headers, ...rows].map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
    downloadFile(csv, 'office-assets-export.csv', 'text/csv');
    showToast('CSV exported!');
  });

  document.getElementById('backupJsonBtn').addEventListener('click', () => {
    downloadFile(JSON.stringify(workstations, null, 2), 'office-assets-backup.json', 'application/json');
    showToast('JSON backup downloaded!');
  });

  document.getElementById('restoreJsonInput').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(reader.result);
        if (!Array.isArray(parsed)) throw new Error();
        syncQueue.push({ type: 'REPLACE_ALL', records: parsed });
        saveCache(parsed);
        saveQueue();
        renderDashboard();
        await flushSyncQueue();
        showToast(`Restored ${parsed.length} workstations!`);
      } catch {
        showToast('Invalid JSON backup file');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  });

  function downloadFile(content, filename, mime) {
    const blob = new Blob([content], { type: mime });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  window._app = { openQr, openScanView, openEdit, deleteWs, deleteUser };

  // Init
  if (initialWsParam) {
    document.getElementById('dashboardView').classList.add('hidden');
    document.getElementById('scanView').classList.remove('hidden');
    document.getElementById('scanCard').innerHTML = `
      <div class="scan-banner"><div style="font-size:0.85rem;opacity:0.85;">LOADING WORKSTATION...</div><h2>${escapeHtml(initialWsParam)}</h2></div>
    `;
  }

  updateAdminUI();
  updateNetworkUI();
  renderDashboard();
  if (initialWsParam) openScanView(initialWsParam);
  Promise.all([fetchServerInfo(), fetchCurrentAdmin(), fetchWorkstations()]).then(() => {
    flushSyncQueue();
    if (initialWsParam && token) openScanView(initialWsParam);
  });
})();
