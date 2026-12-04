import { z } from 'zod';
import { forwardHermesJson, type WorkbenchApp, type WorkbenchRouteDeps } from '../workbench-routes.js';
import { safeJsonParse, type HermesRawResult } from '../hermes-proxy.js';
import {
  FILES_TEXT_WRITE_MAX_BYTES,
  FILES_UPLOAD_MAX_BYTES,
  isProtectedDeletePath,
  joinPosixPath,
  sanitizeFileEntry,
  sanitizeFileListing,
  sanitizeFileReadResult,
  validateEntryName,
  validateFilePath,
} from '../sanitizers/files-sanitizers.js';

const writeFileSchema = z.object({
  path: z.string().min(1),
  content: z.string(),
});

const mkdirSchema = z.union([
  z.object({
    parentPath: z.string().min(1),
    name: z.string(),
  }),
  z.object({
    path: z.string().min(1),
  }),
]);

function toResponseBody(body: HermesRawResult['body']): BodyInit {
  if (body instanceof Uint8Array) {
    const copy = new Uint8Array(body.byteLength);
    copy.set(body);
    return copy.buffer;
  }
  return body;
}

async function rawBodyToText(body: HermesRawResult['body']): Promise<string> {
  if (body instanceof ArrayBuffer) {
    return new TextDecoder().decode(body);
  }
  if (body instanceof Uint8Array) {
    return new TextDecoder().decode(body);
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

function buildFallbackDisposition(filePath: string): string {
  const base = filePath.split('/').filter(Boolean).pop() || 'download';
  const asciiSafe = base.replace(/["\\\r\n]/g, '_');
  return `attachment; filename="${asciiSafe}"; filename*=UTF-8''${encodeURIComponent(base)}`;
}

export function registerFilesRoutes(app: WorkbenchApp, deps: WorkbenchRouteDeps): void {
  // 1. Directory listing
  app.get('/api/agent/files', async (c) => {
    const rawPath = c.req.query('path');
    if (rawPath !== undefined && rawPath !== '') {
      const check = validateFilePath(rawPath);
      if (!check.ok) {
        return c.json(
          { error: 'FORBIDDEN_PATH', reason: check.reason, message: 'Access to sensitive or invalid path is blocked' },
          403
        );
      }
      const res = await deps.hermesProxy(
        deps.config,
        `/api/files?path=${encodeURIComponent(rawPath)}`,
        { method: 'GET' }
      );
      return forwardHermesJson(c, res, sanitizeFileListing);
    }

    const res = await deps.hermesProxy(deps.config, '/api/files', { method: 'GET' });
    return forwardHermesJson(c, res, sanitizeFileListing);
  });

  // 2. Read text file
  app.get('/api/agent/files/read', async (c) => {
    const rawPath = c.req.query('path');
    if (!rawPath || !rawPath.trim()) {
      return c.json({ error: 'INVALID_INPUT', message: 'Missing path parameter' }, 400);
    }
    const check = validateFilePath(rawPath);
    if (!check.ok) {
      return c.json(
        { error: 'FORBIDDEN_PATH', reason: check.reason, message: 'Access to sensitive or invalid path is blocked' },
        403
      );
    }

    const res = await deps.hermesProxy(
      deps.config,
      `/api/fs/read-text?path=${encodeURIComponent(rawPath)}`,
      { method: 'GET' }
    );
    return forwardHermesJson(c, res, (data) => sanitizeFileReadResult(data, rawPath));
  });

  // 3. Write text file (<= 1 MB UTF-8)
  app.put('/api/agent/files/write', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: 'INVALID_INPUT', message: 'Invalid JSON body' }, 400);
    }
    const parsed = writeFileSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }

    const { path, content } = parsed.data;
    const check = validateFilePath(path);
    if (!check.ok) {
      return c.json(
        { error: 'FORBIDDEN_PATH', reason: check.reason, message: 'Access to sensitive or invalid path is blocked' },
        403
      );
    }

    const byteSize = Buffer.byteLength(content, 'utf8');
    if (byteSize > FILES_TEXT_WRITE_MAX_BYTES) {
      return c.json(
        {
          error: 'CONTENT_TOO_LARGE',
          maxBytes: FILES_TEXT_WRITE_MAX_BYTES,
          byteSize,
          message: 'Text content exceeds 1 MB limit',
        },
        413
      );
    }

    const res = await deps.hermesProxy(deps.config, '/api/fs/write-text', {
      method: 'POST',
      contentType: 'application/json',
      body: JSON.stringify({ path, content }),
    });
    return forwardHermesJson(c, res);
  });

  // 4. Download file (binary stream passthrough)
  app.get('/api/agent/files/download', async (c) => {
    const rawPath = c.req.query('path');
    if (!rawPath || !rawPath.trim()) {
      return c.json({ error: 'INVALID_INPUT', message: 'Missing path parameter' }, 400);
    }
    const check = validateFilePath(rawPath);
    if (!check.ok) {
      return c.json(
        { error: 'FORBIDDEN_PATH', reason: check.reason, message: 'Access to sensitive or invalid path is blocked' },
        403
      );
    }

    const res = await deps.hermesRawProxy(
      deps.config,
      `/api/files/download?path=${encodeURIComponent(rawPath)}`,
      { method: 'GET', timeoutMs: 60_000 }
    );

    const headers = new Headers();
    headers.set('Content-Type', res.headers['content-type'] || res.contentType || 'application/octet-stream');
    headers.set('X-Content-Type-Options', 'nosniff');
    const disposition = res.headers['content-disposition'];
    if (disposition) {
      headers.set('Content-Disposition', disposition);
    } else if (res.status >= 200 && res.status < 300) {
      headers.set('Content-Disposition', buildFallbackDisposition(rawPath));
    }
    if (res.headers['content-length']) {
      headers.set('Content-Length', res.headers['content-length']);
    }

    return new Response(toResponseBody(res.body), {
      status: res.status,
      headers,
    });
  });

  // 5. Upload file (multipart -> upstream POST /api/files/upload-stream, <= 20 MB)
  app.post('/api/agent/files/upload', async (c) => {
    const rawContentLength = Number(c.req.header('content-length'));
    if (Number.isFinite(rawContentLength) && rawContentLength > FILES_UPLOAD_MAX_BYTES + 256 * 1024) {
      return c.json(
        {
          error: 'FILE_TOO_LARGE',
          maxBytes: FILES_UPLOAD_MAX_BYTES,
          message: 'Upload exceeds 20 MB limit',
        },
        413
      );
    }

    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch {
      return c.json({ error: 'INVALID_MULTIPART', message: 'Invalid multipart form data' }, 400);
    }

    const rawFile = formData.get('file');
    if (!rawFile || typeof rawFile === 'string') {
      return c.json({ error: 'MISSING_FILE', message: 'Missing uploaded file' }, 400);
    }

    if (rawFile.size > FILES_UPLOAD_MAX_BYTES) {
      return c.json(
        {
          error: 'FILE_TOO_LARGE',
          maxBytes: FILES_UPLOAD_MAX_BYTES,
          byteSize: rawFile.size,
          message: 'Upload exceeds 20 MB limit',
        },
        413
      );
    }

    const rawDir = formData.get('dir') ?? formData.get('directory');
    const rawDirectPath = formData.get('path');
    const rawFilename = formData.get('filename');
    const rawOverwrite = formData.get('overwrite');

    let targetPath = '';
    let uploadFilename = rawFile.name || 'upload.bin';

    if (typeof rawDir === 'string' && rawDir.trim()) {
      const dirCheck = validateFilePath(rawDir.trim());
      if (!dirCheck.ok) {
        return c.json(
          { error: 'FORBIDDEN_PATH', reason: dirCheck.reason, message: 'Access to sensitive or invalid directory is blocked' },
          403
        );
      }
      const chosenName = typeof rawFilename === 'string' && rawFilename.trim() ? rawFilename.trim() : rawFile.name;
      const nameCheck = validateEntryName(chosenName);
      if (!nameCheck.ok) {
        return c.json(
          {
            error: nameCheck.error || 'FORBIDDEN_PATH',
            reason: nameCheck.reason,
            message: 'Invalid or sensitive upload filename',
          },
          nameCheck.status || 400
        );
      }
      uploadFilename = chosenName.trim();
      targetPath = joinPosixPath(rawDir.trim(), uploadFilename);
    } else if (typeof rawDirectPath === 'string' && rawDirectPath.trim()) {
      targetPath = rawDirectPath.trim();
      const base = targetPath.split('/').filter(Boolean).pop() || uploadFilename;
      uploadFilename = base;
    } else {
      return c.json({ error: 'INVALID_INPUT', message: 'Missing target directory or path' }, 400);
    }

    const finalCheck = validateFilePath(targetPath);
    if (!finalCheck.ok) {
      return c.json(
        { error: 'FORBIDDEN_PATH', reason: finalCheck.reason, message: 'Access to sensitive or invalid target path is blocked' },
        403
      );
    }

    const overwriteFlag =
      typeof rawOverwrite === 'string' && (rawOverwrite.toLowerCase() === 'false' || rawOverwrite === '0')
        ? 'false'
        : 'true';

    const upstreamForm = new FormData();
    upstreamForm.set('file', rawFile, uploadFilename);
    upstreamForm.set('path', targetPath);
    upstreamForm.set('overwrite', overwriteFlag);

    const res = await deps.hermesRawProxy(deps.config, '/api/files/upload-stream', {
      method: 'POST',
      body: upstreamForm,
      timeoutMs: 60_000,
    });

    const text = await rawBodyToText(res.body);
    if (res.status >= 200 && res.status < 300) {
      const parsed = safeJsonParse(text);
      const obj = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>;
      return c.json(
        {
          ok: Boolean(obj.ok ?? true),
          path: typeof obj.path === 'string' ? obj.path : targetPath,
          entry: obj.entry ? sanitizeFileEntry(obj.entry) : null,
        },
        res.status as never
      );
    }

    return c.body(text, res.status as never, {
      'Content-Type': res.headers['content-type'] || res.contentType || 'application/json',
    });
  });

  // 6. Create directory
  app.post('/api/agent/files/mkdir', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: 'INVALID_INPUT', message: 'Invalid JSON body' }, 400);
    }
    const parsed = mkdirSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_INPUT', issues: parsed.error.issues }, 400);
    }

    let fullPath = '';
    if ('parentPath' in parsed.data) {
      const parentCheck = validateFilePath(parsed.data.parentPath);
      if (!parentCheck.ok) {
        return c.json(
          { error: 'FORBIDDEN_PATH', reason: parentCheck.reason, message: 'Access to sensitive or invalid parent directory is blocked' },
          403
        );
      }
      const nameCheck = validateEntryName(parsed.data.name);
      if (!nameCheck.ok) {
        return c.json(
          {
            error: nameCheck.error || 'FORBIDDEN_PATH',
            reason: nameCheck.reason,
            message: 'Invalid or sensitive directory name',
          },
          nameCheck.status || 400
        );
      }
      fullPath = joinPosixPath(parsed.data.parentPath, parsed.data.name);
    } else {
      fullPath = parsed.data.path.trim();
    }

    const finalCheck = validateFilePath(fullPath);
    if (!finalCheck.ok) {
      return c.json(
        { error: 'FORBIDDEN_PATH', reason: finalCheck.reason, message: 'Access to sensitive or invalid path is blocked' },
        403
      );
    }

    const res = await deps.hermesProxy(deps.config, '/api/files/mkdir', {
      method: 'POST',
      contentType: 'application/json',
      body: JSON.stringify({ path: fullPath }),
    });
    return forwardHermesJson(c, res, (data) => {
      const obj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
      return {
        ok: Boolean(obj.ok ?? true),
        path: typeof obj.path === 'string' ? obj.path : fullPath,
        entry: obj.entry ? sanitizeFileEntry(obj.entry) : null,
      };
    });
  });

  // 7. Delete file/directory (accepts query ?path= or JSON body; always forwards JSON body to upstream DELETE /api/files)
  app.delete('/api/agent/files', async (c) => {
    const queryPath = c.req.query('path');
    const queryRecursive = c.req.query('recursive');

    let bodyObj: Record<string, unknown> | null = null;
    const rawText = await c.req.text();
    if (rawText.trim()) {
      try {
        const parsed = JSON.parse(rawText);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return c.json({ error: 'INVALID_INPUT', message: 'Expected JSON object body' }, 400);
        }
        bodyObj = parsed as Record<string, unknown>;
      } catch {
        return c.json({ error: 'INVALID_INPUT', message: 'Invalid JSON body' }, 400);
      }
    }

    const rawPath = bodyObj && 'path' in bodyObj ? bodyObj.path : queryPath;
    if (rawPath !== undefined && typeof rawPath !== 'string') {
      return c.json({ error: 'INVALID_INPUT', message: 'path must be a string' }, 400);
    }

    const targetPath = (rawPath ?? '').trim();
    if (!targetPath || isProtectedDeletePath(targetPath)) {
      return c.json(
        { error: 'FORBIDDEN_DELETE_ROOT', message: 'Deleting root, home, or protected system directory is forbidden' },
        403
      );
    }

    const check = validateFilePath(targetPath);
    if (!check.ok) {
      return c.json(
        { error: 'FORBIDDEN_PATH', reason: check.reason, message: 'Access to sensitive or invalid path is blocked' },
        403
      );
    }

    const recursive =
      bodyObj && typeof bodyObj.recursive === 'boolean'
        ? bodyObj.recursive
        : queryRecursive === 'true' || queryRecursive === '1';

    const res = await deps.hermesProxy(deps.config, '/api/files', {
      method: 'DELETE',
      contentType: 'application/json',
      body: JSON.stringify({ path: targetPath, recursive }),
    });
    return forwardHermesJson(c, res);
  });
}
