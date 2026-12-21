'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createDatabase } = require('../src/db');
const { createRequestHandler } = require('../src/app');

function request(handler, method, url, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = url;
    req.headers = { host: '127.0.0.1:3000', ...headers };
    req.destroy = () => {};

    const resHeaders = {};
    const chunks = [];
    const res = {
      statusCode: 200,
      writeHead(code, hdrs = {}) {
        this.statusCode = code;
        for (const [k, v] of Object.entries(hdrs)) {
          resHeaders[k.toLowerCase()] = v;
        }
      },
      end(chunk) {
        if (chunk !== undefined && chunk !== null) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        }
        const rawBody = Buffer.concat(chunks).toString('utf8');
        resolve({
          status: this.statusCode,
          headers: resHeaders,
          text: rawBody,
          json() {
            return JSON.parse(rawBody);
          },
        });
      },
    };

    Promise.resolve(handler(req, res)).catch(reject);

    queueMicrotask(() => {
      if (body !== null && body !== undefined) {
        const serialized = typeof body === 'string' ? body : JSON.stringify(body);
        req.emit('data', Buffer.from(serialized));
      }
      req.emit('end');
    });
  });
}

describe('SentraNet Backend API & Page Serving', () => {
  let db;
  let handler;

  before(() => {
    db = createDatabase(':memory:');
    handler = createRequestHandler(db, { publicDir: path.join(__dirname, '..', 'public') });
  });

  after(() => {
    db.close();
  });

  it('serves health check and seeded internet packages', async () => {
    const healthRes = await request(handler, 'GET', '/api/health');
    assert.equal(healthRes.status, 200);
    const health = healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.packagesCount, 3);

    const pkgRes = await request(handler, 'GET', '/api/packages');
    assert.equal(pkgRes.status, 200);
    const { packages } = pkgRes.json();
    assert.equal(packages.length, 3);
    assert.deepEqual(
      packages.map((p) => p.id),
      ['30', '50', '100']
    );
    assert.equal(packages[1].isPopular, true);
  });

  it('checks fiber coverage for covered, uncovered, and unknown areas', async () => {
    const kemang = (await request(handler, 'GET', '/api/coverage?q=Kemang')).json();
    assert.equal(kemang.found, true);
    assert.equal(kemang.covered, true);
    assert.equal(kemang.odpCode, 'ODP-JKS-104');

    const cikarang = (await request(handler, 'GET', '/api/coverage?q=Cikarang')).json();
    assert.equal(cikarang.found, true);
    assert.equal(cikarang.covered, false);

    const unknown = (await request(handler, 'GET', '/api/coverage?q=Mars%20Colony')).json();
    assert.equal(unknown.found, false);
    assert.equal(unknown.covered, false);
  });

  it('validates and creates a new installation order, tracks it, and advances status', async () => {
    const badRes = await request(handler, 'POST', '/api/orders', {
      headers: { 'content-type': 'application/json' },
      body: { packageId: '50', customerName: '' },
    });
    assert.equal(badRes.status, 400);

    const createRes = await request(handler, 'POST', '/api/orders', {
      headers: { 'content-type': 'application/json' },
      body: {
        packageId: '100',
        customerName: 'Rina Marlina',
        whatsapp: '0812-1111-2222',
        email: 'rina@example.com',
        address: 'Jl. Dago Pakar No. 8, Bandung',
        installDate: '2026-12-06',
        installSlot: '13.00 – 16.00 WIB',
      },
    });
    assert.equal(createRes.status, 201);
    const { order } = createRes.json();
    assert.match(order.orderCode, /^SN-2026-\d{4}$/);
    assert.equal(order.packageId, '100');
    assert.equal(order.odpCode, 'ODP-BDG-028');
    assert.equal(order.timeline.length, 4);

    const trackRes = await request(handler, 'GET', `/api/orders/${order.orderCode}`);
    assert.equal(trackRes.status, 200);
    const tracked = trackRes.json();
    assert.equal(tracked.order.customerName, 'Rina Marlina');

    const advRes = await request(handler, 'POST', `/api/orders/${order.orderCode}/advance`);
    assert.equal(advRes.status, 200);
    const advData = advRes.json();
    assert.equal(advData.status, 'AKTIF');
  });

  it('returns 404 for unknown order codes and 200 for seeded SN-2026-8841', async () => {
    const okRes = await request(handler, 'GET', '/api/orders/sn-2026-8841');
    assert.equal(okRes.status, 200);
    const { order } = okRes.json();
    assert.equal(order.orderCode, 'SN-2026-8841');

    const missRes = await request(handler, 'GET', '/api/orders/SN-9999-0000');
    assert.equal(missRes.status, 404);
  });

  it('authenticates customer, reads dashboard, updates Wi-Fi settings, and logs out', async () => {
    const unauth = await request(handler, 'GET', '/api/dashboard');
    assert.equal(unauth.status, 401);

    const badLogin = await request(handler, 'POST', '/api/auth/login', {
      headers: { 'content-type': 'application/json' },
      body: { identifier: 'nadia.kusuma@gmail.com', password: 'wrong' },
    });
    assert.equal(badLogin.status, 401);

    const loginRes = await request(handler, 'POST', '/api/auth/login', {
      headers: { 'content-type': 'application/json' },
      body: { identifier: 'ID-99204', password: 'sentranet2026' },
    });
    assert.equal(loginRes.status, 200);
    const setCookie = loginRes.headers['set-cookie'];
    assert.ok(setCookie && setCookie.includes('sentranet_session='));
    const cookieHeader = setCookie.split(';')[0];

    const dashRes = await request(handler, 'GET', '/api/dashboard', {
      headers: { cookie: cookieHeader },
    });
    assert.equal(dashRes.status, 200);
    const dash = dashRes.json();
    assert.equal(dash.customer.customerId, 'ID-99204');
    assert.equal(dash.invoices.length, 2);

    const wifiRes = await request(handler, 'PATCH', '/api/dashboard/wifi', {
      headers: {
        'content-type': 'application/json',
        cookie: cookieHeader,
      },
      body: {
        wifiSsid: 'Sentra_Kemang6G',
        wifiPassword: 'NewSecurePassword99',
      },
    });
    assert.equal(wifiRes.status, 200);

    const dashAfter = (
      await request(handler, 'GET', '/api/dashboard', {
        headers: { cookie: cookieHeader },
      })
    ).json();
    assert.equal(dashAfter.customer.wifiSsid, 'Sentra_Kemang6G');
    assert.equal(dashAfter.customer.wifiPassword, 'NewSecurePassword99');

    const logoutRes = await request(handler, 'POST', '/api/auth/logout', {
      headers: { cookie: cookieHeader },
    });
    assert.equal(logoutRes.status, 200);

    const dashAfterLogout = await request(handler, 'GET', '/api/dashboard', {
      headers: { cookie: cookieHeader },
    });
    assert.equal(dashAfterLogout.status, 401);
  });

  it('serves all HTML pages, assets, and blocks path traversal', async () => {
    const routes = [
      '/',
      '/cek-area',
      '/daftar',
      '/sukses',
      '/lacak',
      '/login',
      '/dashboard',
      '/01-home-landing/01_Home_Landing.html',
      '/02-modal-cek-area/02_Modal_Cek_Area.html',
      '/03-form-pendaftaran/03_Form_Pendaftaran.html',
      '/04-order-success/04_Order_Success.html',
      '/05-cek-status-order/05_Cek_Status_Order.html',
      '/06-login-pelanggan/06_Login_Pelanggan.html',
      '/07-dashboard-pelanggan/07_Dashboard_Pelanggan.html',
      '/assets/animations.css',
      '/assets/cartoon_hero.css',
      '/assets/icon_sentranet.png',
      '/assets/ui.js',
      '/assets/hero_fiber_home.svg',
    ];

    for (const route of routes) {
      const res = await request(handler, 'GET', route);
      assert.equal(res.status, 200, `Expected 200 for ${route}`);
    }

    const traversal = await request(handler, 'GET', '/../package.json');
    assert.ok(traversal.status === 403 || traversal.status === 404);
  });
});
