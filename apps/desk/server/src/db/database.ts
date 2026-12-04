import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { AppConfig } from '../config.js';

export type ServiceKind = 'lan' | 'web';

export type AdapterType =
  | 'none'
  | 'http-ping'
  | 'emby'
  | 'immich'
  | 'moviepilot'
  | 'qbittorrent'
  | 'transmission'
  | 'npm'
  | 'unraid'
  | 'beszel'
  | 'newapi'
  | 'openlist'
  | 'hermes';

export interface ServiceGroupRow {
  id: string;
  name: string;
  sortOrder: number;
  createdAt: number;
}

export interface ServiceItemRow {
  id: string;
  groupId: string;
  name: string;
  icon: string;
  description: string;
  lanUrl: string;
  wanUrl: string;
  kind: ServiceKind;
  wanAvailable: boolean;
  adapterType: AdapterType;
  adapterConfig: Record<string, unknown>;
  sortOrder: number;
  enabled: boolean;
  createdAt: number;
}

export interface GroupWithServices extends ServiceGroupRow {
  items: ServiceItemRow[];
}

export interface SiteSettings {
  siteTitle: string;
  siteEdition: string;
  weatherLat: number;
  weatherLon: number;
  weatherLabel: string;
  agentDisplayName: string;
  defaultTheme: 'day' | 'dark';
  searchEngines: Array<{ id: string; label: string; urlTemplate: string }>;
}

export interface BackupPayload {
  version: 1;
  exportedAt: string;
  settings: SiteSettings;
  groups: Array<{
    id: string;
    name: string;
    sortOrder: number;
    items: Array<Omit<ServiceItemRow, 'groupId' | 'createdAt'>>;
  }>;
}

const DEFAULT_ENGINES = [
  { id: 'google', label: 'Google', urlTemplate: 'https://www.google.com/search?q={q}' },
  { id: 'github', label: 'GitHub', urlTemplate: 'https://github.com/search?q={q}' },
  { id: 'bilibili', label: 'Bilibili', urlTemplate: 'https://search.bilibili.com/all?keyword={q}' },
];

export class DeskDatabase {
  public readonly db: DatabaseSync;

  constructor(dbPath: string, private readonly config: AppConfig) {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.migrate();
    this.seedIfEmpty();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS service_groups (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS services (
        id TEXT PRIMARY KEY,
        group_id TEXT NOT NULL REFERENCES service_groups(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        icon TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        lan_url TEXT NOT NULL DEFAULT '',
        wan_url TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL DEFAULT 'lan',
        wan_available INTEGER NOT NULL DEFAULT 0,
        adapter_type TEXT NOT NULL DEFAULT 'none',
        adapter_config_json TEXT NOT NULL DEFAULT '{}',
        sort_order INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_services_group ON services(group_id, sort_order);
    `);

    // Backward-compatible schema evolution for existing SQLite databases
    const cols = this.db.prepare('PRAGMA table_info(services)').all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'icon')) {
      this.db.exec("ALTER TABLE services ADD COLUMN icon TEXT NOT NULL DEFAULT '';");
    }
  }

  private seedIfEmpty(): void {
    const countRow = this.db.prepare('SELECT COUNT(*) AS c FROM service_groups').get() as { c: number };
    if (countRow.c > 0) return;

    const now = Date.now();
    this.saveSettings({
      siteTitle: this.config.siteTitle,
      siteEdition: this.config.siteEdition,
      weatherLat: this.config.weatherLat,
      weatherLon: this.config.weatherLon,
      weatherLabel: this.config.weatherLabel,
      agentDisplayName: this.config.agentDisplayName,
      defaultTheme: 'day',
      searchEngines: DEFAULT_ENGINES,
    });

    const demoGroups: Array<{
      name: string;
      items: Array<Partial<ServiceItemRow> & { name: string }>;
    }> = [
      {
        name: 'Media & Library',
        items: [
          { name: 'Media Server', icon: 'emby', lanUrl: 'http://localhost:8096', wanUrl: '', kind: 'lan', wanAvailable: false, adapterType: 'emby' },
          { name: 'Photo Archive', icon: 'immich', lanUrl: 'http://localhost:2283', wanUrl: '', kind: 'lan', wanAvailable: false, adapterType: 'immich' },
          { name: 'Download Client', icon: 'qbittorrent', lanUrl: 'http://localhost:8080', wanUrl: '', kind: 'lan', wanAvailable: false, adapterType: 'qbittorrent' },
        ],
      },
      {
        name: 'Infrastructure',
        items: [
          { name: 'NAS Console', icon: 'unraid', lanUrl: 'http://localhost', wanUrl: '', kind: 'lan', wanAvailable: false, adapterType: 'unraid' },
          { name: 'Reverse Proxy', icon: 'nginx-proxy-manager', lanUrl: 'http://localhost:81', wanUrl: '', kind: 'lan', wanAvailable: false, adapterType: 'npm' },
          { name: 'Fleet Monitor', icon: 'beszel', lanUrl: 'http://localhost:8090', wanUrl: '', kind: 'lan', wanAvailable: false, adapterType: 'beszel' },
        ],
      },
      {
        name: 'Cloud & AI',
        items: [
          { name: 'AI Gateway', icon: 'openai', lanUrl: 'https://api.example.com', wanUrl: 'https://api.example.com', kind: 'web', wanAvailable: true, adapterType: 'newapi' },
          { name: 'Agent Hub', icon: '', lanUrl: 'http://127.0.0.1:9119', wanUrl: '', kind: 'lan', wanAvailable: false, adapterType: 'hermes' },
        ],
      },
      {
        name: 'Daily Bookmarks',
        items: [
          { name: 'GitHub', icon: 'github', lanUrl: 'https://github.com', wanUrl: 'https://github.com', kind: 'web', wanAvailable: true, adapterType: 'http-ping' },
          { name: 'Hacker News', icon: '', lanUrl: 'https://news.ycombinator.com', wanUrl: 'https://news.ycombinator.com', kind: 'web', wanAvailable: true, adapterType: 'http-ping' },
          { name: 'MDN Docs', icon: '', lanUrl: 'https://developer.mozilla.org', wanUrl: 'https://developer.mozilla.org', kind: 'web', wanAvailable: true, adapterType: 'none' },
        ],
      },
    ];

    const insGroup = this.db.prepare(
      'INSERT INTO service_groups (id, name, sort_order, created_at) VALUES (?, ?, ?, ?)'
    );
    const insSvc = this.db.prepare(
      `INSERT INTO services
        (id, group_id, name, icon, description, lan_url, wan_url, kind, wan_available, adapter_type, adapter_config_json, sort_order, enabled, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
    );

    demoGroups.forEach((g, gi) => {
      const gid = randomUUID();
      insGroup.run(gid, g.name, gi, now);
      g.items.forEach((it, si) => {
        insSvc.run(
          randomUUID(),
          gid,
          it.name,
          it.icon ?? '',
          it.description ?? '',
          it.lanUrl ?? '',
          it.wanUrl ?? '',
          it.kind ?? 'lan',
          it.wanAvailable ? 1 : 0,
          it.adapterType ?? 'none',
          JSON.stringify(it.adapterConfig ?? {}),
          si,
          now
        );
      });
    });
  }

  public getSettings(): SiteSettings {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
    const map = new Map(rows.map((r) => [r.key, r.value]));
    let engines = DEFAULT_ENGINES;
    try {
      const parsed = JSON.parse(map.get('searchEngines') || 'null');
      if (Array.isArray(parsed) && parsed.length > 0) engines = parsed;
    } catch {
      engines = DEFAULT_ENGINES;
    }

    return {
      siteTitle: map.get('siteTitle') || this.config.siteTitle,
      siteEdition: map.get('siteEdition') || this.config.siteEdition,
      weatherLat: Number(map.get('weatherLat') ?? this.config.weatherLat),
      weatherLon: Number(map.get('weatherLon') ?? this.config.weatherLon),
      weatherLabel: map.has('weatherLabel') ? (map.get('weatherLabel') ?? '') : this.config.weatherLabel,
      agentDisplayName: map.get('agentDisplayName') || this.config.agentDisplayName,
      defaultTheme: map.get('defaultTheme') === 'dark' ? 'dark' : 'day',
      searchEngines: engines,
    };
  }

  public saveSettings(patch: Partial<SiteSettings>): SiteSettings {
    const upsert = this.db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    );
    const entries: Array<[string, string | undefined]> = [
      ['siteTitle', patch.siteTitle],
      ['siteEdition', patch.siteEdition],
      ['weatherLat', patch.weatherLat !== undefined ? String(patch.weatherLat) : undefined],
      ['weatherLon', patch.weatherLon !== undefined ? String(patch.weatherLon) : undefined],
      ['weatherLabel', patch.weatherLabel],
      ['agentDisplayName', patch.agentDisplayName],
      ['defaultTheme', patch.defaultTheme],
      ['searchEngines', patch.searchEngines ? JSON.stringify(patch.searchEngines) : undefined],
    ];
    for (const [k, v] of entries) {
      if (v !== undefined) upsert.run(k, v);
    }
    return this.getSettings();
  }

  public listGroupsWithServices(includeDisabled = false): GroupWithServices[] {
    const groups = this.db
      .prepare('SELECT id, name, sort_order AS sortOrder, created_at AS createdAt FROM service_groups ORDER BY sort_order ASC, created_at ASC')
      .all() as unknown as ServiceGroupRow[];

    const where = includeDisabled ? '' : 'WHERE enabled = 1';
    const rawServices = this.db
      .prepare(
        `SELECT id, group_id AS groupId, name, icon, description, lan_url AS lanUrl, wan_url AS wanUrl,
                kind, wan_available AS wanAvailable, adapter_type AS adapterType,
                adapter_config_json AS adapterConfigJson, sort_order AS sortOrder,
                enabled, created_at AS createdAt
         FROM services ${where}
         ORDER BY sort_order ASC, created_at ASC`
      )
      .all() as Array<Record<string, unknown>>;

    const byGroup = new Map<string, ServiceItemRow[]>();
    for (const r of rawServices) {
      let adapterConfig: Record<string, unknown> = {};
      try {
        adapterConfig = JSON.parse(String(r.adapterConfigJson || '{}'));
      } catch {
        adapterConfig = {};
      }
      const item: ServiceItemRow = {
        id: String(r.id),
        groupId: String(r.groupId),
        name: String(r.name),
        icon: String(r.icon || ''),
        description: String(r.description || ''),
        lanUrl: String(r.lanUrl || ''),
        wanUrl: String(r.wanUrl || ''),
        kind: r.kind === 'web' ? 'web' : 'lan',
        wanAvailable: Number(r.wanAvailable) === 1,
        adapterType: (String(r.adapterType || 'none') as AdapterType),
        adapterConfig,
        sortOrder: Number(r.sortOrder || 0),
        enabled: Number(r.enabled) === 1,
        createdAt: Number(r.createdAt || 0),
      };
      const arr = byGroup.get(item.groupId) ?? [];
      arr.push(item);
      byGroup.set(item.groupId, arr);
    }

    return groups.map((g) => ({
      ...g,
      items: byGroup.get(g.id) ?? [],
    }));
  }

  public listAllServices(): ServiceItemRow[] {
    return this.listGroupsWithServices(true).flatMap((g) => g.items);
  }

  public createGroup(name: string): ServiceGroupRow {
    const maxRow = this.db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM service_groups').get() as { m: number };
    const id = randomUUID();
    const now = Date.now();
    const sortOrder = maxRow.m + 1;
    this.db.prepare('INSERT INTO service_groups (id, name, sort_order, created_at) VALUES (?, ?, ?, ?)').run(id, name.trim(), sortOrder, now);
    return { id, name: name.trim(), sortOrder, createdAt: now };
  }

  public updateGroup(id: string, patch: { name?: string; sortOrder?: number }): boolean {
    const cur = this.db.prepare('SELECT id, name, sort_order FROM service_groups WHERE id = ?').get(id) as
      | { id: string; name: string; sort_order: number }
      | undefined;
    if (!cur) return false;
    this.db
      .prepare('UPDATE service_groups SET name = ?, sort_order = ? WHERE id = ?')
      .run(patch.name?.trim() ?? cur.name, patch.sortOrder ?? cur.sort_order, id);
    return true;
  }

  public deleteGroup(id: string): boolean {
    const res = this.db.prepare('DELETE FROM service_groups WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  public reorderGroups(orderedIds: string[]): void {
    const stmt = this.db.prepare('UPDATE service_groups SET sort_order = ? WHERE id = ?');
    this.db.exec('BEGIN');
    try {
      orderedIds.forEach((id, idx) => stmt.run(idx, id));
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  public createService(input: {
    groupId: string;
    name: string;
    icon?: string;
    description?: string;
    lanUrl?: string;
    wanUrl?: string;
    kind?: ServiceKind;
    wanAvailable?: boolean;
    adapterType?: AdapterType;
    adapterConfig?: Record<string, unknown>;
    enabled?: boolean;
  }): ServiceItemRow {
    const maxRow = this.db
      .prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM services WHERE group_id = ?')
      .get(input.groupId) as { m: number };
    const id = randomUUID();
    const now = Date.now();
    const sortOrder = maxRow.m + 1;
    this.db
      .prepare(
        `INSERT INTO services
          (id, group_id, name, icon, description, lan_url, wan_url, kind, wan_available, adapter_type, adapter_config_json, sort_order, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.groupId,
        input.name.trim(),
        (input.icon ?? '').trim(),
        (input.description ?? '').trim(),
        (input.lanUrl ?? '').trim(),
        (input.wanUrl ?? '').trim(),
        input.kind ?? 'lan',
        input.wanAvailable ? 1 : 0,
        input.adapterType ?? 'none',
        JSON.stringify(sanitizeAdapterConfig(input.adapterConfig ?? {})),
        sortOrder,
        input.enabled === false ? 0 : 1,
        now
      );
    return {
      id,
      groupId: input.groupId,
      name: input.name.trim(),
      icon: (input.icon ?? '').trim(),
      description: (input.description ?? '').trim(),
      lanUrl: (input.lanUrl ?? '').trim(),
      wanUrl: (input.wanUrl ?? '').trim(),
      kind: input.kind ?? 'lan',
      wanAvailable: Boolean(input.wanAvailable),
      adapterType: input.adapterType ?? 'none',
      adapterConfig: sanitizeAdapterConfig(input.adapterConfig ?? {}),
      sortOrder,
      enabled: input.enabled !== false,
      createdAt: now,
    };
  }

  public updateService(
    id: string,
    patch: Partial<{
      groupId: string;
      name: string;
      icon: string;
      description: string;
      lanUrl: string;
      wanUrl: string;
      kind: ServiceKind;
      wanAvailable: boolean;
      adapterType: AdapterType;
      adapterConfig: Record<string, unknown>;
      sortOrder: number;
      enabled: boolean;
    }>
  ): boolean {
    const cur = this.listAllServices().find((s) => s.id === id);
    if (!cur) return false;
    this.db
      .prepare(
        `UPDATE services
         SET group_id = ?, name = ?, icon = ?, description = ?, lan_url = ?, wan_url = ?,
             kind = ?, wan_available = ?, adapter_type = ?, adapter_config_json = ?,
             sort_order = ?, enabled = ?
         WHERE id = ?`
      )
      .run(
        patch.groupId ?? cur.groupId,
        patch.name !== undefined ? patch.name.trim() : cur.name,
        patch.icon !== undefined ? patch.icon.trim() : cur.icon,
        patch.description !== undefined ? patch.description.trim() : cur.description,
        patch.lanUrl !== undefined ? patch.lanUrl.trim() : cur.lanUrl,
        patch.wanUrl !== undefined ? patch.wanUrl.trim() : cur.wanUrl,
        patch.kind ?? cur.kind,
        (patch.wanAvailable ?? cur.wanAvailable) ? 1 : 0,
        patch.adapterType ?? cur.adapterType,
        JSON.stringify(sanitizeAdapterConfig(patch.adapterConfig ?? cur.adapterConfig)),
        patch.sortOrder ?? cur.sortOrder,
        (patch.enabled ?? cur.enabled) ? 1 : 0,
        id
      );
    return true;
  }

  public deleteService(id: string): boolean {
    const res = this.db.prepare('DELETE FROM services WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  public reorderServices(updates: Array<{ id: string; groupId: string; sortOrder: number }>): void {
    const stmt = this.db.prepare('UPDATE services SET group_id = ?, sort_order = ? WHERE id = ?');
    this.db.exec('BEGIN');
    try {
      for (const u of updates) {
        stmt.run(u.groupId, u.sortOrder, u.id);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  public exportBackup(): BackupPayload {
    const settings = this.getSettings();
    const groups = this.listGroupsWithServices(true).map((g) => ({
      id: g.id,
      name: g.name,
      sortOrder: g.sortOrder,
      items: g.items.map(({ groupId: _g, createdAt: _c, adapterConfig, ...rest }) => ({
        ...rest,
        adapterConfig: sanitizeAdapterConfig(adapterConfig),
      })),
    }));
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      settings,
      groups,
    };
  }

  public importBackup(payload: BackupPayload): void {
    const now = Date.now();
    this.db.exec('BEGIN');
    try {
      this.db.exec('DELETE FROM services; DELETE FROM service_groups;');
      const insGroup = this.db.prepare(
        'INSERT INTO service_groups (id, name, sort_order, created_at) VALUES (?, ?, ?, ?)'
      );
      const insSvc = this.db.prepare(
        `INSERT INTO services
          (id, group_id, name, icon, description, lan_url, wan_url, kind, wan_available, adapter_type, adapter_config_json, sort_order, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      payload.groups.forEach((g, gi) => {
        const gid = g.id || randomUUID();
        insGroup.run(gid, g.name, g.sortOrder ?? gi, now);
        g.items.forEach((it, si) => {
          insSvc.run(
            it.id || randomUUID(),
            gid,
            it.name,
            it.icon ?? '',
            it.description ?? '',
            it.lanUrl ?? '',
            it.wanUrl ?? '',
            it.kind === 'web' ? 'web' : 'lan',
            it.wanAvailable ? 1 : 0,
            it.adapterType ?? 'none',
            JSON.stringify(sanitizeAdapterConfig(it.adapterConfig ?? {})),
            it.sortOrder ?? si,
            it.enabled === false ? 0 : 1,
            now
          );
        });
      });

      if (payload.settings) {
        this.saveSettings(payload.settings);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  public close(): void {
    this.db.close();
  }
}

export function sanitizeAdapterConfig(cfg: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(cfg || {})) {
    if (/(key|secret|password|token|cookie)/i.test(k)) continue;
    clean[k] = v;
  }
  return clean;
}
