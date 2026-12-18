const root = document.querySelector('#app');
const toast = document.querySelector('#toast');
const sessionKey = 'beram-session';
const state = {
  token: null,
  user: null,
  orders: [],
  riders: [],
  stores: [],
  dataReady: false,
  apiAvailable: null,
  socketConnected: false,
  serviceError: null,
  socketError: null,
  connectionMode: null,
  filter: 'all',
  search: '',
  visibleOrders: 50,
  map: null,
  mapMarkers: null,
  storeIcon: null,
  riderIcon: null,
  storeMarkers: new Map(),
  riderMarkers: new Map(),
  socket: null,
  polling: null,
  toastTimer: null,
};

const statusNames = {
  placed: 'Placed',
  accepted: 'Accepted',
  rider_assigned: 'Rider assigned',
  picked_up: 'Picked up',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
};

const money = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0,
});

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toast.classList.remove('show'), 3000);
}

async function api(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  if (options.body) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetch(url, { ...options, headers });
  } catch {
    throw new Error('Unable to reach the delivery service. Check the connection and try again.');
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && state.user) logout(false);
    const error = new Error(result.error || 'The request could not be completed.');
    error.status = response.status;
    throw error;
  }
  return result;
}

function renderLogin(error = '') {
  root.innerHTML = `
    <main class="login-screen">
      <section class="login-visual">
        <div class="login-logo">
          <div class="brand-mark">B</div>
          <div><div class="brand-name">beram</div><div class="brand-caption">delivery operations</div></div>
        </div>
        <div class="login-copy">
          <h1>Every delivery.<br>In good hands.</h1>
          <p>One calm, clear view of your orders, stores and riders — from acceptance to the doorstep.</p>
        </div>
        <div class="login-foot">Operations console · Nagpur, India</div>
      </section>
      <section class="login-form-side">
        <form class="login-card" id="login-form">
          <h2>Welcome back</h2>
          <p>Sign in to your operations workspace.</p>
          <label class="field-wrap">
            <span class="field-label">Email address</span>
            <input class="field" name="email" type="email" autocomplete="username" placeholder="you@company.com" required>
          </label>
          <label class="field-wrap">
            <span class="field-label">Password</span>
            <input class="field" name="password" type="password" autocomplete="current-password" placeholder="Enter your password" required>
          </label>
          <div class="login-error" role="alert">${escapeHtml(error)}</div>
          <button class="primary-button" type="submit">Sign in to console</button>
          <div class="demo-credentials">
            <strong>Demo accounts</strong><br>
            Admin: admin@beram.demo / Admin123!<br>
            Rider: rider@beram.demo / Rider123!
          </div>
        </form>
      </section>
    </main>`;

  document.querySelector('#login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const button = event.currentTarget.querySelector('button');
    button.disabled = true;
    button.textContent = 'Signing in…';
    try {
      const result = await api('/api/login', {
        method: 'POST',
        body: JSON.stringify({ email: form.get('email'), password: form.get('password') }),
      });
      state.token = result.token;
      state.user = result.user;
      localStorage.setItem(sessionKey, JSON.stringify({ token: state.token, user: state.user }));
      await openWorkspace();
    } catch (error) {
      renderLogin(error.message);
    }
  });
}

function initials(name) {
  return String(name || '').split(/\s+/).slice(0, 2).map((part) => part[0] || '').join('').toUpperCase();
}

function pageTitle() {
  return state.user.role === 'admin' ? 'Operations overview' : 'My deliveries';
}

function renderWorkspace() {
  const isAdmin = state.user.role === 'admin';
  root.innerHTML = `
    <div class="shell">
      <aside class="sidebar">
        <div class="brand">
          <div class="brand-mark">B</div>
          <div><div class="brand-name">beram</div><div class="brand-caption">delivery operations</div></div>
        </div>
        <div>
          <div class="nav-label">Workspace</div>
          <div class="nav-link active"><span class="nav-dot"></span>${isAdmin ? 'Live operations' : 'My deliveries'}</div>
        </div>
        <div class="sidebar-bottom">
          <div class="online-card">
            <div class="online-line"><span class="online-pulse" id="system-dot"></span><span id="system-status">Connecting…</span></div>
            <div id="system-description">Checking service and live updates</div>
          </div>
        </div>
      </aside>
      <main class="main">
        <header class="topbar">
          <div><p class="eyebrow">Beram delivery network</p><p class="top-title">${pageTitle()}</p></div>
          <div class="profile">
            <div class="avatar">${escapeHtml(initials(state.user.name))}</div>
            <div><div class="profile-name">${escapeHtml(state.user.name)}</div><div class="profile-role">${isAdmin ? 'Administrator' : 'Delivery rider'}</div></div>
            <button type="button" class="logout" id="logout">Sign out</button>
          </div>
        </header>
        <section class="page-heading">
          <div><h1>${isAdmin ? 'Good day, operations' : `Hello, ${escapeHtml(state.user.name.split(' ')[0])}`}</h1>
          <p>${isAdmin ? 'Here’s what’s happening across your delivery network.' : 'Your assigned deliveries and their latest status.'}</p></div>
          <div class="live-tag" id="live-status"><span class="online-pulse"></span> CONNECTING</div>
        </section>
        ${isAdmin ? adminMarkup() : riderMarkup()}
      </main>
    </div>`;

  document.querySelector('#logout').addEventListener('click', () => logout());
  if (isAdmin) {
    document.querySelector('#order-list').addEventListener('click', onOrderAction);
    document.querySelector('#order-search').addEventListener('input', (event) => {
      state.search = event.target.value.trim().toLowerCase();
      state.visibleOrders = 50;
      renderOrders();
    });
    document.querySelector('#order-filter').addEventListener('change', (event) => {
      state.filter = event.target.value;
      state.visibleOrders = 50;
      renderOrders();
    });
    document.querySelector('#create-order-form').addEventListener('submit', createOrder);
    initializeMap();
    renderOrders();
    renderStats();
    updateMap();
  } else {
    renderRiderOrders();
  }
  updateConnectionStatus();
}

function adminMarkup() {
  return `
    <section class="stats" id="stats">
      ${['Open orders', 'Awaiting acceptance', 'On the road', 'Active riders'].map((title, index) => `
        <article class="stat-card"><div class="stat-label"><span>${title}</span><span>${['◷', '＋', '↗', '●'][index]}</span></div>
          <div class="stat-value" id="stat-${index}">—</div>
          <div class="stat-foot">${['Across all live statuses', 'Placed and awaiting action', 'Assigned or picked up', 'Currently on shift'][index]}</div>
        </article>`).join('')}
    </section>
    <section class="content-grid">
      <article class="panel">
        <div class="panel-head">
          <div><h2 class="panel-title">Order control tower</h2><div class="panel-subtitle">Accept, cancel and track every delivery</div></div>
          <div class="panel-tools">
            <input class="search" id="order-search" placeholder="Search orders…" aria-label="Search orders">
            <select class="filter-select" id="order-filter" aria-label="Filter by status">
              <option value="all">All statuses</option>
              ${Object.entries(statusNames).map(([status, title]) => `<option value="${status}">${title}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="order-list" id="order-list"><div class="empty">Loading orders…</div></div>
      </article>
      <article class="panel map-panel">
        <div class="panel-head">
          <div><h2 class="panel-title">Fleet live map</h2><div class="panel-subtitle">Rider locations update in real time</div></div>
          <div class="map-head-right"><span class="legend"><span class="legend-dot"></span>Riders</span><span class="legend"><span class="legend-dot store"></span>Stores</span></div>
        </div>
        <div id="map" role="application" aria-label="Live map of stores and riders"></div>
        <div class="map-footer"><span id="fleet-count">Loading fleet…</span><span>OpenStreetMap</span></div>
      </article>
    </section>
    <section class="form-panel">
      <h2 class="form-heading">Create a delivery</h2>
      <p class="form-hint">New orders enter the placed queue and must be accepted within two minutes.</p>
      <form id="create-order-form">
        <div class="form-grid">
          <label class="field-wrap"><span class="field-label">Store</span><select class="field" name="storeId" id="store-select" required><option value="">Choose a store</option></select></label>
          <label class="field-wrap"><span class="field-label">Customer name</span><input class="field" name="customerName" maxlength="180" placeholder="Customer name" required></label>
          <label class="field-wrap"><span class="field-label">Delivery address</span><input class="field" name="customerAddress" maxlength="180" placeholder="Street and area" required></label>
          <label class="field-wrap"><span class="field-label">Order amount (₹)</span><input class="field" name="amount" type="number" min="1" max="1000000" step="1" placeholder="850" required></label>
          <label class="field-wrap"><span class="field-label">Customer latitude</span><input class="field" name="customerLat" type="number" min="-90" max="90" step="any" value="21.145" required></label>
          <label class="field-wrap"><span class="field-label">Customer longitude</span><input class="field" name="customerLng" type="number" min="-180" max="180" step="any" value="79.085" required></label>
        </div>
        <div class="create-row"><span class="coords-note">Use decimal coordinates to place the customer pin on the map.</span><button class="primary-button" type="submit">＋ &nbsp;Create order</button></div>
      </form>
    </section>`;
}

function riderMarkup() {
  return `
    <section class="stats" id="stats">
      <article class="stat-card"><div class="stat-label"><span>Assigned to me</span><span>◷</span></div><div class="stat-value" id="rider-active">—</div><div class="stat-foot">Orders currently in progress</div></article>
      <article class="stat-card"><div class="stat-label"><span>Delivered</span><span>✓</span></div><div class="stat-value" id="rider-delivered">—</div><div class="stat-foot">Completed deliveries</div></article>
    </section>
    <article class="panel">
      <div class="panel-head"><div><h2 class="panel-title">My delivery queue</h2><div class="panel-subtitle">Updates are managed by the dispatch server</div></div></div>
      <div class="order-list" id="rider-order-list"><div class="empty">Loading your deliveries…</div></div>
    </article>`;
}

function statusBadge(status) {
  return `<span class="status ${escapeHtml(status)}">${escapeHtml(statusNames[status] || status)}</span>`;
}

function formatTime(timestamp) {
  return new Intl.DateTimeFormat('en-IN', { hour: '2-digit', minute: '2-digit' }).format(new Date(timestamp));
}

function orderMatches(order) {
  if (state.filter !== 'all' && order.status !== state.filter) return false;
  if (!state.search) return true;
  return [order.id, order.customer_name, order.customer_address, order.store_name, order.rider_name]
    .some((value) => String(value || '').toLowerCase().includes(state.search));
}

function renderOrders() {
  const container = document.querySelector('#order-list');
  if (!container) return;
  if (!state.dataReady) {
    container.innerHTML = `<div class="empty">${state.apiAvailable === false
      ? 'Orders are temporarily unavailable. The console will retry automatically.'
      : 'Loading orders…'}</div>`;
    return;
  }
  const orders = state.orders.filter(orderMatches);
  if (!orders.length) {
    container.innerHTML = '<div class="empty">No orders match this view.</div>';
    return;
  }

  const previousScrollTop = container.scrollTop;
  const visibleOrders = orders.slice(0, state.visibleOrders);
  container.innerHTML = visibleOrders.map((order) => `
    <article class="order-row">
      <div class="order-top"><span class="order-id">#${String(order.id).padStart(4, '0')} · ${escapeHtml(order.customer_name)}</span>${statusBadge(order.status)}</div>
      <div class="order-address">${escapeHtml(order.customer_address)} · ${money.format(order.amount)}</div>
      <div class="order-meta">
        <span class="store-name">${escapeHtml(order.store_name)}${order.rider_name ? ` · ${escapeHtml(order.rider_name)}` : ''} · ${formatTime(order.created_at)}</span>
        <span class="order-actions">
          ${order.status === 'placed' ? `<button type="button" class="action accept" data-action="accept" data-id="${order.id}">Accept</button>` : ''}
          ${['placed', 'accepted'].includes(order.status) ? `<button type="button" class="action cancel" data-action="cancel" data-id="${order.id}">Cancel</button>` : ''}
        </span>
      </div>
    </article>`).join('')
    + (orders.length > visibleOrders.length
      ? `<button type="button" class="show-more" data-show-more>Show more (${orders.length - visibleOrders.length} remaining)</button>`
      : `<div class="list-count">Showing all ${orders.length} orders</div>`);
  container.scrollTop = previousScrollTop;
}

function renderStores() {
  const select = document.querySelector('#store-select');
  if (!select) return;
  const selectedStore = select.value;
  select.innerHTML = '<option value="">Choose a store</option>'
    + state.stores.map((store) => `<option value="${store.id}">${escapeHtml(store.name)}</option>`).join('');
  if (state.stores.some((store) => String(store.id) === selectedStore)) {
    select.value = selectedStore;
  }
}

function renderStats() {
  if (!state.dataReady) {
    ['stat-0', 'stat-1', 'stat-2', 'stat-3'].forEach((id) => {
      const element = document.getElementById(id);
      if (element) element.textContent = '—';
    });
    return;
  }
  const counts = {
    open: state.orders.filter((order) => !['delivered', 'cancelled'].includes(order.status)).length,
    placed: state.orders.filter((order) => order.status === 'placed').length,
    road: state.orders.filter((order) => ['rider_assigned', 'picked_up'].includes(order.status)).length,
    riders: state.riders.filter((rider) => rider.active).length,
  };
  ['open', 'placed', 'road', 'riders'].forEach((key, index) => {
    const element = document.querySelector(`#stat-${index}`);
    if (element) element.textContent = counts[key];
  });
}

function renderRiderOrders() {
  const activeCount = document.querySelector('#rider-active');
  const deliveredCount = document.querySelector('#rider-delivered');
  const list = document.querySelector('#rider-order-list');
  if (!list) return;
  if (!state.dataReady) {
    if (activeCount) activeCount.textContent = '—';
    if (deliveredCount) deliveredCount.textContent = '—';
    list.innerHTML = `<div class="empty">${state.apiAvailable === false
      ? 'Your deliveries are temporarily unavailable. The console will retry automatically.'
      : 'Loading your deliveries…'}</div>`;
    return;
  }
  const orders = state.orders;
  const active = orders.filter((order) => ['rider_assigned', 'picked_up'].includes(order.status));
  const delivered = orders.filter((order) => order.status === 'delivered');
  if (activeCount) activeCount.textContent = active.length;
  if (deliveredCount) deliveredCount.textContent = delivered.length;
  const previousScrollTop = list.scrollTop;
  const sortedOrders = [...orders].sort((a, b) => {
    const aActive = ['rider_assigned', 'picked_up'].includes(a.status);
    const bActive = ['rider_assigned', 'picked_up'].includes(b.status);
    return Number(bActive) - Number(aActive) || b.created_at - a.created_at;
  });
  list.innerHTML = sortedOrders.length ? sortedOrders.map((order) => `
    <article class="order-row">
      <div class="order-top"><span class="order-id">#${String(order.id).padStart(4, '0')} · ${escapeHtml(order.customer_name)}</span>${statusBadge(order.status)}</div>
      <div class="order-customer">${escapeHtml(order.store_name)} → ${escapeHtml(order.customer_address)}</div>
      <div class="order-meta"><span class="store-name">${money.format(order.amount)} · ${formatTime(order.created_at)}</span></div>
    </article>`).join('') : '<div class="empty">No deliveries have been assigned to you yet.</div>';
  list.scrollTop = previousScrollTop;
}

async function onOrderAction(event) {
  if (event.target.closest('[data-show-more]')) {
    state.visibleOrders += 50;
    renderOrders();
    return;
  }
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  button.disabled = true;
  try {
    const response = await api(`/api/orders/${button.dataset.id}/${button.dataset.action}`, { method: 'POST' });
    showToast(button.dataset.action === 'accept'
      ? (response.assigned ? 'Order accepted and rider assigned.' : 'Order accepted. It will be assigned as soon as a rider is free.')
      : 'Order cancelled.');
    await loadData();
  } catch (error) {
    showToast(error.message);
    button.disabled = false;
  }
}

async function createOrder(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const body = {
    storeId: Number(form.get('storeId')),
    customerName: form.get('customerName'),
    customerAddress: form.get('customerAddress'),
    customerLat: Number(form.get('customerLat')),
    customerLng: Number(form.get('customerLng')),
    amount: Number(form.get('amount')),
  };
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api('/api/orders', { method: 'POST', body: JSON.stringify(body) });
    event.currentTarget.reset();
    showToast('Delivery created and added to the placed queue.');
    await loadData();
  } catch (error) {
    showToast(error.message);
  } finally {
    button.disabled = false;
  }
}

function initializeMap() {
  const element = document.querySelector('#map');
  if (!element || state.map) return;
  if (!window.L) {
    element.innerHTML = '<div class="map-unavailable">Map library is unavailable. Orders and rider updates will continue to work.</div>';
    return;
  }
  state.map = window.L.map(element, { zoomControl: true }).setView([21.1458, 79.0882], 12);
  window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors',
  }).addTo(state.map);
  state.mapMarkers = window.L.layerGroup().addTo(state.map);
  state.storeIcon = window.L.divIcon({
    className: '',
    html: '<div class="store-map-marker">⌂</div>',
    iconSize: [25, 25],
    iconAnchor: [12, 12],
  });
  state.riderIcon = window.L.divIcon({
    className: '',
    html: '<div class="rider-map-marker"><span>↗</span></div>',
    iconSize: [28, 28],
    iconAnchor: [14, 20],
  });
  window.requestAnimationFrame(() => state.map.invalidateSize());
}

function upsertMapMarker(collection, id, position, icon, popup) {
  let marker = collection.get(id);
  if (!marker) {
    marker = window.L.marker(position, { icon }).addTo(state.mapMarkers);
    marker.bindPopup(popup);
    collection.set(id, marker);
    return;
  }
  marker.setLatLng(position);
  marker.setPopupContent(popup);
}

function updateMap() {
  if (!state.map || !state.mapMarkers) return;
  state.stores.forEach((store) => {
    upsertMapMarker(state.storeMarkers, store.id, [store.lat, store.lng], state.storeIcon, `
      <div class="popup-title">${escapeHtml(store.name)}</div>
      <div class="popup-line">${escapeHtml(store.address)}</div>`);
  });
  state.riders.forEach((rider) => {
    const activeOrders = rider.active_orders || [];
    const orderSummary = activeOrders.length
      ? activeOrders.map((order) => `<div class="popup-line">#${order.id} · ${escapeHtml(statusNames[order.status])} · ${escapeHtml(order.customer_name)}</div>`).join('')
      : '<div class="popup-line">No active deliveries</div>';
    upsertMapMarker(state.riderMarkers, rider.id, [rider.lat, rider.lng], state.riderIcon, `
      <div class="popup-title">${escapeHtml(rider.name)}</div>
      <div class="popup-line">${activeOrders.length} of 2 delivery slots in use</div>${orderSummary}`);
  });
  const count = document.querySelector('#fleet-count');
  if (count) count.textContent = `${state.riders.length} riders · ${state.stores.length} stores`;
}

async function loadData() {
  if (!state.user) return;
  try {
    if (state.user.role === 'admin') {
      const [orders, riders, stores] = await Promise.all([
        api('/api/orders'),
        api('/api/riders'),
        api('/api/stores'),
      ]);
      state.orders = orders;
      state.riders = riders;
      state.stores = stores;
      state.dataReady = true;
      state.apiAvailable = true;
      state.serviceError = null;
      renderStores();
      renderStats();
      renderOrders();
      updateMap();
    } else {
      state.orders = await api('/api/orders');
      state.dataReady = true;
      state.apiAvailable = true;
      state.serviceError = null;
      renderRiderOrders();
    }
    updateConnectionStatus();
  } catch (error) {
    if (!state.user) return;
    state.apiAvailable = Number.isInteger(error.status);
    state.serviceError = error.status ? error.message : null;
    updateConnectionStatus();
    renderStats();
    renderOrders();
    renderRiderOrders();
  }
}

function connectLiveUpdates() {
  if (!window.io || !state.token) {
    state.socketConnected = false;
    state.socketError = 'Live updates are unavailable; using polling instead.';
    updateConnectionStatus();
    return;
  }
  state.socket = window.io({ auth: { token: state.token } });
  state.socket.on('connect', () => {
    state.socketConnected = true;
    state.socketError = null;
    updateConnectionStatus();
  });
  state.socket.on('disconnect', () => {
    state.socketConnected = false;
    updateConnectionStatus();
  });
  state.socket.on('snapshot', (snapshot) => {
    state.orders = snapshot.orders || [];
    state.dataReady = true;
    state.apiAvailable = true;
    state.serviceError = null;
    if (state.user.role === 'admin') {
      state.riders = snapshot.riders || [];
      state.stores = snapshot.stores || [];
      renderStores();
      renderStats();
      renderOrders();
      updateMap();
    } else {
      renderRiderOrders();
    }
    updateConnectionStatus();
  });
  state.socket.on('connect_error', () => {
    state.socketConnected = false;
    state.socketError = 'Live updates are reconnecting; polling remains active.';
    updateConnectionStatus();
  });
}

function updateConnectionStatus() {
  const mode = state.apiAvailable === null
    ? 'connecting'
    : !state.apiAvailable
      ? 'offline'
      : state.serviceError
        ? 'degraded'
        : state.socketConnected
          ? 'live'
          : 'polling';
  const details = {
    connecting: ['Connecting…', 'Checking service and live updates', 'CONNECTING'],
    live: ['Systems operational', 'Orders and riders update in real time', 'LIVE UPDATES'],
    polling: ['Service online', state.socketError || 'Live socket unavailable; refreshing every five seconds', 'POLLING MODE'],
    degraded: ['Service needs attention', state.serviceError, 'CHECK SERVICE'],
    offline: ['Connection lost', 'Retrying the delivery service automatically', 'OFFLINE'],
  }[mode];
  const previousMode = state.connectionMode;
  state.connectionMode = mode;

  const status = document.querySelector('#system-status');
  const description = document.querySelector('#system-description');
  const dot = document.querySelector('#system-dot');
  const liveBadge = document.querySelector('#live-status');
  if (status) status.textContent = details[0];
  if (description) description.textContent = details[1];
  if (dot) {
    dot.classList.toggle('offline', mode === 'offline');
    dot.classList.toggle('degraded', mode === 'degraded');
  }
  if (liveBadge) {
    liveBadge.classList.toggle('is-offline', mode === 'offline');
    liveBadge.classList.toggle('is-degraded', mode === 'degraded');
    liveBadge.innerHTML = `<span class="online-pulse"></span> ${details[2]}`;
  }

  if (previousMode && ['offline', 'degraded'].includes(mode) && !['offline', 'degraded'].includes(previousMode)) {
    showToast(mode === 'offline' ? 'Connection lost. Retrying automatically.' : details[1]);
  } else if (['offline', 'degraded'].includes(previousMode) && ['live', 'polling'].includes(mode)) {
    showToast('Delivery service connection restored.');
  }
}

async function openWorkspace() {
  renderWorkspace();
  await loadData();
  connectLiveUpdates();
  clearInterval(state.polling);
  state.polling = setInterval(loadData, 5000);
}

function logout(showMessage = true) {
  if (state.socket) state.socket.disconnect();
  clearInterval(state.polling);
  if (state.map) {
    state.map.remove();
    state.map = null;
    state.mapMarkers = null;
    state.storeMarkers.clear();
    state.riderMarkers.clear();
  }
  state.token = null;
  state.user = null;
  state.orders = [];
  state.riders = [];
  state.stores = [];
  state.dataReady = false;
  state.apiAvailable = null;
  state.socketConnected = false;
  state.serviceError = null;
  state.socketError = null;
  state.connectionMode = null;
  localStorage.removeItem(sessionKey);
  renderLogin();
  if (showMessage) showToast('You have signed out.');
}

function renderStartupError(message) {
  root.innerHTML = `
    <main class="startup-error">
      <div class="brand-mark">B</div>
      <h1>Can’t connect right now</h1>
      <p>${escapeHtml(message)}</p>
      <p>Your saved session is still available. Retry when the service is back online.</p>
      <div class="startup-actions">
        <button type="button" class="primary-button" id="retry-connection">Retry connection</button>
        <button type="button" class="logout" id="startup-logout">Sign in another account</button>
      </div>
    </main>`;
  document.querySelector('#retry-connection').addEventListener('click', initialize);
  document.querySelector('#startup-logout').addEventListener('click', () => logout());
}

async function initialize() {
  let saved;
  try {
    saved = JSON.parse(localStorage.getItem(sessionKey) || 'null');
  } catch {
    localStorage.removeItem(sessionKey);
    renderLogin('Your saved session could not be read. Please sign in again.');
    return;
  }

  if (!saved?.token) {
    renderLogin();
    return;
  }

  state.token = saved.token;
  try {
    const session = await api('/api/me');
    state.user = session.user;
    localStorage.setItem(sessionKey, JSON.stringify({ token: state.token, user: state.user }));
    await openWorkspace();
  } catch (error) {
    if (error.status === 401) {
      localStorage.removeItem(sessionKey);
      state.token = null;
    }
    if (state.user) {
      renderStartupError(error.message);
    } else {
      renderLogin(error.message);
    }
  }
}

initialize();
