import bcrypt from 'bcryptjs';
import database from './database.js';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';
import { Server } from 'socket.io';

const directory = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const server = http.createServer(app);
const io = new Server(server);
const port = Number(process.env.PORT) || 3000;
const jwtSecret = process.env.JWT_SECRET || 'local-development-secret-change-before-deploy';
const riderSpeedMetersPerTick = 15;
if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET must be set in production.');
}
if (process.env.NODE_ENV === 'production' && jwtSecret.length < 32) {
  throw new Error('JWT_SECRET must be at least 32 characters in production.');
}

const selectUserByEmail = database.prepare('SELECT * FROM users WHERE email = ?');
const orderQuery = `
  SELECT o.*, s.name AS store_name, r.name AS rider_name
  FROM orders o
  JOIN stores s ON s.id = o.store_id
  LEFT JOIN riders r ON r.id = o.rider_id
`;
const selectOrder = database.prepare(`${orderQuery} WHERE o.id = ?`);
const selectAllOrders = database.prepare(`${orderQuery} ORDER BY o.created_at DESC`);
const selectStores = database.prepare('SELECT * FROM stores ORDER BY id');
const selectStoreById = database.prepare('SELECT * FROM stores WHERE id = ?');
const selectRiders = database.prepare('SELECT * FROM riders ORDER BY id');
const selectRiderById = database.prepare('SELECT * FROM riders WHERE id = ?');
const selectRiderOrders = database.prepare(`
  SELECT o.id, o.status, o.customer_name, o.store_id, o.customer_lat, o.customer_lng
  FROM orders o
  WHERE o.rider_id = ? AND o.status IN ('rider_assigned', 'picked_up')
  ORDER BY o.created_at, o.id
`);
const selectRiderOrderHistory = database.prepare(`${orderQuery} WHERE o.rider_id = ? ORDER BY o.created_at DESC`);

function distanceMeters(lat1, lng1, lat2, lng2) {
  const radians = (degrees) => (degrees * Math.PI) / 180;
  const latitudeDelta = radians(lat2 - lat1);
  const longitudeDelta = radians(lng2 - lng1);
  const value = Math.min(1, Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(longitudeDelta / 2) ** 2);
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

function listOrders() {
  return selectAllOrders.all();
}

function listRiders() {
  return selectRiders.all().map((rider) => ({
    ...rider,
    active_orders: selectRiderOrders.all(rider.id),
  }));
}

function emitSnapshot() {
  io.to('admins').emit('snapshot', {
    orders: listOrders(),
    riders: listRiders(),
    stores: selectStores.all(),
  });

  for (const rider of selectRiders.all()) {
    const room = io.sockets.adapter.rooms.get(`rider:${rider.id}`);
    if (!room?.size) {
      continue;
    }
    io.to(`rider:${rider.id}`).emit('snapshot', {
      orders: selectRiderOrderHistory.all(rider.id),
      rider: {
        id: rider.id,
        name: rider.name,
        lat: rider.lat,
        lng: rider.lng,
      },
    });
  }
}

function authenticateToken(token) {
  if (typeof token !== 'string' || !token) {
    throw new Error('A sign-in token is required.');
  }
  return jwt.verify(token, jwtSecret);
}

const requireAuth = (req, res, next) => {
  try {
    const header = req.get('authorization') || '';
    const token = header.match(/^Bearer\s+(.+)$/i)?.[1];
    req.user = authenticateToken(token);
    next();
  } catch {
    res.status(401).json({ error: 'Your session is invalid or has expired. Please sign in again.' });
  }
};

const requireRole = (role) => (req, res, next) => {
  if (req.user.role !== role) {
    return res.status(403).json({ error: `This action requires the ${role} role.` });
  }
  next();
};

io.use((socket, next) => {
  try {
    socket.data.user = authenticateToken(socket.handshake.auth?.token);
    next();
  } catch {
    next(new Error('Authentication required.'));
  }
});

io.on('connection', (socket) => {
  const user = socket.data.user;
  socket.join(user.role === 'admin' ? 'admins' : `rider:${user.riderId}`);
  if (user.role === 'admin') {
    socket.emit('snapshot', { orders: listOrders(), riders: listRiders(), stores: selectStores.all() });
  } else {
    socket.emit('snapshot', {
      orders: selectRiderOrderHistory.all(user.riderId),
      rider: selectRiderById.get(user.riderId),
    });
  }
});

app.use(express.json({ limit: '32kb' }));
app.use(express.static(path.join(directory, 'public')));

app.post('/api/login', (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const user = selectUserByEmail.get(email);

  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    return res.status(401).json({ error: 'Email or password is incorrect.' });
  }

  const publicUser = { id: user.id, name: user.name, email: user.email, role: user.role, riderId: user.rider_id };
  const token = jwt.sign(publicUser, jwtSecret, { expiresIn: '12h' });
  res.json({ token, user: publicUser });
});

app.use('/api', requireAuth);

app.get('/api/me', (req, res) => {
  res.json({ user: req.user });
});

app.get('/api/stores', (req, res) => {
  res.json(selectStores.all());
});

app.get('/api/riders', requireRole('admin'), (req, res) => {
  res.json(listRiders());
});

app.get('/api/orders', (req, res) => {
  const orders = listOrders();
  res.json(req.user.role === 'rider'
    ? orders.filter((order) => order.rider_id === req.user.riderId)
    : orders);
});

app.post('/api/orders', requireRole('admin'), (req, res) => {
  const { storeId, customerName, customerAddress, customerLat, customerLng, amount } = req.body || {};
  const textFieldsAreValid = [customerName, customerAddress].every(
    (value) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 180,
  );
  const coordinatesAreValid = Number.isFinite(customerLat)
    && Number.isFinite(customerLng)
    && customerLat >= -90 && customerLat <= 90
    && customerLng >= -180 && customerLng <= 180;

  if (!Number.isInteger(storeId) || !selectStoreById.get(storeId)
      || !textFieldsAreValid || !coordinatesAreValid
      || !Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) {
    return res.status(400).json({ error: 'Enter a valid store, customer, location and positive order amount.' });
  }

  const now = Date.now();
  const result = database.prepare(`
    INSERT INTO orders (store_id, customer_name, customer_address, customer_lat, customer_lng, amount, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'placed', ?, ?)
  `).run(storeId, customerName.trim(), customerAddress.trim(), customerLat, customerLng, amount, now, now);

  emitSnapshot();
  res.status(201).json(selectOrder.get(result.lastInsertRowid));
});

function assignNearestRider(order, now) {
  const occupiedRiders = new Set(database.prepare(`
    SELECT rider_id
    FROM orders
    WHERE rider_id IS NOT NULL AND status IN ('rider_assigned', 'picked_up')
    GROUP BY rider_id
    HAVING COUNT(*) >= 2
  `).all().map(({ rider_id }) => rider_id));
  const store = selectStoreById.get(order.store_id);
  const candidate = selectRiders.all()
    .filter((rider) => rider.active && !occupiedRiders.has(rider.id))
    .sort((left, right) => distanceMeters(left.lat, left.lng, store.lat, store.lng)
      - distanceMeters(right.lat, right.lng, store.lat, store.lng))[0];

  if (!candidate) {
    return false;
  }

  database.prepare(`
    UPDATE orders SET status = 'rider_assigned', rider_id = ?, updated_at = ?
    WHERE id = ? AND status = 'accepted'
  `).run(candidate.id, now, order.id);
  return true;
}

app.post('/api/orders/:id/accept', requireRole('admin'), (req, res) => {
  const id = Number(req.params.id);
  const order = database.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  if (!order) {
    return res.status(404).json({ error: 'Order not found.' });
  }
  if (order.status !== 'placed') {
    return res.status(409).json({ error: 'Only placed orders can be accepted.' });
  }

  const now = Date.now();
  database.prepare("UPDATE orders SET status = 'accepted', updated_at = ? WHERE id = ?").run(now, order.id);
  const acceptedOrder = { ...order, status: 'accepted' };
  const assigned = assignNearestRider(acceptedOrder, now);
  emitSnapshot();
  res.json({ order: selectOrder.get(order.id), assigned });
});

app.post('/api/orders/:id/cancel', requireRole('admin'), (req, res) => {
  const order = database.prepare('SELECT * FROM orders WHERE id = ?').get(Number(req.params.id));
  if (!order) {
    return res.status(404).json({ error: 'Order not found.' });
  }
  if (!['placed', 'accepted'].includes(order.status)) {
    return res.status(409).json({ error: 'Only placed or accepted orders can be cancelled.' });
  }

  database.prepare("UPDATE orders SET status = 'cancelled', updated_at = ? WHERE id = ?").run(Date.now(), order.id);
  emitSnapshot();
  res.json({ order: selectOrder.get(order.id) });
});

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'API route not found.' });
});

const advanceSimulation = database.transaction(() => {
  const now = Date.now();
  const cancelExpired = database.prepare(`
    UPDATE orders SET status = 'cancelled', updated_at = ?
    WHERE status = 'placed' AND created_at <= ?
  `);
  cancelExpired.run(now, now - 2 * 60 * 1000);

  const acceptedOrders = database.prepare(`
    SELECT * FROM orders WHERE status = 'accepted' ORDER BY created_at, id
  `).all();
  for (const order of acceptedOrders) {
    assignNearestRider(order, now);
  }

  for (const rider of selectRiders.all()) {
    const order = database.prepare(`
      SELECT o.*, s.lat AS store_lat, s.lng AS store_lng
      FROM orders o
      JOIN stores s ON s.id = o.store_id
      WHERE o.rider_id = ? AND o.status IN ('rider_assigned', 'picked_up')
      ORDER BY o.created_at, o.id
      LIMIT 1
    `).get(rider.id);
    if (!order) {
      continue;
    }

    const destination = order.status === 'rider_assigned'
      ? [order.store_lat, order.store_lng]
      : [order.customer_lat, order.customer_lng];
    const remaining = distanceMeters(rider.lat, rider.lng, destination[0], destination[1]);
    if (remaining <= 35) {
      database.prepare('UPDATE riders SET lat = ?, lng = ? WHERE id = ?')
        .run(destination[0], destination[1], rider.id);
      if (order.status === 'rider_assigned') {
        database.prepare("UPDATE orders SET status = 'picked_up', updated_at = ? WHERE id = ?")
          .run(now, order.id);
      } else {
        database.prepare("UPDATE orders SET status = 'delivered', updated_at = ? WHERE id = ?")
          .run(now, order.id);
      }
      continue;
    }

    const progress = Math.min(1, riderSpeedMetersPerTick / remaining);
    database.prepare('UPDATE riders SET lat = ?, lng = ? WHERE id = ?').run(
      rider.lat + (destination[0] - rider.lat) * progress,
      rider.lng + (destination[1] - rider.lng) * progress,
      rider.id,
    );
  }
});

const simulationTimer = setInterval(() => {
  try {
    advanceSimulation();
    emitSnapshot();
  } catch (error) {
    console.error('Delivery simulation failed:', error);
  }
}, 1000);
simulationTimer.unref();

app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

server.listen(port, () => {
  console.log(`Delivery console listening on port ${port}`);
});
server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${port} is already in use. Set PORT to a different available port.`);
  } else {
    console.error('The delivery console could not start:', error);
  }
  database.close();
  process.exitCode = 1;
});

function shutdown() {
  clearInterval(simulationTimer);
  io.close();
  database.close();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
