#!/usr/bin/env node
/**
 * Generic Homepage (gethomepage.dev) YAML -> Imprint Desk SQLite migrator.
 * Imports services.yaml, bookmarks.yaml, and Open-Meteo coordinates from widgets.yaml
 * while strictly keeping widget API credentials out of the SQLite database.
 *
 * Usage:
 *   node scripts/migrate-homepage.mjs \
 *     --services /path/to/services.yaml \
 *     --bookmarks /path/to/bookmarks.yaml \
 *     --widgets /path/to/widgets.yaml \
 *     --db ./data/imprint.db \
 *     [--dry-run]
 */
import { readFileSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const YAML = require('../apps/desk/server/node_modules/yaml');

function getArg(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : '';
}

const servicesPath = getArg('--services');
const bookmarksPath = getArg('--bookmarks');
const widgetsPath = getArg('--widgets');
const dbPath = getArg('--db') || './data/imprint.db';
const dryRun = process.argv.includes('--dry-run');

function guessAdapter(name, widgetType, href) {
  const s = `${name} ${widgetType || ''} ${href || ''}`.toLowerCase();
  if (s.includes('emby')) return 'emby';
  if (s.includes('immich')) return 'immich';
  if (s.includes('moviepilot')) return 'moviepilot';
  if (s.includes('qbittorrent')) return 'qbittorrent';
  if (s.includes('transmission')) return 'transmission';
  if (s.includes('npm') || s.includes('nginx proxy')) return 'npm';
  if (s.includes('unraid')) return 'unraid';
  if (s.includes('beszel')) return 'beszel';
  if (s.includes('new api') || s.includes('new-api')) return 'newapi';
  if (s.includes('openlist')) return 'openlist';
  if (s.includes('hermes')) return 'hermes';
  return 'http-ping';
}

const groups = [];
if (servicesPath && existsSync(servicesPath)) {
  const parsed = YAML.parse(readFileSync(servicesPath, 'utf8'));
  if (Array.isArray(parsed)) {
    for (const block of parsed) {
      if (!block || typeof block !== 'object') continue;
      for (const [groupName, list] of Object.entries(block)) {
        if (!Array.isArray(list)) continue;
        const items = [];
        for (const entry of list) {
          if (!entry || typeof entry !== 'object') continue;
          for (const [svcName, cfg] of Object.entries(entry)) {
            if (!cfg || typeof cfg !== 'object') continue;
            // Skip legacy Homepage self-entry when migrating
            if (svcName.trim().toLowerCase() === 'homepage') continue;
            const href = String(cfg.href || '');
            const isWeb = /^https?:\/\/(?!10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.|127\.|localhost)/i.test(href);
            const rawIcon = String(cfg.icon || '').trim();
            const iconVal = rawIcon.startsWith('http')
              ? rawIcon
              : rawIcon.replace(/\.(png|svg|ico)$/i, '').replace(/^(mdi-|si-)/, '');
            items.push({
              name: svcName.trim(),
              icon: iconVal,
              description: String(cfg.description || ''),
              lanUrl: href,
              wanUrl: isWeb ? href : '',
              kind: isWeb ? 'web' : 'lan',
              wanAvailable: isWeb,
              adapterType: guessAdapter(svcName, cfg.widget?.type, href),
            });
          }
        }
        if (items.length > 0) groups.push({ name: groupName.trim(), items });
      }
    }
  }
}

const bookmarkItems = [];
if (bookmarksPath && existsSync(bookmarksPath)) {
  const parsed = YAML.parse(readFileSync(bookmarksPath, 'utf8'));
  if (Array.isArray(parsed)) {
    for (const block of parsed) {
      if (!block || typeof block !== 'object') continue;
      for (const [catName, list] of Object.entries(block)) {
        if (!Array.isArray(list)) continue;
        for (const entry of list) {
          if (!entry || typeof entry !== 'object') continue;
          for (const [bmName, arr] of Object.entries(entry)) {
            const first = Array.isArray(arr) ? arr[0] : arr;
            const href = String(first?.href || '');
            if (!href) continue;
            const rawIcon = String(first?.icon || '').trim();
            const iconVal = rawIcon.startsWith('http')
              ? rawIcon
              : rawIcon.startsWith('si-')
                ? rawIcon.slice(3)
                : '';
            bookmarkItems.push({
              name: bmName.trim(),
              icon: iconVal,
              description: catName.trim(),
              lanUrl: href,
              wanUrl: href,
              kind: 'web',
              wanAvailable: true,
              adapterType: 'none',
            });
          }
        }
      }
    }
  }
}

if (bookmarkItems.length > 0) {
  groups.push({ name: '高频日常', items: bookmarkItems });
}

let weatherLat = null;
let weatherLon = null;
if (widgetsPath && existsSync(widgetsPath)) {
  const parsed = YAML.parse(readFileSync(widgetsPath, 'utf8'));
  if (Array.isArray(parsed)) {
    for (const w of parsed) {
      if (w?.openmeteo) {
        weatherLat = Number(w.openmeteo.latitude);
        weatherLon = Number(w.openmeteo.longitude);
      }
    }
  }
}

console.log(`Parsed ${groups.length} groups, ${groups.reduce((s, g) => s + g.items.length, 0)} items.`);
if (dryRun) {
  console.log(JSON.stringify({ groups: groups.map((g) => ({ name: g.name, count: g.items.length })), weather: weatherLat !== null ? { lat: weatherLat, lon: weatherLon } : null }, null, 2));
  process.exit(0);
}

const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
const now = Date.now();
db.exec('BEGIN');
try {
  db.exec('DELETE FROM services; DELETE FROM service_groups;');
  const insGroup = db.prepare('INSERT INTO service_groups (id, name, sort_order, created_at) VALUES (?, ?, ?, ?)');
  const insSvc = db.prepare(
    `INSERT INTO services
      (id, group_id, name, icon, description, lan_url, wan_url, kind, wan_available, adapter_type, adapter_config_json, sort_order, enabled, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, 1, ?)`
  );
  groups.forEach((g, gi) => {
    const gid = randomUUID();
    insGroup.run(gid, g.name, gi, now);
    g.items.forEach((it, si) => {
      insSvc.run(randomUUID(), gid, it.name, it.icon || '', it.description, it.lanUrl, it.wanUrl, it.kind, it.wanAvailable ? 1 : 0, it.adapterType, si, now);
    });
  });
  if (Number.isFinite(weatherLat) && Number.isFinite(weatherLon)) {
    const upsert = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    upsert.run('weatherLat', String(weatherLat));
    upsert.run('weatherLon', String(weatherLon));
  }
  db.exec('COMMIT');
  console.log(`Migration committed cleanly to ${dbPath}`);
} catch (err) {
  db.exec('ROLLBACK');
  console.error('Migration failed:', err);
  process.exit(1);
} finally {
  db.close();
}
