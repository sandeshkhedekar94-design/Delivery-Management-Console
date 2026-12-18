import bcrypt from 'bcryptjs';
import database from './database.js';

const stores = [
  ['Northstar Market', 'Civil Lines, Nagpur', 21.1530, 79.0900],
  ['Green Basket', 'Dharampeth, Nagpur', 21.1370, 79.0600],
  ['Daily Harvest', 'Sadar, Nagpur', 21.1600, 79.0800],
  ['Quick Pantry', 'Manish Nagar, Nagpur', 21.1000, 79.0600],
  ['Fresh Corner', 'Ramdaspeth, Nagpur', 21.1400, 79.0750],
];

const riders = Array.from({ length: 10 }, (_, index) => {
  const row = Math.floor(index / 5);
  const column = index % 5;
  return [
    `Rider ${String(index + 1).padStart(2, '0')}`,
    `+91 98765 43${String(index + 10).slice(-2)}`,
    21.105 + row * 0.035 + column * 0.006,
    79.045 + column * 0.011,
  ];
});

const seed = database.transaction(() => {
  database.prepare('DELETE FROM orders').run();
  database.prepare('DELETE FROM users').run();
  database.prepare('DELETE FROM riders').run();
  database.prepare('DELETE FROM stores').run();

  const insertStore = database.prepare('INSERT INTO stores (name, address, lat, lng) VALUES (?, ?, ?, ?)');
  stores.forEach((store) => insertStore.run(...store));

  const insertRider = database.prepare(`
    INSERT INTO riders (name, phone, lat, lng, active) VALUES (?, ?, ?, ?, 1)
  `);
  riders.forEach((rider) => insertRider.run(...rider));

  const adminPassword = bcrypt.hashSync('Admin123!', 10);
  const riderPassword = bcrypt.hashSync('Rider123!', 10);
  database.prepare(`
    INSERT INTO users (name, email, password_hash, role)
    VALUES ('Operations Admin', 'admin@beram.demo', ?, 'admin')
  `).run(adminPassword);
  database.prepare(`
    INSERT INTO users (name, email, password_hash, role, rider_id)
    VALUES ('Demo Rider', 'rider@beram.demo', ?, 'rider', 1)
  `).run(riderPassword);

  const insertOrder = database.prepare(`
    INSERT INTO orders (
      store_id, customer_name, customer_address, customer_lat, customer_lng,
      amount, status, rider_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const now = Date.now();
  let orderNumber = 0;
  const addOrders = (count, status, riderForOrder, ageInMs) => {
    for (let index = 0; index < count; index += 1) {
      orderNumber += 1;
      const storeId = (orderNumber % stores.length) + 1;
      const store = stores[storeId - 1];
      const lat = store[2] + ((orderNumber % 9) - 4) * 0.003;
      const lng = store[3] + ((orderNumber % 11) - 5) * 0.003;
      const timestamp = now - ageInMs(index);
      const riderId = riderForOrder(index);
      insertOrder.run(
        storeId,
        `Customer ${String(orderNumber).padStart(3, '0')}`,
        `${100 + orderNumber} Sample Road, Nagpur`,
        lat,
        lng,
        180 + ((orderNumber * 137) % 2200),
        status,
        riderId,
        timestamp,
        timestamp,
      );
    }
  };

  const noRider = () => null;
  const ageHours = (hours) => () => hours * 60 * 60 * 1000;
  const activeRider = (index) => (index % 10) + 1;

  addOrders(115, 'delivered', activeRider, ageHours(3));
  addOrders(35, 'cancelled', noRider, ageHours(1));
  addOrders(35, 'placed', noRider, (index) => (index % 35) * 1000);
  addOrders(5, 'accepted', noRider, (index) => (index + 1) * 30_000);
  addOrders(7, 'rider_assigned', activeRider, (index) => (index + 1) * 15_000);
  addOrders(3, 'picked_up', activeRider, (index) => (index + 8) * 15_000);
});

seed();
console.log('Seeded 5 stores, 10 riders, 2 demo accounts and 200 orders.');
console.log('Admin: admin@beram.demo / Admin123!');
console.log('Rider: rider@beram.demo / Rider123!');
database.close();
