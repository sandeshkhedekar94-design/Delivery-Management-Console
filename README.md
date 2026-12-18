# Beram Delivery Management Console

A real-time operations dashboard for food and grocery deliveries. Admins can create and manage orders, see the rider fleet on an OpenStreetMap view, and track delivery progress. Riders sign in to a role-limited view of their own delivery history and current assignments.

## Demo

- **Live app:** pending deployment
- **Demo video:** pending recording (add a 3–5 minute walkthrough link here)
- **Public GitHub repository:** [sandeshkhedekar94-design/Delivery-Management-Console](https://github.com/sandeshkhedekar94-design/Delivery-Management-Console)

## Demo accounts

| Role | Email | Password |
| --- | --- | --- |
| Admin | `admin@beram.demo` | `Admin123!` |
| Rider | `rider@beram.demo` | `Rider123!` |

These are demo credentials only. Change them before sharing a public deployment, and set a unique, long `JWT_SECRET`.

## Run locally

Requirements: Node.js 20 or later and npm.

```powershell
npm install
npm run seed
npm start
```

Open [http://localhost:3000](http://localhost:3000). The seed command resets the local database, hashes both demo passwords, and creates 5 stores, 10 riders and 200 orders in varied states.

Run `npm test` to exercise API authorization, order validation, rider capacity, movement pacing, timeout cancellation and startup port-conflict handling.

Copy `.env.example` to `.env` to configure the service:

```text
PORT=3000
JWT_SECRET=replace-with-a-long-random-secret
DB_FILE=delivery.db
```

The default SQLite file is `delivery.db` in the project directory. Keep it on persistent storage when hosting, or the database will be lost when an instance is replaced. Do not run `npm run seed` against a live database: seeding intentionally replaces its contents.

## Business rules

- Only `POST /api/login` is public. Other `/api` endpoints require a signed JWT. Admin and rider permissions are checked by the server.
- Orders move through `placed → accepted → rider_assigned → picked_up → delivered`. Cancellation is allowed only from `placed` or `accepted`.
- Accepting an order chooses the closest active rider to its store who has fewer than two active orders. If all riders are at capacity, the order remains `accepted` and the server retries assignment when capacity becomes available.
- A `placed` order is automatically cancelled after two minutes without acceptance.
- A server-side one-second simulation moves each rider up to 15 metres toward the store and then the customer. It updates pickup and delivery statuses when the rider arrives; the browser never simulates positions or statuses.
- Socket.IO sends live updates. Polling every five seconds is also used as a fallback, and the dashboard indicates live, polling, degraded or offline status. Rider sockets and APIs receive only that rider’s orders.

## Deployment

The included [render.yaml](./render.yaml) describes a Node web service with a persistent disk. To deploy:

1. Publish this project to a public GitHub repository and connect that repository to Render.
2. Deploy the blueprint and wait for the service to become healthy.
3. In the Render service shell, run `npm run seed` once to create demo data and accounts.
4. Open the public `onrender.com` URL and verify both demo logins.
5. Add the live URL and a 3–5 minute demonstration video to the links at the top of this README.

The production server refuses to start without `JWT_SECRET`. Keep the persistent disk mounted at `/var/data` and use `DB_FILE=/var/data/delivery.db`; never commit `.env` or database files. A hosted SQLite disk requires a plan that supports persistent disks.

## API outline

| Method | Path | Access |
| --- | --- | --- |
| `POST` | `/api/login` | Public |
| `GET` | `/api/me`, `/api/orders`, `/api/stores` | Signed-in users |
| `GET` | `/api/riders` | Admin |
| `POST` | `/api/orders` | Admin |
| `POST` | `/api/orders/:id/accept` | Admin |
| `POST` | `/api/orders/:id/cancel` | Admin |
| `GET` | `/health` | Health check |

Mutation endpoints validate input and enforce state transitions on the server. Coordinates must be valid latitude/longitude values and order amounts must be positive.
