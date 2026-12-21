'use strict';

const path = require('node:path');
const { createDatabase } = require('./src/db');
const { createApp } = require('./src/app');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';

const db = createDatabase(process.env.DB_PATH || path.join(__dirname, 'data', 'sentranet.db'));
const app = createApp(db, { publicDir: path.join(__dirname, 'public') });

app.listen(PORT, HOST, () => {
  console.log(`SentraNet server berjalan di http://${HOST}:${PORT}`);
});
