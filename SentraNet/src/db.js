'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { hashPassword } = require('./auth');

const ORDER_STEPS = [
  {
    key: 'PESANAN_MASUK',
    title: 'Pesanan Masuk',
    description: 'Data pelanggan dan paket telah terverifikasi.',
  },
  {
    key: 'ALOKASI_ODP',
    title: 'Alokasi ODP',
    description: 'Port ODP siap digunakan untuk penarikan kabel.',
  },
  {
    key: 'TEKNISI_OTW',
    title: 'Teknisi OTW',
    description: 'Teknisi dalam perjalanan sesuai jadwal pemasangan.',
  },
  {
    key: 'AKTIF',
    title: 'Aktif & Uji',
    description: 'Router aktif dan kecepatan simetris diverifikasi.',
  },
];

function createDatabase(dbPath) {
  const resolvedPath = dbPath || path.join(__dirname, '..', 'data', 'sentranet.db');
  if (resolvedPath !== ':memory:') {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  }

  const db = new DatabaseSync(resolvedPath);
  if (resolvedPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec('PRAGMA foreign_keys = ON;');

  initSchema(db);
  seedData(db);

  return db;
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS packages (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      speed_mbps INTEGER NOT NULL,
      price_idr INTEGER NOT NULL,
      tagline TEXT NOT NULL,
      features_json TEXT NOT NULL,
      is_popular INTEGER NOT NULL DEFAULT 0,
      badge_label TEXT
    );

    CREATE TABLE IF NOT EXISTS coverage_areas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      city TEXT NOT NULL,
      keywords TEXT NOT NULL,
      covered INTEGER NOT NULL,
      odp_code TEXT,
      distance_m INTEGER,
      next_slot TEXT
    );

    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_code TEXT UNIQUE NOT NULL,
      package_id TEXT NOT NULL,
      customer_name TEXT NOT NULL,
      whatsapp TEXT NOT NULL,
      email TEXT NOT NULL,
      address TEXT NOT NULL,
      install_date TEXT NOT NULL,
      install_slot TEXT NOT NULL,
      odp_code TEXT NOT NULL,
      status TEXT NOT NULL,
      technician_name TEXT,
      technician_id TEXT,
      timeline_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (package_id) REFERENCES packages(id)
    );

    CREATE TABLE IF NOT EXISTS customers (
      customer_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      address TEXT NOT NULL,
      package_id TEXT NOT NULL,
      connection_status TEXT NOT NULL,
      uptime_pct TEXT NOT NULL,
      wifi_ssid TEXT NOT NULL,
      wifi_password TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (package_id) REFERENCES packages(id)
    );

    CREATE TABLE IF NOT EXISTS invoices (
      invoice_number TEXT PRIMARY KEY,
      customer_id TEXT NOT NULL,
      period_label TEXT NOT NULL,
      amount_idr INTEGER NOT NULL,
      payment_method TEXT NOT NULL,
      status TEXT NOT NULL,
      paid_at TEXT,
      FOREIGN KEY (customer_id) REFERENCES customers(customer_id)
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      customer_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (customer_id) REFERENCES customers(customer_id)
    );
  `);
}

function seedData(db) {
  const pkgCount = db.prepare('SELECT COUNT(*) AS count FROM packages').get().count;
  if (pkgCount === 0) {
    const insertPkg = db.prepare(`
      INSERT INTO packages (id, name, speed_mbps, price_idr, tagline, features_json, is_popular, badge_label)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertPkg.run(
      '30',
      'Sentra 30',
      30,
      249000,
      'Pas untuk apartemen atau 2–3 perangkat aktif.',
      JSON.stringify([
        'Upload & download simetris 30 Mbps',
        'Unlimited kuota tanpa FUP',
        'Gratis router Wi-Fi Dual-Band',
      ]),
      0,
      '30 Mbps'
    );

    insertPkg.run(
      '50',
      'Sentra 50',
      50,
      329000,
      'Ideal untuk WFH, video meeting, dan 4–6 perangkat.',
      JSON.stringify([
        'Upload & download simetris 50 Mbps',
        'Prioritas routing untuk Zoom & Meet',
        'Gratis biaya instalasi Rp 250.000',
      ]),
      1,
      'Paling Populer'
    );

    insertPkg.run(
      '100',
      'Sentra 100',
      100,
      499000,
      'Untuk rumah besar, kreator konten, dan gaming.',
      JSON.stringify([
        'Upload & download simetris 100 Mbps',
        'Perangkat ONT Wi-Fi 6 berjangkauan luas',
        'Dukungan teknis prioritas 24/7',
      ]),
      0,
      '100 Mbps'
    );
  }

  const areaCount = db.prepare('SELECT COUNT(*) AS count FROM coverage_areas').get().count;
  if (areaCount === 0) {
    const insertArea = db.prepare(`
      INSERT INTO coverage_areas (name, city, keywords, covered, odp_code, distance_m, next_slot)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    const areas = [
      ['Kemang, Jakarta Selatan', 'Jakarta Selatan', 'kemang bangka mampang prapatan kemang timur kemang raya jakarta selatan', 1, 'ODP-JKS-104', 35, 'Besok pukul 09.00–12.00'],
      ['Kebayoran Baru, Jakarta Selatan', 'Jakarta Selatan', 'kebayoran baru senopati dharmawangsa blok m jakarta selatan', 1, 'ODP-JKS-201', 25, 'Besok pukul 09.00–12.00'],
      ['Menteng, Jakarta Pusat', 'Jakarta Pusat', 'menteng cikini gondangdia jakarta pusat', 1, 'ODP-JKP-012', 30, 'Besok pukul 13.00–16.00'],
      ['Kelapa Gading, Jakarta Utara', 'Jakarta Utara', 'kelapa gading sunter jakarta utara', 1, 'ODP-JKU-055', 45, 'Besok pukul 13.00–16.00'],
      ['Dago, Bandung', 'Bandung', 'dago coblong ir h juanda bandung', 1, 'ODP-BDG-028', 42, 'Besok pukul 09.00–12.00'],
      ['Setiabudi, Bandung', 'Bandung', 'setiabudi ciumbuleuit lembang bandung', 1, 'ODP-BDG-061', 50, 'Besok pukul 13.00–16.00'],
      ['Gubeng, Surabaya', 'Surabaya', 'gubeng kertajaya dharmawangsa surabaya', 1, 'ODP-SBY-019', 28, 'Besok pukul 09.00–12.00'],
      ['Citraland, Surabaya', 'Surabaya', 'citraland sambikerep surabaya barat', 1, 'ODP-SBY-084', 38, 'Besok pukul 16.00–18.00'],
      ['Cikarang Baru, Bekasi', 'Bekasi', 'cikarang baru jababeka bekasi', 0, null, null, null],
      ['Sawangan, Depok', 'Depok', 'sawangan bojongsari depok', 0, null, null, null],
    ];

    for (const area of areas) {
      insertArea.run(...area);
    }
  }

  const orderCount = db.prepare('SELECT COUNT(*) AS count FROM orders').get().count;
  if (orderCount === 0) {
    const insertOrder = db.prepare(`
      INSERT INTO orders (
        order_code, package_id, customer_name, whatsapp, email, address,
        install_date, install_slot, odp_code, status, technician_name, technician_id,
        timeline_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const timeline8841 = [
      {
        key: 'PESANAN_MASUK',
        title: 'Pesanan Masuk',
        description: 'Data pelanggan dan paket telah terverifikasi.',
        state: 'done',
        timestamp: '09:15',
      },
      {
        key: 'ALOKASI_ODP',
        title: 'Alokasi ODP',
        description: 'Port ODP-JKS-104 siap digunakan untuk penarikan kabel.',
        state: 'done',
        timestamp: '09:40',
      },
      {
        key: 'TEKNISI_OTW',
        title: 'Teknisi OTW',
        description: 'Raka Pratama (ID: TK-412) dijadwalkan besok 09.00–12.00.',
        state: 'active',
        timestamp: 'Berlangsung',
      },
      {
        key: 'AKTIF',
        title: 'Aktif & Uji',
        description: 'Router aktif dan kecepatan simetris diverifikasi.',
        state: 'pending',
        timestamp: 'Menunggu',
      },
    ];

    const nowIso = '2026-12-04T09:15:00+07:00';
    insertOrder.run(
      'SN-2026-8841',
      '50',
      'Nadia Kusuma',
      '0812-8490-3312',
      'nadia.kusuma@gmail.com',
      'Jl. Kemang Timur No. 18B, Bangka, Mampang Prapatan, Jakarta Selatan',
      '2026-12-05',
      '09.00 – 12.00 WIB',
      'ODP-JKS-104',
      'TEKNISI_OTW',
      'Raka Pratama',
      'TK-412',
      JSON.stringify(timeline8841),
      nowIso,
      '2026-12-04T09:40:00+07:00'
    );

    const timeline7702 = [
      {
        key: 'PESANAN_MASUK',
        title: 'Pesanan Masuk',
        description: 'Data pelanggan dan paket telah terverifikasi.',
        state: 'done',
        timestamp: '10:05',
      },
      {
        key: 'ALOKASI_ODP',
        title: 'Alokasi ODP',
        description: 'Port ODP-BDG-028 siap digunakan untuk penarikan kabel.',
        state: 'done',
        timestamp: '10:30',
      },
      {
        key: 'TEKNISI_OTW',
        title: 'Teknisi OTW',
        description: 'Dimas Wijaya (ID: TK-219) tiba di lokasi pelanggan.',
        state: 'done',
        timestamp: '13:15',
      },
      {
        key: 'AKTIF',
        title: 'Aktif & Uji',
        description: 'Router aktif dan kecepatan simetris 100/100 Mbps terverifikasi.',
        state: 'done',
        timestamp: '14:00',
      },
    ];

    insertOrder.run(
      'SN-2026-7702',
      '100',
      'Bima Prasetyo',
      '0813-2201-9981',
      'bima.prasetyo@example.com',
      'Jl. Ir. H. Juanda No. 45, Dago, Bandung',
      '2026-12-03',
      '13.00 – 16.00 WIB',
      'ODP-BDG-028',
      'AKTIF',
      'Dimas Wijaya',
      'TK-219',
      JSON.stringify(timeline7702),
      '2026-12-03T10:05:00+07:00',
      '2026-12-03T14:00:00+07:00'
    );
  }

  const custCount = db.prepare('SELECT COUNT(*) AS count FROM customers').get().count;
  if (custCount === 0) {
    const insertCust = db.prepare(`
      INSERT INTO customers (
        customer_id, name, email, password_hash, address, package_id,
        connection_status, uptime_pct, wifi_ssid, wifi_password, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertCust.run(
      'ID-99204',
      'Nadia Kusuma',
      'nadia.kusuma@gmail.com',
      hashPassword('sentranet2026'),
      'Jl. Kemang Timur No. 18B, Jakarta Selatan',
      '50',
      'ONLINE',
      '99.98%',
      'Sentra_Kemang5G',
      'KemangFiber#50',
      '2026-10-01T08:00:00+07:00'
    );

    const insertInvoice = db.prepare(`
      INSERT INTO invoices (invoice_number, customer_id, period_label, amount_idr, payment_method, status, paid_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    insertInvoice.run('INV-202612-8841', 'ID-99204', 'Desember 2026', 329000, 'Virtual Account BCA', 'LUNAS', '02 Des');
    insertInvoice.run('INV-202611-7712', 'ID-99204', 'November 2026', 329000, 'QRIS', 'LUNAS', '02 Nov');
  }
}

function buildTimeline(status, odpCode, techName, techId, installSlot, createdAt) {
  const stepIndex = ORDER_STEPS.findIndex((s) => s.key === status);
  const activeIdx = stepIndex === -1 ? 0 : stepIndex;
  const dt = createdAt ? new Date(createdAt) : new Date();
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');

  return ORDER_STEPS.map((step, idx) => {
    let state = 'pending';
    let timestamp = 'Menunggu';
    let description = step.description;

    if (idx < activeIdx || (status === 'AKTIF' && idx === 3)) {
      state = 'done';
      const stepDate = new Date(dt.getTime() + idx * 25 * 60000);
      timestamp = `${String(stepDate.getHours()).padStart(2, '0')}:${String(stepDate.getMinutes()).padStart(2, '0')}`;
    } else if (idx === activeIdx) {
      state = 'active';
      timestamp = 'Berlangsung';
    }

    if (step.key === 'PESANAN_MASUK' && idx <= activeIdx) {
      timestamp = `${hh}:${mm}`;
    } else if (step.key === 'ALOKASI_ODP') {
      description = `Port ${odpCode} siap digunakan untuk penarikan kabel.`;
    } else if (step.key === 'TEKNISI_OTW') {
      description = `${techName} (ID: ${techId}) dijadwalkan ${installSlot}.`;
    }

    return {
      key: step.key,
      title: step.title,
      description,
      state,
      timestamp,
    };
  });
}

module.exports = {
  ORDER_STEPS,
  createDatabase,
  buildTimeline,
};
