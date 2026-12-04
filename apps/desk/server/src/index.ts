import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { loadConfig } from './config.js';
import { DeskDatabase } from './db/database.js';
import { TelemetryHub } from './telemetry/hub.js';
import { createApp } from './app.js';
import { attachAgentWebSocketProxy } from './agent/hermes-proxy.js';

const config = loadConfig();
const db = new DeskDatabase(join(config.dataDir, 'imprint.db'), config);
const telemetry = new TelemetryHub(config, db);
telemetry.start();

const app = createApp({ config, db, telemetry });

const server = serve(
  {
    fetch: app.fetch,
    hostname: config.bindHost,
    port: config.port,
  },
  (info) => {
    console.log(`[imprint-desk] listening on http://${info.address}:${info.port}`);
  }
);

const wss = attachAgentWebSocketProxy(server, config);

const shutdown = () => {
  telemetry.stop();
  wss.close();
  server.close();
  db.close();
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
