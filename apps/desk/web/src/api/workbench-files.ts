import { jsonFetch } from './client';

export const MAX_TEXT_EDIT_BYTES = 1 * 1024 * 1024; // 1 MB
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // 20 MB

export interface FileEntryItem {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number | null;
  mtime: number | null;
  mimeType: string | null;
  brokenLink: boolean;
}

export interface FileListingResponse {
  path: string;
  parent: string | null;
  entries: FileEntryItem[];
  root: string | null;
  lockedRoot: string | null;
  canChangePath: boolean;
  hiddenSensitiveCount: number;
}

export interface FileReadResponse {
  path: string;
  content: string;
  byteSize: number;
  language: string;
  mimeType: string | null;
  truncated: boolean;
  binary: boolean;
}

export interface FileWriteResponse {
  ok: boolean;
  path: string;
  byteSize?: number;
}

export interface FileMutationResponse {
  ok: boolean;
  path: string;
  entry?: FileEntryItem | null;
}

export const workbenchFilesApi = {
  list: (path?: string) => {
    const query = path ? `?path=${encodeURIComponent(path)}` : '';
    return jsonFetch<FileListingResponse>(`/api/agent/files${query}`);
  },

  readText: (path: string) =>
    jsonFetch<FileReadResponse>(`/api/agent/files/read?path=${encodeURIComponent(path)}`),

  writeText: (path: string, content: string) =>
    jsonFetch<FileWriteResponse>('/api/agent/files/write', {
      method: 'PUT',
      body: JSON.stringify({ path, content }),
    }),

  upload: (dir: string, file: File, overwrite = true) => {
    const form = new FormData();
    form.set('file', file, file.name);
    form.set('dir', dir);
    form.set('overwrite', overwrite ? 'true' : 'false');
    return jsonFetch<FileMutationResponse>('/api/agent/files/upload', {
      method: 'POST',
      body: form,
    });
  },

  mkdir: (parentPath: string, name: string) =>
    jsonFetch<FileMutationResponse>('/api/agent/files/mkdir', {
      method: 'POST',
      body: JSON.stringify({ parentPath, name }),
    }),

  remove: (path: string, recursive = false) =>
    jsonFetch<{ ok: boolean; path: string }>('/api/agent/files', {
      method: 'DELETE',
      body: JSON.stringify({ path, recursive }),
    }),

  downloadUrl: (path: string) =>
    `/api/agent/files/download?path=${encodeURIComponent(path)}`,
};
