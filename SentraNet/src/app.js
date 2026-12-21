'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { URL } = require('node:url');
const { buildTimeline, ORDER_STEPS } = require('./db');
const { verifyPassword, generateSessionToken, parseCookies } = require('./auth');

const SESSION_COOKIE = 'sentranet_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

const PAGE_ALIASES = {
  '/': '01-home-landing/01_Home_Landing.html',
  '/index.html': '01-home-landing/01_Home_Landing.html',
  '/home': '01-home-landing/01_Home_Landing.html',
  '/cek-area': '02-modal-cek-area/02_Modal_Cek_Area.html',
  '/daftar': '03-form-pendaftaran/03_Form_Pendaftaran.html',
  '/sukses': '04-order-success/04_Order_Success.html',
  '/lacak': '05-cek-status-order/05_Cek_Status_Order.html',
  '/login': '06-login-pelanggan/06_Login_Pelanggan.html',
  '/dashboard': '07-dashboard-pelanggan/07_Dashboard_Pelanggan.html',
};

const TECHNICIANS = [
  { name: 'Raka Pratama', id: 'TK-412' },
  { name: 'Dimas Wijaya', id: 'TK-219' },
  { name: 'Bagus Santoso', id: 'TK-305' },
];

function sendJson(res, statusCode, data, extraHeaders = {}) {
  const payload = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('Payload terlalu besar'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Format JSON tidak valid'), { statusCode: 400 }));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

function getAuthenticatedCustomer(req, db) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE];
  if (!token) return null;

  const session = db
    .prepare('SELECT token, customer_id, expires_at FROM sessions WHERE token = ?')
    .get(token);

  if (!session) return null;
  if (session.expires_at < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }

  const customer = db
    .prepare(`
      SELECT customer_id, name, email, address, package_id,
             connection_status, uptime_pct, wifi_ssid, wifi_password
      FROM customers WHERE customer_id = ?
    `)
    .get(session.customer_id);

  if (!customer) return null;
  return { token, customer };
}

function findMatchingArea(db, query) {
  const normalized = String(query || '').trim().toLowerCase();
  if (!normalized) return null;

  const rows = db.prepare('SELECT * FROM coverage_areas').all();

  // Exact or substring match against name or keywords
  for (const row of rows) {
    const nameLower = row.name.toLowerCase();
    const keywordsLower = row.keywords.toLowerCase();
    if (nameLower.includes(normalized) || normalized.includes(nameLower.split(',')[0].trim())) {
      return row;
    }
    const tokens = normalized.split(/[\s,]+/).filter((t) => t.length >= 3);
    for (const token of tokens) {
      if (keywordsLower.includes(token)) {
        return row;
      }
    }
  }
  return null;
}

function generateUniqueOrderCode(db) {
  const checkStmt = db.prepare('SELECT 1 FROM orders WHERE order_code = ?');
  for (let i = 0; i < 20; i++) {
    const num = Math.floor(1000 + Math.random() * 9000);
    const code = `SN-2026-${num}`;
    if (!checkStmt.get(code)) return code;
  }
  return `SN-2026-${Date.now().toString().slice(-4)}`;
}

function createRequestHandler(db, options = {}) {
  const publicDir = options.publicDir || path.join(__dirname, '..', 'public');

  return async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = decodeURIComponent(reqUrl.pathname);
      const method = req.method || 'GET';

      // API Routes
      if (pathname.startsWith('/api/')) {
        if (method === 'GET' && pathname === '/api/health') {
          const count = db.prepare('SELECT COUNT(*) AS count FROM packages').get().count;
          return sendJson(res, 200, { ok: true, service: 'SentraNet API', packagesCount: count });
        }

        if (method === 'GET' && pathname === '/api/packages') {
          const rows = db.prepare('SELECT * FROM packages ORDER BY speed_mbps ASC').all();
          const packages = rows.map((row) => ({
            id: row.id,
            name: row.name,
            speedMbps: row.speed_mbps,
            priceIdr: row.price_idr,
            tagline: row.tagline,
            features: JSON.parse(row.features_json),
            isPopular: Boolean(row.is_popular),
            badgeLabel: row.badge_label,
          }));
          return sendJson(res, 200, { packages });
        }

        if (method === 'GET' && pathname === '/api/coverage') {
          const q = (reqUrl.searchParams.get('q') || '').trim();
          if (!q) {
            const suggestions = db
              .prepare('SELECT name, city, covered, odp_code, distance_m, next_slot FROM coverage_areas ORDER BY covered DESC, id ASC')
              .all()
              .map((r) => ({
                name: r.name,
                city: r.city,
                covered: Boolean(r.covered),
                odpCode: r.odp_code,
                distanceM: r.distance_m,
                nextSlot: r.next_slot,
              }));
            return sendJson(res, 200, { query: '', found: false, suggestions });
          }

          const match = findMatchingArea(db, q);
          if (match) {
            return sendJson(res, 200, {
              query: q,
              found: true,
              covered: Boolean(match.covered),
              area: match.name,
              city: match.city,
              odpCode: match.odp_code,
              distanceM: match.distance_m,
              nextSlot: match.next_slot,
            });
          }

          return sendJson(res, 200, {
            query: q,
            found: false,
            covered: false,
            area: q,
            city: null,
            odpCode: null,
            distanceM: null,
            nextSlot: null,
          });
        }

        if (method === 'POST' && pathname === '/api/orders') {
          const body = await readJsonBody(req);
          const packageId = String(body.packageId || body.paket || '50').trim();
          const customerName = String(body.customerName || body.nama || '').trim();
          const whatsapp = String(body.whatsapp || body.wa || '').trim();
          const email = String(body.email || '').trim();
          const address = String(body.address || body.alamat || '').trim();
          const installDate = String(body.installDate || body.tanggal || '').trim();
          const installSlot = String(body.installSlot || body.slot || '09.00 – 12.00 WIB').trim();

          if (!customerName || !whatsapp || !email || !address || !installDate) {
            return sendJson(res, 400, {
              error: 'Mohon lengkapi semua data pendaftaran yang wajib diisi.',
            });
          }

          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return sendJson(res, 400, { error: 'Format email tidak valid.' });
          }

          const pkg = db.prepare('SELECT * FROM packages WHERE id = ?').get(packageId);
          if (!pkg) {
            return sendJson(res, 400, { error: 'Paket internet yang dipilih tidak ditemukan.' });
          }

          const areaMatch = findMatchingArea(db, address);
          const odpCode = areaMatch && areaMatch.covered && areaMatch.odp_code
            ? areaMatch.odp_code
            : 'ODP-JKT-112';

          const tech = TECHNICIANS[Math.floor(Math.random() * TECHNICIANS.length)];
          const orderCode = generateUniqueOrderCode(db);
          const nowIso = new Date().toISOString();
          const initialStatus = 'TEKNISI_OTW';
          const timeline = buildTimeline(
            initialStatus,
            odpCode,
            tech.name,
            tech.id,
            `${installDate}, ${installSlot}`,
            nowIso
          );

          db.prepare(`
            INSERT INTO orders (
              order_code, package_id, customer_name, whatsapp, email, address,
              install_date, install_slot, odp_code, status, technician_name, technician_id,
              timeline_json, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            orderCode,
            pkg.id,
            customerName,
            whatsapp,
            email,
            address,
            installDate,
            installSlot,
            odpCode,
            initialStatus,
            tech.name,
            tech.id,
            JSON.stringify(timeline),
            nowIso,
            nowIso
          );

          return sendJson(res, 201, {
            ok: true,
            order: {
              orderCode,
              packageId: pkg.id,
              packageName: pkg.name,
              speedMbps: pkg.speed_mbps,
              priceIdr: pkg.price_idr,
              customerName,
              whatsapp,
              email,
              address,
              installDate,
              installSlot,
              odpCode,
              status: initialStatus,
              technicianName: tech.name,
              technicianId: tech.id,
              timeline,
              createdAt: nowIso,
            },
          });
        }

        if (method === 'GET' && pathname.startsWith('/api/orders/')) {
          const rawCode = pathname.slice('/api/orders/'.length).replace(/\/+$/, '');
          const orderCode = rawCode.trim().toUpperCase();
          if (!orderCode) {
            return sendJson(res, 400, { error: 'Kode pesanan wajib diisi.' });
          }

          const row = db
            .prepare(`
              SELECT o.*, p.name AS package_name, p.speed_mbps, p.price_idr
              FROM orders o
              JOIN packages p ON p.id = o.package_id
              WHERE UPPER(o.order_code) = ?
            `)
            .get(orderCode);

          if (!row) {
            return sendJson(res, 404, {
              error: `Pesanan dengan kode ${orderCode} tidak ditemukan.`,
            });
          }

          return sendJson(res, 200, {
            order: {
              orderCode: row.order_code,
              packageId: row.package_id,
              packageName: row.package_name,
              speedMbps: row.speed_mbps,
              priceIdr: row.price_idr,
              customerName: row.customer_name,
              address: row.address,
              installDate: row.install_date,
              installSlot: row.install_slot,
              odpCode: row.odp_code,
              status: row.status,
              technicianName: row.technician_name,
              technicianId: row.technician_id,
              timeline: JSON.parse(row.timeline_json),
              createdAt: row.created_at,
              updatedAt: row.updated_at,
            },
          });
        }

        if (method === 'POST' && /^\/api\/orders\/[^/]+\/advance$/.test(pathname)) {
          const orderCode = pathname.split('/')[3].trim().toUpperCase();
          const row = db
            .prepare('SELECT * FROM orders WHERE UPPER(order_code) = ?')
            .get(orderCode);

          if (!row) {
            return sendJson(res, 404, { error: 'Pesanan tidak ditemukan.' });
          }

          const keys = ORDER_STEPS.map((s) => s.key);
          const idx = keys.indexOf(row.status);
          const nextStatus = idx >= 0 && idx < keys.length - 1 ? keys[idx + 1] : keys[keys.length - 1];
          const updatedAt = new Date().toISOString();
          const timeline = buildTimeline(
            nextStatus,
            row.odp_code,
            row.technician_name || 'Raka Pratama',
            row.technician_id || 'TK-412',
            `${row.install_date}, ${row.install_slot}`,
            row.created_at
          );

          db.prepare('UPDATE orders SET status = ?, timeline_json = ?, updated_at = ? WHERE id = ?').run(
            nextStatus,
            JSON.stringify(timeline),
            updatedAt,
            row.id
          );

          return sendJson(res, 200, {
            ok: true,
            status: nextStatus,
            timeline,
            updatedAt,
          });
        }

        if (method === 'POST' && pathname === '/api/auth/login') {
          const body = await readJsonBody(req);
          const identifier = String(body.identifier || body.email || '').trim().toLowerCase();
          const password = String(body.password || '');

          if (!identifier || !password) {
            return sendJson(res, 400, { error: 'Email/ID Pelanggan dan kata sandi wajib diisi.' });
          }

          const customer = db
            .prepare('SELECT * FROM customers WHERE LOWER(email) = ? OR LOWER(customer_id) = ?')
            .get(identifier, identifier);

          if (!customer || !verifyPassword(password, customer.password_hash)) {
            return sendJson(res, 401, { error: 'Email/ID Pelanggan atau kata sandi salah.' });
          }

          const token = generateSessionToken();
          const expiresAt = Date.now() + SESSION_TTL_MS;
          db.prepare(
            'INSERT INTO sessions (token, customer_id, expires_at, created_at) VALUES (?, ?, ?, ?)'
          ).run(token, customer.customer_id, expiresAt, new Date().toISOString());

          return sendJson(
            res,
            200,
            {
              ok: true,
              customer: {
                customerId: customer.customer_id,
                name: customer.name,
                email: customer.email,
              },
            },
            {
              'Set-Cookie': `${SESSION_COOKIE}=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
            }
          );
        }

        if (method === 'POST' && pathname === '/api/auth/logout') {
          const cookies = parseCookies(req.headers.cookie);
          const token = cookies[SESSION_COOKIE];
          if (token) {
            db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
          }
          return sendJson(
            res,
            200,
            { ok: true },
            {
              'Set-Cookie': `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`,
            }
          );
        }

        if (method === 'GET' && pathname === '/api/dashboard') {
          const auth = getAuthenticatedCustomer(req, db);
          if (!auth) {
            return sendJson(res, 401, { error: 'Sesi tidak valid atau telah berakhir. Silakan login kembali.' });
          }

          const { customer } = auth;
          const pkg = db.prepare('SELECT * FROM packages WHERE id = ?').get(customer.package_id);
          const invoices = db
            .prepare('SELECT * FROM invoices WHERE customer_id = ? ORDER BY invoice_number DESC')
            .all(customer.customer_id)
            .map((inv) => ({
              invoiceNumber: inv.invoice_number,
              periodLabel: inv.period_label,
              amountIdr: inv.amount_idr,
              paymentMethod: inv.payment_method,
              status: inv.status,
              paidAt: inv.paid_at,
            }));

          return sendJson(res, 200, {
            customer: {
              customerId: customer.customer_id,
              name: customer.name,
              email: customer.email,
              address: customer.address,
              connectionStatus: customer.connection_status,
              uptimePct: customer.uptime_pct,
              wifiSsid: customer.wifi_ssid,
              wifiPassword: customer.wifi_password,
            },
            package: pkg
              ? {
                  id: pkg.id,
                  name: pkg.name,
                  speedMbps: pkg.speed_mbps,
                  priceIdr: pkg.price_idr,
                }
              : null,
            invoices,
          });
        }

        if (method === 'PATCH' && pathname === '/api/dashboard/wifi') {
          const auth = getAuthenticatedCustomer(req, db);
          if (!auth) {
            return sendJson(res, 401, { error: 'Sesi tidak valid. Silakan login kembali.' });
          }

          const body = await readJsonBody(req);
          const wifiSsid = String(body.wifiSsid ?? auth.customer.wifi_ssid).trim();
          const wifiPassword = String(body.wifiPassword ?? auth.customer.wifi_password).trim();

          if (wifiSsid.length < 3 || wifiSsid.length > 32) {
            return sendJson(res, 400, { error: 'Nama Wi-Fi (SSID) harus 3–32 karakter.' });
          }
          if (wifiPassword.length < 8 || wifiPassword.length > 64) {
            return sendJson(res, 400, { error: 'Kata sandi Wi-Fi minimal 8 karakter.' });
          }

          db.prepare('UPDATE customers SET wifi_ssid = ?, wifi_password = ? WHERE customer_id = ?').run(
            wifiSsid,
            wifiPassword,
            auth.customer.customer_id
          );

          return sendJson(res, 200, {
            ok: true,
            wifiSsid,
            wifiPassword,
            message: 'Pengaturan Wi-Fi berhasil diperbarui dan disinkronkan ke perangkat ONT.',
          });
        }

        return sendJson(res, 404, { error: 'Endpoint API tidak ditemukan.' });
      }

      // Static & HTML Page Serving
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }

      const normalizedPath = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
      let relativeFile = PAGE_ALIASES[normalizedPath];

      if (!relativeFile) {
        relativeFile = normalizedPath.replace(/^\/+/, '');
      }

      const safeRoot = path.resolve(publicDir);
      const targetPath = path.resolve(safeRoot, relativeFile);
      if (!targetPath.startsWith(safeRoot + path.sep) && targetPath !== safeRoot) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      if (!fs.existsSync(targetPath) || fs.statSync(targetPath).isDirectory()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('404 Not Found');
        return;
      }

      const ext = path.extname(targetPath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const content = fs.readFileSync(targetPath);

      res.writeHead(200, { 'Content-Type': contentType });
      if (method === 'HEAD') {
        res.end();
      } else {
        res.end(content);
      }
    } catch (err) {
      const status = err.statusCode || 500;
      sendJson(res, status, { error: err.message || 'Terjadi kesalahan pada server.' });
    }
  };
}

function createApp(db, options = {}) {
  return http.createServer(createRequestHandler(db, options));
}

module.exports = { createApp, createRequestHandler };
