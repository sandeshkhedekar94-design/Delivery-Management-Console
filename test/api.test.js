import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { after, before, test } from 'node:test';

const projectDirectory = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const temporaryDirectory = mkdtempSync(path.join(tmpdir(), 'beram-delivery-test-'));
const databaseFile = path.join(temporaryDirectory, 'delivery.db');
let baseUrl;
let child;
let adminToken;
let riderToken;
let riderId;

function distanceMeters(lat1, lng1, lat2, lng2) {
  const radians = (degrees) => (degrees * Math.PI) / 180;
  const latitudeDelta = radians(lat2 - lat1);
  const longitudeDelta = radians(lng2 - lng1);
  const value = Math.min(1, Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(longitudeDelta / 2) ** 2);
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

async function unusedPort() {
  const listener = createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const { port } = listener.address();
  await new Promise((resolve) => listener.close(resolve));
  return port;
}

async function callApi(route, { method = 'GET', body, token = adminToken } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { response, body: await response.json() };
}

async function login(email, password) {
  const { response, body } = await callApi('/api/login', {
    method: 'POST',
    body: { email, password },
    token: null,
  });
  assert.equal(response.status, 200);
  return body;
}

before(async () => {
  const environment = { ...process.env, DB_FILE: databaseFile, JWT_SECRET: 'test-secret-with-enough-length' };
  const seeded = spawnSync(process.execPath, ['seed.js'], {
    cwd: projectDirectory,
    env: environment,
    encoding: 'utf8',
  });
  assert.equal(seeded.status, 0, seeded.stderr || seeded.stdout);

  const port = await unusedPort();
  baseUrl = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['server.js'], {
    cwd: projectDirectory,
    env: { ...environment, PORT: String(port) },
    stdio: 'ignore',
  });

  let ready = false;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(`Test server exited with code ${child.exitCode}.`);
    }
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  assert.equal(ready, true, 'Test server did not become ready.');

  adminToken = (await login('admin@beram.demo', 'Admin123!')).token;
  const rider = await login('rider@beram.demo', 'Rider123!');
  riderToken = rider.token;
  riderId = rider.user.riderId;
});

after(async () => {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await Promise.race([
      once(child, 'exit'),
      new Promise((resolve) => setTimeout(resolve, 3000)),
    ]);
  }
  rmSync(temporaryDirectory, { recursive: true, force: true });
});

test('requires a token and limits rider data to that rider', async () => {
  const unauthorized = await callApi('/api/orders', { token: null });
  assert.equal(unauthorized.response.status, 401);

  const forbidden = await callApi('/api/orders', {
    method: 'POST',
    token: riderToken,
    body: {
      storeId: 1,
      customerName: 'Not allowed',
      customerAddress: 'Nagpur',
      customerLat: 21.14,
      customerLng: 79.08,
      amount: 500,
    },
  });
  assert.equal(forbidden.response.status, 403);
  const riderFleet = await callApi('/api/riders', { token: riderToken });
  assert.equal(riderFleet.response.status, 403);

  const ownOrders = await callApi('/api/orders', { token: riderToken });
  assert.equal(ownOrders.response.status, 200);
  assert.ok(ownOrders.body.length > 0);
  assert.ok(ownOrders.body.every((order) => order.rider_id === riderId));
});

test('validates order coordinates and amount on the server', async () => {
  const invalid = await callApi('/api/orders', {
    method: 'POST',
    body: {
      storeId: 1,
      customerName: 'Invalid location',
      customerAddress: 'Nagpur',
      customerLat: 95,
      customerLng: 79.08,
      amount: -1,
    },
  });
  assert.equal(invalid.response.status, 400);
});

test('accept assigns an available rider and enforces the active-order limit', async () => {
  const created = await callApi('/api/orders', {
    method: 'POST',
    body: {
      storeId: 1,
      customerName: 'Assignment check',
      customerAddress: 'Civil Lines, Nagpur',
      customerLat: 21.153,
      customerLng: 79.09,
      amount: 750,
    },
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.body.status, 'placed');

  const accepted = await callApi(`/api/orders/${created.body.id}/accept`, { method: 'POST' });
  assert.equal(accepted.response.status, 200);
  assert.equal(accepted.body.order.status, 'rider_assigned');
  assert.ok(Number.isInteger(accepted.body.order.rider_id));

  const riders = await callApi('/api/riders');
  assert.ok(riders.body.every((rider) => rider.active_orders.length <= 2));
  const assignedRider = riders.body.find((rider) => rider.id === accepted.body.order.rider_id);
  assert.ok(assignedRider.active_orders.some((order) => order.id === created.body.id));

  const duplicateAccept = await callApi(`/api/orders/${created.body.id}/accept`, { method: 'POST' });
  assert.equal(duplicateAccept.response.status, 409);
  const forbiddenCancel = await callApi(`/api/orders/${created.body.id}/cancel`, { method: 'POST' });
  assert.equal(forbiddenCancel.response.status, 409);
});

test('server movement advances riders gradually instead of jumping to destinations', async () => {
  const [riders, stores] = await Promise.all([
    callApi('/api/riders'),
    callApi('/api/stores'),
  ]);
  let selectedRider;

  for (const rider of riders.body) {
    for (const activeOrder of rider.active_orders) {
      const store = stores.body.find((item) => item.id === activeOrder.store_id);
      const target = activeOrder.status === 'rider_assigned'
        ? [store.lat, store.lng]
        : [activeOrder.customer_lat, activeOrder.customer_lng];
      if (distanceMeters(rider.lat, rider.lng, target[0], target[1]) > 250) {
        selectedRider = rider;
        break;
      }
    }
    if (selectedRider) break;
  }

  assert.ok(selectedRider, 'Expected a rider to be travelling toward a destination.');
  const before = [selectedRider.lat, selectedRider.lng];
  await new Promise((resolve) => setTimeout(resolve, 1100));
  const updatedRiders = await callApi('/api/riders');
  const updatedRider = updatedRiders.body.find((rider) => rider.id === selectedRider.id);
  const movedMeters = distanceMeters(before[0], before[1], updatedRider.lat, updatedRider.lng);
  assert.ok(movedMeters <= 75, `Rider moved ${movedMeters.toFixed(1)}m in approximately one second.`);
});

test('cancels placed orders that remain unaccepted for two minutes', async () => {
  const created = await callApi('/api/orders', {
    method: 'POST',
    body: {
      storeId: 2,
      customerName: 'Timeout check',
      customerAddress: 'Dharampeth, Nagpur',
      customerLat: 21.137,
      customerLng: 79.06,
      amount: 420,
    },
  });
  assert.equal(created.response.status, 201);

  const database = new Database(databaseFile);
  database.prepare('UPDATE orders SET created_at = ? WHERE id = ?').run(Date.now() - 121_000, created.body.id);
  database.close();

  let currentStatus = 'placed';
  for (let attempt = 0; attempt < 30 && currentStatus !== 'cancelled'; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const orders = await callApi('/api/orders');
    currentStatus = orders.body.find((order) => order.id === created.body.id)?.status;
  }
  assert.equal(currentStatus, 'cancelled');
});

test('reports a clear error when its configured port is already in use', async () => {
  const listener = createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '::', resolve);
  });
  const { port } = listener.address();
  const conflictingServer = spawn(process.execPath, ['server.js'], {
    cwd: projectDirectory,
    env: {
      ...process.env,
      DB_FILE: path.join(temporaryDirectory, 'port-conflict.db'),
      JWT_SECRET: 'test-secret-with-enough-length',
      PORT: String(port),
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  conflictingServer.stderr.setEncoding('utf8');
  conflictingServer.stderr.on('data', (chunk) => { stderr += chunk; });
  const [exitCode] = await once(conflictingServer, 'exit');
  await new Promise((resolve) => listener.close(resolve));

  assert.notEqual(exitCode, 0);
  assert.ok(stderr.includes(`Port ${port} is already in use`), stderr);
});
