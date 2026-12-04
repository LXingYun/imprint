import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { DeskDatabase } from '../src/db/database.js';
import { TelemetryHub } from '../src/telemetry/hub.js';
import { createApp } from '../src/app.js';
import { hashPassphrase } from '../src/middleware/auth.js';
import type { HermesRawInit, HermesRawProxyFn, HermesRestInit, HermesRestProxyFn } from '../src/agent/hermes-proxy.js';
import {
  isProtectedDeletePath,
  joinPosixPath,
  sanitizeFileListing,
  sanitizeFileReadResult,
  validateEntryName,
  validateFilePath,
} from '../src/agent/sanitizers/files-sanitizers.js';

function makeFilesTestApp(
  remoteIpRef: { ip: string },
  mockRest: HermesRestProxyFn,
  mockRaw?: HermesRawProxyFn
) {
  const salt = randomBytes(16).toString('hex');
  const config = loadConfig({
    PORT: '3100',
    DATA_DIR: '/tmp',
    TRUSTED_CIDRS: '127.0.0.0/8,10.0.0.0/8,100.64.0.0/10,::1/128',
    TRUSTED_PROXY_IPS: '198.51.100.10',
    UNLOCK_PASSPHRASE_HASH: hashPassphrase('secret-passphrase', salt),
    COOKIE_SECRET: 'test-cookie-secret-64-bytes-long-example',
    COOKIE_SECURE: 'false',
    HERMES_URL: 'http://127.0.0.1:9119',
  });
  const db = new DeskDatabase(':memory:', config);
  const telemetry = new TelemetryHub(config, db);
  const app = createApp({
    config,
    db,
    telemetry,
    getRemoteAddress: () => remoteIpRef.ip,
    hermesRestProxy: mockRest,
    hermesRawProxy: mockRaw,
  });
  return { app, db, config };
}

describe('Files Sanitizers — Sensitive Path & Traversal Guard', () => {
  it('blocks null bytes, traversal segments (raw, URL-encoded, double-encoded, backslash), and all sensitive credential segments', () => {
    const blockedPaths = [
      '/home/testuser/notes\0.txt',
      '/home/testuser/notes%00.txt',
      '/home/testuser/../etc/passwd',
      '/home/testuser/projects/../../etc/hosts',
      '/home/testuser/%2e%2e/secret.txt',
      '/home/testuser/%2E%2E%2F.ssh',
      '/home/testuser/%252e%252e/secret.txt',
      '/home/testuser\\..\\etc\\passwd',
      '..\\secret.txt',
      '/home/testuser/.ssh',
      '/home/testuser/.ssh/config',
      '/home/testuser/.ssh-backups',
      '/home/testuser/.ssh-backups/backup.tar',
      '/home/testuser/.SSH/known_hosts',
      '/home/testuser/.env',
      '/home/testuser/app/.env.local',
      '/home/testuser/app/.env.production',
      '/home/testuser/app/.ENV.example',
      '/home/testuser/.hermes/hermes-dashboard.token',
      '/srv/app/unlock-passphrase',
      '/srv/app/data/imprint.db',
      '/srv/app/data/imprint.db-wal',
      '/srv/app/data/imprint.db-shm',
      '/home/testuser/.aws/credentials',
      '/home/testuser/project/credentials.json',
      '/home/testuser/keys/id_rsa',
      '/home/testuser/keys/id_ed25519',
      '/home/testuser/keys/id_ecdsa',
      '/home/testuser/keys/id_dsa',
      '/home/testuser/keys/authorized_keys',
      '/home/testuser/certs/server.pem',
      '/home/testuser/certs/tls.key',
    ];

    for (const p of blockedPaths) {
      const result = validateFilePath(p);
      expect(result.ok, `Expected path to be blocked: ${p}`).toBe(false);
    }
  });

  it('allows normal workspace files and benign filenames with double dots or percent signs', () => {
    const allowedPaths = [
      '/home/testuser/projects/README.md',
      '/home/testuser/.hermes/memories/MEMORY.md',
      '/home/testuser/notes..draft.md',
      '/workspace/reports/100%_summary.txt',
      '/workspace/config/environment.ts',
      '/workspace/docs/keybindings.json',
    ];

    for (const p of allowedPaths) {
      const result = validateFilePath(p);
      expect(result.ok, `Expected path to be allowed: ${p}`).toBe(true);
    }
  });

  it('forbids deleting root, home, empty path, and ~/.hermes roots while allowing normal child files', () => {
    const protectedPaths = [
      '',
      '   ',
      '/',
      '///',
      '~',
      '~/',
      '~/.hermes',
      '~/.hermes/',
      '~/projects',
      '$HOME',
      '$HOME/',
      '$HOME/.hermes',
      '/home',
      '/home/testuser',
      '/home/testuser/',
      '/home/testuser/.hermes',
      '/home/testuser/.hermes/',
      '/Users/testuser',
      '/Users/testuser/.hermes',
      '/root',
      '/root/.hermes',
      '/etc',
      '/tmp',
    ];

    for (const p of protectedPaths) {
      expect(isProtectedDeletePath(p), `Expected delete root to be protected: ${p}`).toBe(true);
    }

    const deletablePaths = [
      '/home/testuser/hello.txt',
      '/home/testuser/projects/demo/note.md',
      '/home/testuser/.hermes/workspace/scratch.txt',
      '/tmp/demo-upload.txt',
    ];

    for (const p of deletablePaths) {
      expect(isProtectedDeletePath(p), `Expected path to be deletable: ${p}`).toBe(false);
    }
  });

  it('validates entry names and joins POSIX paths cleanly', () => {
    expect(validateEntryName('notes').ok).toBe(true);
    expect(validateEntryName('report-2026.md').ok).toBe(true);
    expect(validateEntryName('..')).toMatchObject({ ok: false, status: 403 });
    expect(validateEntryName('.ssh')).toMatchObject({ ok: false, status: 403 });
    expect(validateEntryName('.env.local')).toMatchObject({ ok: false, status: 403 });
    expect(validateEntryName('sub/dir')).toMatchObject({ ok: false, status: 400 });
    expect(validateEntryName('')).toMatchObject({ ok: false, status: 400 });
    expect(joinPosixPath('/home/testuser/', 'notes.md')).toBe('/home/testuser/notes.md');
    expect(joinPosixPath('/', 'demo')).toBe('/demo');
  });

  it('filters sensitive entries from directory listings and maps read-text payload cleanly', () => {
    const listing = sanitizeFileListing({
      path: '/home/testuser',
      parent: '/home',
      root: null,
      locked_root: null,
      can_change_path: true,
      entries: [
        { name: '.ssh', path: '/home/testuser/.ssh', is_directory: true, size: null, mtime: 100, mime_type: null },
        { name: '.env', path: '/home/testuser/.env', is_directory: false, size: 120, mtime: 101, mime_type: 'text/plain' },
        { name: '.env.production', path: '/home/testuser/.env.production', is_directory: false, size: 120, mtime: 101, mime_type: 'text/plain' },
        { name: 'id_ed25519', path: '/home/testuser/id_ed25519', is_directory: false, size: 400, mtime: 102, mime_type: null },
        { name: 'imprint.db', path: '/home/testuser/imprint.db', is_directory: false, size: 4096, mtime: 103, mime_type: null },
        { name: 'imprint.db-wal', path: '/home/testuser/imprint.db-wal', is_directory: false, size: 1024, mtime: 103, mime_type: null },
        { name: 'server.pem', path: '/home/testuser/server.pem', is_directory: false, size: 800, mtime: 104, mime_type: null },
        { name: 'credentials.json', path: '/home/testuser/credentials.json', is_directory: false, size: 200, mtime: 105, mime_type: 'application/json' },
        { name: 'hermes-dashboard.token', path: '/home/testuser/hermes-dashboard.token', is_directory: false, size: 64, mtime: 106, mime_type: null },
        { name: 'unlock-passphrase', path: '/home/testuser/unlock-passphrase', is_directory: false, size: 32, mtime: 107, mime_type: null },
        { name: 'projects', path: '/home/testuser/projects', is_directory: true, size: null, mtime: 200, mime_type: null, broken_link: false },
        { name: 'README.md', path: '/home/testuser/README.md', is_directory: false, size: 512, mtime: 201, mime_type: 'text/markdown', broken_link: false },
      ],
    });

    expect(listing.path).toBe('/home/testuser');
    expect(listing.parent).toBe('/home');
    expect(listing.hiddenSensitiveCount).toBe(10);
    expect(listing.entries.map((e) => e.name)).toEqual(['projects', 'README.md']);
    expect(listing.entries[0]).toMatchObject({ name: 'projects', isDirectory: true, size: null });
    expect(listing.entries[1]).toMatchObject({ name: 'README.md', isDirectory: false, size: 512, mimeType: 'text/markdown' });

    const textFile = sanitizeFileReadResult(
      {
        path: '/home/testuser/README.md',
        text: '# Hello',
        byteSize: 7,
        language: 'markdown',
        mimeType: 'text/markdown',
        truncated: false,
        binary: false,
      },
      '/home/testuser/README.md'
    );
    expect(textFile).toEqual({
      path: '/home/testuser/README.md',
      content: '# Hello',
      byteSize: 7,
      language: 'markdown',
      mimeType: 'text/markdown',
      truncated: false,
      binary: false,
    });

    const binaryFile = sanitizeFileReadResult(
      {
        path: '/home/testuser/archive.bin',
        text: 'garbage',
        byteSize: 9000,
        language: '',
        mimeType: 'application/octet-stream',
        truncated: false,
        binary: true,
      },
      '/home/testuser/archive.bin'
    );
    expect(binaryFile.binary).toBe(true);
    expect(binaryFile.content).toBe('');
  });
});

describe('Files Routes — Listing, Read & Auth Gate', () => {
  it('blocks unauthenticated WAN requests on all files endpoints with 401 and never touches Hermes', async () => {
    const restCalls: Array<{ path: string; init?: HermesRestInit }> = [];
    const rawCalls: Array<{ path: string; init?: HermesRawInit }> = [];
    const { app, db } = makeFilesTestApp(
      { ip: '198.51.100.10' },
      async (_cfg, path, init) => {
        restCalls.push({ path, init });
        return { status: 200, body: '{}', contentType: 'application/json' };
      },
      async (_cfg, path, init) => {
        rawCalls.push({ path, init });
        return { status: 200, headers: {}, body: Buffer.from('{}'), contentType: 'application/json' };
      }
    );

    const headers = { 'x-forwarded-for': '203.0.113.88' };
    const cases: Array<[string, RequestInit]> = [
      ['/api/agent/files', { method: 'GET', headers }],
      ['/api/agent/files/read?path=/home/testuser/README.md', { method: 'GET', headers }],
      ['/api/agent/files/write', { method: 'PUT', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ path: '/home/testuser/a.txt', content: 'hi' }) }],
      ['/api/agent/files/download?path=/home/testuser/README.md', { method: 'GET', headers }],
      ['/api/agent/files/upload', { method: 'POST', headers }],
      ['/api/agent/files/mkdir', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ parentPath: '/home/testuser', name: 'dir' }) }],
      ['/api/agent/files?path=/home/testuser/a.txt', { method: 'DELETE', headers }],
    ];

    for (const [url, init] of cases) {
      const res = await app.request(url, init);
      expect(res.status, `Expected 401 for ${init.method} ${url}`).toBe(401);
    }
    expect(restCalls).toEqual([]);
    expect(rawCalls).toEqual([]);
    db.close();
  });

  it('lists directory entries with sensitive items filtered out and blocks sensitive/traversal browse paths with 403', async () => {
    const restCalls: string[] = [];
    const { app, db } = makeFilesTestApp({ ip: '10.0.0.5' }, async (_cfg, path) => {
      restCalls.push(path);
      return {
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          path: '/home/testuser',
          parent: '/home',
          entries: [
            { name: '.ssh', path: '/home/testuser/.ssh', is_directory: true, size: null, mtime: 1, mime_type: null },
            { name: '.env', path: '/home/testuser/.env', is_directory: false, size: 42, mtime: 2, mime_type: 'text/plain' },
            { name: 'docs', path: '/home/testuser/docs', is_directory: true, size: null, mtime: 3, mime_type: null },
            { name: 'notes.md', path: '/home/testuser/notes.md', is_directory: false, size: 128, mtime: 4, mime_type: 'text/markdown' },
          ],
          root: null,
          locked_root: null,
          can_change_path: true,
        }),
      };
    });

    const okRes = await app.request('/api/agent/files');
    expect(okRes.status).toBe(200);
    const data = await okRes.json();
    expect(data.entries.map((e: { name: string }) => e.name)).toEqual(['docs', 'notes.md']);
    expect(data.hiddenSensitiveCount).toBe(2);
    expect(restCalls).toEqual(['/api/files']);

    const subRes = await app.request('/api/agent/files?path=%2Fhome%2Ftestuser%2Fdocs');
    expect(subRes.status).toBe(200);
    expect(restCalls[1]).toBe('/api/files?path=%2Fhome%2Ftestuser%2Fdocs');

    const callCountBeforeGuard = restCalls.length;
    for (const badPath of [
      '/home/testuser/.ssh',
      '/home/testuser/.env',
      '/home/testuser/.env.local',
      '/home/testuser/../etc',
      '/home/testuser/%2e%2e/etc',
      '/home/testuser\\..\\etc',
    ]) {
      const blocked = await app.request(`/api/agent/files?path=${encodeURIComponent(badPath)}`);
      expect(blocked.status, `Expected 403 for ${badPath}`).toBe(403);
    }
    expect(restCalls.length).toBe(callCountBeforeGuard);
    db.close();
  });

  it('reads text files mapping upstream text -> content and blocks sensitive read paths with 403', async () => {
    const restCalls: string[] = [];
    const { app, db } = makeFilesTestApp({ ip: '10.0.0.5' }, async (_cfg, path) => {
      restCalls.push(path);
      return {
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          path: '/home/testuser/notes.md',
          text: '# Title\nHello world',
          byteSize: 19,
          language: 'markdown',
          mimeType: 'text/markdown',
          truncated: true,
          binary: false,
        }),
      };
    });

    const missing = await app.request('/api/agent/files/read');
    expect(missing.status).toBe(400);

    const blocked = await app.request(`/api/agent/files/read?path=${encodeURIComponent('/home/testuser/.hermes/hermes-dashboard.token')}`);
    expect(blocked.status).toBe(403);
    expect(restCalls).toEqual([]);

    const ok = await app.request(`/api/agent/files/read?path=${encodeURIComponent('/home/testuser/notes.md')}`);
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body).toEqual({
      path: '/home/testuser/notes.md',
      content: '# Title\nHello world',
      byteSize: 19,
      language: 'markdown',
      mimeType: 'text/markdown',
      truncated: true,
      binary: false,
    });
    expect(restCalls).toEqual(['/api/fs/read-text?path=%2Fhome%2Ftestuser%2Fnotes.md']);
    db.close();
  });
});

describe('Files Routes — Write Text (1 MB UTF-8 Cap & Path Guard)', () => {
  it('forwards valid text writes to POST /api/fs/write-text', async () => {
    const restCalls: Array<{ path: string; init?: HermesRestInit }> = [];
    const { app, db } = makeFilesTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      restCalls.push({ path, init });
      return {
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, path: '/home/testuser/notes.md', byteSize: 12 }),
      };
    });

    const res = await app.request('/api/agent/files/write', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: '/home/testuser/notes.md', content: 'hello world!' }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, path: '/home/testuser/notes.md', byteSize: 12 });
    expect(restCalls).toHaveLength(1);
    expect(restCalls[0].path).toBe('/api/fs/write-text');
    expect(restCalls[0].init?.method).toBe('POST');
    expect(JSON.parse(restCalls[0].init?.body || '{}')).toEqual({
      path: '/home/testuser/notes.md',
      content: 'hello world!',
    });
    db.close();
  });

  it('rejects writes exceeding 1 MB UTF-8 bytes with 413 and blocks sensitive paths with 403', async () => {
    const restCalls: string[] = [];
    const { app, db } = makeFilesTestApp({ ip: '10.0.0.5' }, async (_cfg, path) => {
      restCalls.push(path);
      return { status: 200, contentType: 'application/json', body: '{"ok":true}' };
    });

    // Multi-byte UTF-8: 400_000 CJK chars = 1,200,000 bytes > 1 MiB (even though char length < 1 MiB)
    const oversizeUtf8 = '字'.repeat(400_000);
    const tooBig = await app.request('/api/agent/files/write', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: '/home/testuser/big.md', content: oversizeUtf8 }),
    });
    expect(tooBig.status).toBe(413);

    const sensitive = await app.request('/api/agent/files/write', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: '/home/testuser/.env.local', content: 'FOO=bar' }),
    });
    expect(sensitive.status).toBe(403);

    const traversal = await app.request('/api/agent/files/write', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: '/home/testuser/../escape.txt', content: 'nope' }),
    });
    expect(traversal.status).toBe(403);

    const badBody = await app.request('/api/agent/files/write', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: '/home/testuser/ok.txt' }),
    });
    expect(badBody.status).toBe(400);

    expect(restCalls).toEqual([]);
    db.close();
  });
});

describe('Files Routes — Binary Download', () => {
  it('streams binary download preserving Content-Type and Content-Disposition while blocking sensitive paths with 403', async () => {
    const rawCalls: Array<{ path: string; init?: HermesRawInit }> = [];
    const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const { app, db } = makeFilesTestApp(
      { ip: '10.0.0.5' },
      async () => ({ status: 200, body: '{}', contentType: 'application/json' }),
      async (_cfg, path, init) => {
        rawCalls.push({ path, init });
        return {
          status: 200,
          contentType: 'image/png',
          headers: {
            'content-type': 'image/png',
            'content-disposition': 'attachment; filename="chart.png"',
            'content-length': String(payload.byteLength),
          },
          body: payload.buffer.slice(0),
        };
      }
    );

    const missing = await app.request('/api/agent/files/download');
    expect(missing.status).toBe(400);

    for (const secretPath of [
      '/home/testuser/.ssh/id_rsa',
      '/home/testuser/.env',
      '/srv/data/imprint.db-wal',
      '/home/testuser/certs/server.pem',
      '/home/testuser/%2e%2e/.ssh/id_ed25519',
    ]) {
      const blocked = await app.request(`/api/agent/files/download?path=${encodeURIComponent(secretPath)}`);
      expect(blocked.status, `Expected 403 for download ${secretPath}`).toBe(403);
    }
    expect(rawCalls).toEqual([]);

    const ok = await app.request(`/api/agent/files/download?path=${encodeURIComponent('/home/testuser/chart.png')}`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('image/png');
    expect(ok.headers.get('content-disposition')).toBe('attachment; filename="chart.png"');
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff');
    const bytes = new Uint8Array(await ok.arrayBuffer());
    expect(Array.from(bytes)).toEqual(Array.from(payload));
    expect(rawCalls).toHaveLength(1);
    expect(rawCalls[0].path).toBe('/api/files/download?path=%2Fhome%2Ftestuser%2Fchart.png');
    expect(rawCalls[0].init?.stream).toBe(true);
    db.close();
  });

  it('streams ReadableStream<Uint8Array> download bodies cleanly through GET /api/agent/files/download', async () => {
    const chunks = [new Uint8Array([10, 20, 30]), new Uint8Array([40, 50, 60])];
    const rawCalls: Array<{ path: string; init?: HermesRawInit }> = [];
    const { app, db } = makeFilesTestApp(
      { ip: '10.0.0.5' },
      async () => ({ status: 200, body: '{}', contentType: 'application/json' }),
      async (_cfg, path, init) => {
        rawCalls.push({ path, init });
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            for (const c of chunks) controller.enqueue(c);
            controller.close();
          },
        });
        return {
          status: 200,
          contentType: 'application/octet-stream',
          headers: { 'content-type': 'application/octet-stream' },
          body: stream,
        };
      }
    );

    const res = await app.request(`/api/agent/files/download?path=${encodeURIComponent('/home/testuser/archive.bin')}`);
    expect(res.status).toBe(200);
    expect(rawCalls[0].init?.stream).toBe(true);
    expect(res.headers.get('content-disposition')).toContain('archive.bin');
    const out = new Uint8Array(await res.arrayBuffer());
    expect(Array.from(out)).toEqual([10, 20, 30, 40, 50, 60]);
    db.close();
  });
});

describe('Files Routes — Multipart Upload (upload-stream & 20 MB Cap)', () => {
  it('forwards valid multipart upload via hermesRawProxy to POST /api/files/upload-stream with file, full path, and overwrite', async () => {
    const rawCalls: Array<{ path: string; init?: HermesRawInit }> = [];
    const { app, db } = makeFilesTestApp(
      { ip: '10.0.0.5' },
      async () => ({ status: 200, body: '{}', contentType: 'application/json' }),
      async (_cfg, path, init) => {
        rawCalls.push({ path, init });
        return {
          status: 200,
          contentType: 'application/json',
          headers: { 'content-type': 'application/json' },
          body: Buffer.from(
            JSON.stringify({
              ok: true,
              path: '/home/testuser/docs/hello.txt',
              entry: {
                name: 'hello.txt',
                path: '/home/testuser/docs/hello.txt',
                is_directory: false,
                size: 11,
                mtime: 1700000000,
                mime_type: 'text/plain',
              },
            })
          ),
        };
      }
    );

    const form = new FormData();
    form.set('file', new File(['hello world'], 'hello.txt', { type: 'text/plain' }));
    form.set('dir', '/home/testuser/docs');
    form.set('overwrite', 'true');

    const res = await app.request('/api/agent/files/upload', {
      method: 'POST',
      body: form,
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.path).toBe('/home/testuser/docs/hello.txt');
    expect(json.entry).toMatchObject({ name: 'hello.txt', isDirectory: false, size: 11 });

    expect(rawCalls).toHaveLength(1);
    expect(rawCalls[0].path).toBe('/api/files/upload-stream');
    expect(rawCalls[0].init?.method).toBe('POST');
    expect(rawCalls[0].init?.body).toBeInstanceOf(FormData);
    const forwarded = rawCalls[0].init?.body as FormData;
    expect(forwarded.get('path')).toBe('/home/testuser/docs/hello.txt');
    expect(forwarded.get('overwrite')).toBe('true');
    const forwardedFile = forwarded.get('file') as File;
    expect(forwardedFile).toBeTruthy();
    expect(await forwardedFile.text()).toBe('hello world');
    db.close();
  });

  it('rejects uploads exceeding 20 MB with 413 and blocks sensitive dirs/filenames or traversal with 403', async () => {
    const rawCalls: string[] = [];
    const { app, db } = makeFilesTestApp(
      { ip: '10.0.0.5' },
      async () => ({ status: 200, body: '{}', contentType: 'application/json' }),
      async (_cfg, path) => {
        rawCalls.push(path);
        return { status: 200, headers: {}, body: Buffer.from('{"ok":true}'), contentType: 'application/json' };
      }
    );

    // 20 MB + 1 byte -> 413
    const bigForm = new FormData();
    bigForm.set('file', new File([new Uint8Array(20 * 1024 * 1024 + 1)], 'huge.bin', { type: 'application/octet-stream' }));
    bigForm.set('dir', '/home/testuser/docs');
    const tooLarge = await app.request('/api/agent/files/upload', { method: 'POST', body: bigForm });
    expect(tooLarge.status).toBe(413);

    // Sensitive target dir -> 403
    const sshForm = new FormData();
    sshForm.set('file', new File(['abc'], 'note.txt'));
    sshForm.set('dir', '/home/testuser/.ssh');
    expect((await app.request('/api/agent/files/upload', { method: 'POST', body: sshForm })).status).toBe(403);

    // Sensitive filename (.env.local, id_rsa, cert.pem, imprint.db) -> 403
    for (const badName of ['.env', '.env.local', 'id_rsa', 'server.pem', 'imprint.db', 'hermes-dashboard.token']) {
      const f = new FormData();
      f.set('file', new File(['x'], badName));
      f.set('dir', '/home/testuser/docs');
      const r = await app.request('/api/agent/files/upload', { method: 'POST', body: f });
      expect(r.status, `Expected 403 for upload filename ${badName}`).toBe(403);
    }

    // Traversal in filename or dir -> 403
    const travForm = new FormData();
    travForm.set('file', new File(['x'], 'safe.txt'));
    travForm.set('dir', '/home/testuser/docs');
    travForm.set('filename', '../escape.txt');
    expect((await app.request('/api/agent/files/upload', { method: 'POST', body: travForm })).status).toBe(403);

    const encTravForm = new FormData();
    encTravForm.set('file', new File(['x'], 'safe.txt'));
    encTravForm.set('path', '/home/testuser/%2e%2e/escape.txt');
    expect((await app.request('/api/agent/files/upload', { method: 'POST', body: encTravForm })).status).toBe(403);

    expect(rawCalls).toEqual([]);
    db.close();
  });
});

describe('Files Routes — Mkdir & Delete (JSON Body Forwarding & Root Delete Guard)', () => {
  it('validates parentPath + name on mkdir, rejects traversal/slashes/sensitive names, and forwards full path to POST /api/files/mkdir', async () => {
    const restCalls: Array<{ path: string; init?: HermesRestInit }> = [];
    const { app, db } = makeFilesTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      restCalls.push({ path, init });
      return {
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          path: '/home/testuser/docs/sub',
          entry: {
            name: 'sub',
            path: '/home/testuser/docs/sub',
            is_directory: true,
            size: null,
            mtime: 1700000001,
            mime_type: null,
          },
        }),
      };
    });

    // Traversal & sensitive names -> 403
    for (const payload of [
      { parentPath: '/home/testuser/docs', name: '..' },
      { parentPath: '/home/testuser/docs', name: '../escape' },
      { parentPath: '/home/testuser/docs', name: '.ssh' },
      { parentPath: '/home/testuser/docs', name: '.env' },
      { parentPath: '/home/testuser/.ssh', name: 'sub' },
    ]) {
      const r = await app.request('/api/agent/files/mkdir', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      expect(r.status, `Expected 403 for mkdir ${JSON.stringify(payload)}`).toBe(403);
    }

    // Slashes or empty name -> 400
    for (const payload of [
      { parentPath: '/home/testuser/docs', name: 'a/b' },
      { parentPath: '/home/testuser/docs', name: '' },
    ]) {
      const r = await app.request('/api/agent/files/mkdir', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      expect(r.status, `Expected 400 for mkdir ${JSON.stringify(payload)}`).toBe(400);
    }

    expect(restCalls).toEqual([]);

    const ok = await app.request('/api/agent/files/mkdir', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ parentPath: '/home/testuser/docs', name: 'sub' }),
    });
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.ok).toBe(true);
    expect(body.path).toBe('/home/testuser/docs/sub');
    expect(restCalls).toHaveLength(1);
    expect(restCalls[0].path).toBe('/api/files/mkdir');
    expect(restCalls[0].init?.method).toBe('POST');
    expect(JSON.parse(restCalls[0].init?.body || '{}')).toEqual({ path: '/home/testuser/docs/sub' });
    db.close();
  });

  it('accepts DELETE via query param or JSON body, always forwards JSON body to DELETE /api/files, and blocks roots & sensitive paths with 403', async () => {
    const restCalls: Array<{ path: string; init?: HermesRestInit }> = [];
    const { app, db } = makeFilesTestApp({ ip: '10.0.0.5' }, async (_cfg, path, init) => {
      restCalls.push({ path, init });
      return {
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, path: '/home/testuser/docs/old.txt' }),
      };
    });

    // Protected roots & sensitive paths must hard-return 403 and never reach Hermes
    const forbiddenDeletePaths = [
      '',
      '/',
      '~',
      '~/',
      '~/.hermes',
      '$HOME',
      '/home/testuser',
      '/home/testuser/.hermes',
      '/home/testuser/.ssh',
      '/home/testuser/.env',
      '/home/testuser/docs/../escape.txt',
      '/srv/data/imprint.db',
    ];

    for (const bad of forbiddenDeletePaths) {
      const rQuery = await app.request(`/api/agent/files?path=${encodeURIComponent(bad)}`, { method: 'DELETE' });
      expect(rQuery.status, `Expected 403 for query DELETE ${bad}`).toBe(403);

      const rBody = await app.request('/api/agent/files', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: bad, recursive: true }),
      });
      expect(rBody.status, `Expected 403 for JSON DELETE ${bad}`).toBe(403);
    }
    expect(restCalls).toEqual([]);

    // Query param form -> must forward JSON body { path, recursive: false } to DELETE /api/files (NO query param on upstream!)
    const viaQuery = await app.request(
      `/api/agent/files?path=${encodeURIComponent('/home/testuser/docs/old.txt')}`,
      { method: 'DELETE' }
    );
    expect(viaQuery.status).toBe(200);
    expect(restCalls[0].path).toBe('/api/files');
    expect(restCalls[0].init?.method).toBe('DELETE');
    expect(JSON.parse(restCalls[0].init?.body || '{}')).toEqual({
      path: '/home/testuser/docs/old.txt',
      recursive: false,
    });

    // JSON body form with recursive: true
    const viaBody = await app.request('/api/agent/files', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: '/home/testuser/docs/old-dir', recursive: true }),
    });
    expect(viaBody.status).toBe(200);
    expect(restCalls[1].path).toBe('/api/files');
    expect(restCalls[1].init?.method).toBe('DELETE');
    expect(JSON.parse(restCalls[1].init?.body || '{}')).toEqual({
      path: '/home/testuser/docs/old-dir',
      recursive: true,
    });
    db.close();
  });
});

describe('Files Sanitizers — Edge Cases (dot segments in root delete)', () => {
  it('blocks dot-obfuscated home and .hermes delete paths', () => {
    expect(isProtectedDeletePath('/home/testuser/.')).toBe(true);
    expect(isProtectedDeletePath('/home/testuser/./.hermes')).toBe(true);
    expect(isProtectedDeletePath('/./')).toBe(true);
    expect(isProtectedDeletePath('~/./.hermes')).toBe(true);
  });
});
