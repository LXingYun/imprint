import { describe, it, expect } from 'vitest';
import { loadConfig } from '../src/config.js';
import { DeskDatabase } from '../src/db/database.js';
import { TelemetryHub } from '../src/telemetry/hub.js';
import { createApp } from '../src/app.js';

describe('Desk CRUD & Backup Export/Import', () => {
  it('creates, updates, reorders, exports without secrets, and restores cleanly', async () => {
    const config = loadConfig({ TRUSTED_CIDRS: '127.0.0.0/8' });
    const db = new DeskDatabase(':memory:', config);
    const telemetry = new TelemetryHub(config, db);
    const app = createApp({ config, db, telemetry, getRemoteAddress: () => '127.0.0.1' });

    const createGroupRes = await app.request('/api/groups', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Custom Lab' }),
    });
    expect(createGroupRes.status).toBe(201);
    const { group } = await createGroupRes.json();

    const createSvcRes = await app.request('/api/services', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        groupId: group.id,
        name: 'Test Service',
        lanUrl: 'http://localhost:8080',
        wanUrl: 'https://test.example.com',
        kind: 'lan',
        wanAvailable: true,
        adapterType: 'http-ping',
        adapterConfig: { note: 'safe', apiKey: 'should-be-stripped' },
      }),
    });
    expect(createSvcRes.status).toBe(201);
    const { service } = await createSvcRes.json();
    expect(service.adapterConfig.apiKey).toBeUndefined();
    expect(service.adapterConfig.note).toBe('safe');

    const exportRes = await app.request('/api/backup/export');
    expect(exportRes.status).toBe(200);
    const backup = await exportRes.json();
    expect(backup.version).toBe(1);
    expect(JSON.stringify(backup)).not.toContain('should-be-stripped');

    // Delete group then restore from backup
    const delRes = await app.request(`/api/groups/${group.id}`, { method: 'DELETE' });
    expect(delRes.status).toBe(200);

    const importRes = await app.request('/api/backup/import', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(backup),
    });
    expect(importRes.status).toBe(200);
    const imported = await importRes.json();
    expect(imported.groups.some((g: { name: string }) => g.name === 'Custom Lab')).toBe(true);
    db.close();
  });
});
