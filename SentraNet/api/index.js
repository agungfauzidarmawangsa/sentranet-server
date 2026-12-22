'use strict';

const path = require('node:path');
const { createDatabase } = require('../src/db');
const { createRequestHandler } = require('../src/app');

// In-memory SQLite: sample data is recreated when this function instance starts.
// Orders, sessions, and Wi-Fi changes are temporary and are not durable.
const db = createDatabase(':memory:');

const handler = createRequestHandler(db, {
  publicDir: path.join(process.cwd(), 'public'),
});

module.exports = async function vercelHandler(req, res) {
  // vercel.json forwards the original URL path in the `route` query parameter.
  const rewrittenUrl = new URL(
    req.url || '/',
    `http://${req.headers.host || 'localhost'}`
  );

  const originalPath = rewrittenUrl.searchParams.get('route') || '/';
  rewrittenUrl.searchParams.delete('route');

  const remainingQuery = rewrittenUrl.searchParams.toString();
  req.url = originalPath + (remainingQuery ? `?${remainingQuery}` : '');

  return handler(req, res);
};
