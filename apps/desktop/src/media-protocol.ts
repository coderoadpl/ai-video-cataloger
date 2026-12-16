import { protocol } from 'electron';

import { parseMediaUrl, resolveScopedMediaFile, type MediaRoot } from './media-scope.js';
import { serveFile } from './media-serve.js';

export interface MediaProtocolDeps {
  getCurrentFolder(): Promise<string | null>;
  getCatalogMediaRoots?(currentFolder: string | null): Promise<readonly MediaRoot[]>;
}

export const registerMediaScheme = (): void => {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'media', privileges: { standard: true, stream: true, bypassCSP: false } },
  ]);
};

export const registerMediaProtocolHandler = (deps: MediaProtocolDeps): void => {
  let cachedRoots: { folder: string | null; expiresAt: number; roots: Promise<readonly MediaRoot[]> } | null = null;
  const rootsFor = (folder: string | null): Promise<readonly MediaRoot[]> => {
    if (cachedRoots !== null && cachedRoots.folder === folder && cachedRoots.expiresAt > Date.now()) return cachedRoots.roots;
    const roots = (deps.getCatalogMediaRoots?.(folder) ?? Promise.resolve([])).catch((error: unknown) => {
      if (cachedRoots?.roots === roots) cachedRoots = null;
      throw error;
    });
    cachedRoots = { folder, expiresAt: Date.now() + 2_000, roots };
    return roots;
  };
  protocol.handle('media', async (request): Promise<Response> => {
    const requestedPath = parseMediaUrl(request.url);
    if (requestedPath === null) return new Response(null, { status: 403 });

    const folder = await deps.getCurrentFolder();
    const resolved = await resolveScopedMediaFile(requestedPath, folder, await rootsFor(folder));
    if (resolved === null) return new Response(null, { status: 403 });

    return serveFile(resolved.path, request.headers.get('Range'), request.method, resolved.size);
  });
};
