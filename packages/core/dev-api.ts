import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { isIP } from 'node:net';
import {
  createSlide,
  deleteSlide,
  deleteSlideObjects,
  duplicateSlide,
  insertSlideObject,
  insertSlideObjects,
  isNewObjectKind,
  moveSlide,
  ProjectStoreError,
  readProject,
  readSlideObject,
  readSlideObjects,
  readSlideText,
  resizeCanvas,
  restoreCanvas,
  restoreSlide,
  restoreSlideContent,
  saveImageAsset,
  saveLayout,
  saveMarkdownList,
  saveObjectAttribute,
  savePresentationSettings,
  saveSlideSettings,
  saveSlideText,
  saveSlideTransition,
  type MasterElement,
  type MasterSettings,
  type SlideSettingsUpdate,
  type ThemeSettings,
  type Transition,
  type Project,
  type Slide,
} from './project.js';
import { isCanvasPolicy } from './canvas.js';
import { isListConversion } from './markdown-list.js';

export interface DevApiOptions {
  /** Project directory. Defaults to the Vite server root. */
  root?: string;
  editablePluginComponents?: readonly string[];
  /** Vite/Astro base path, such as `/mekurist/`. */
  base?: string;
  /** Middleware mount path when an upstream handler strips the public base. */
  routeBase?: string;
  /** Render one slide to HTML for the live preview endpoint. */
  renderSlide?: (project: Project, slide: Slide, base: string) => string | Promise<string>;
}

interface ConnectLike {
  use(handler: (request: IncomingMessage, response: ServerResponse, next: (error?: unknown) => void) => void): void;
}

interface DevServerLike {
  config: { root: string; base?: string };
  middlewares: ConnectLike;
}

interface VitePluginLike {
  name: string;
  apply: 'serve';
  configureServer(server: DevServerLike): void;
}

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_ASSET_BODY_BYTES = 28 * 1024 * 1024;
/** A slide size snapshot carries every layout file of the project. */
const MAX_CANVAS_BODY_BYTES = 32 * 1024 * 1024;
/** A paste carries up to 1,000,000 characters of source, escaped as JSON, and the layouts. */
const MAX_OBJECTS_BODY_BYTES = 8 * 1024 * 1024;

/** Vite dev-only plugin that exposes the local project read/save/duplicate API. */
export function devApi(options: DevApiOptions = {}): VitePluginLike {
  return {
    name: '@mekurist/core:dev-api',
    apply: 'serve',
    configureServer(server) {
      const root = path.resolve(options.root ?? server.config.root);
      const base = normalizeBase(options.base ?? server.config.base ?? '/');
      const basePrefix = normalizeBase(options.routeBase ?? base).slice(0, -1);

      server.middlewares.use((request, response, next) => {
        void handleRequest(request, response, next, {
          root,
          base,
          basePrefix,
          renderSlide: options.renderSlide,
          editablePluginComponents: options.editablePluginComponents,
        });
      });
    },
  };
}

interface HandlerContext {
  root: string;
  base: string;
  basePrefix: string;
  renderSlide?: DevApiOptions['renderSlide'];
  editablePluginComponents?: readonly string[];
}

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  next: (error?: unknown) => void,
  context: HandlerContext,
): Promise<void> {
  const rawUrl = request.url;
  if (!rawUrl || !rawUrl.startsWith('/') || rawUrl.startsWith('//')) return next();

  let url: URL;
  try {
    url = new URL(rawUrl, 'http://127.0.0.1');
  } catch {
    return next();
  }

  const apiRoot = `${context.basePrefix}/api`;
  if (!url.pathname.startsWith(`${apiRoot}/`)) return next();
  const route = url.pathname.slice(apiRoot.length);
  if (!['/project', '/layout', '/slides', '/duplicate', '/render', '/text', '/transition', '/objects', '/object-attributes', '/list', '/slide-content', '/assets', '/slide-settings', '/presentation', '/canvas'].includes(route)) return next();

  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');

  const host = singleHeader(request.headers.host);
  const origin = singleHeader(request.headers.origin);
  if (!host || !isLoopbackAuthority(host)) {
    return sendJson(response, 403, { error: 'The project API accepts loopback hosts only.' });
  }
  if (origin ? !isSameLoopbackOrigin(origin, host) : request.method !== 'GET') {
    return sendJson(response, 403, { error: 'A same-origin request is required.' });
  }

  try {
    if (route === '/project') {
      if (request.method !== 'GET') return methodNotAllowed(response, 'GET');
      return sendJson(response, 200, await readProject(context.root));
    }

    if (route === '/render') {
      if (request.method !== 'GET') return methodNotAllowed(response, 'GET');
      if (!context.renderSlide) return sendJson(response, 501, { error: 'Slide rendering is not configured.' });
      const id = url.searchParams.get('id');
      if (!id) return sendJson(response, 400, { error: 'A slide id is required.' });
      const project = await readProject(context.root);
      const slide = project.slides.find((candidate) => candidate.id === id);
      if (!slide) return sendJson(response, 404, { error: 'Slide was not found.' });
      let html: string;
      try {
        html = await context.renderSlide(project, slide, context.base);
      } catch (error) {
        return sendJson(response, 422, {
          error: error instanceof Error ? error.message : 'Slide rendering failed.',
        });
      }
      response.statusCode = 200;
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(html);
      return;
    }

    if (route === '/layout') {
      if (request.method !== 'PUT') return methodNotAllowed(response, 'PUT');
      const body = await readJsonBody(request);
      if (!isRecord(body) || typeof body.id !== 'string' || typeof body.revision !== 'string' || !('layout' in body)) {
        return sendJson(response, 400, { error: 'Expected { id, revision, layout }.' });
      }
      return sendJson(response, 200, await saveLayout(context.root, {
        id: body.id,
        revision: body.revision,
        layout: body.layout,
      }));
    }

    if (route === '/transition') {
      if (request.method !== 'PUT') return methodNotAllowed(response, 'PUT');
      const body = await readJsonBody(request);
      if (!isRecord(body) || typeof body.id !== 'string' || typeof body.revision !== 'string' ||
          !isTransition(body.transition)) {
        return sendJson(response, 400, { error: 'Expected { id, revision, transition }.' });
      }
      return sendJson(response, 200, await saveSlideTransition(context.root, {
        id: body.id,
        revision: body.revision,
        transition: body.transition,
      }));
    }

    if (route === '/slide-settings') {
      if (request.method !== 'PUT') return methodNotAllowed(response, 'PUT');
      const body = await readJsonBody(request);
      if (!isRecord(body) || typeof body.id !== 'string' || typeof body.revision !== 'string' ||
          !isSlideSettingsBody(body.settings)) {
        return sendJson(response, 400, {
          error: 'Expected { id, revision, settings: { transition?, layout?, section?, background?, hide?, show?, skip? } }.',
        });
      }
      return sendJson(response, 200, await saveSlideSettings(context.root, {
        id: body.id,
        revision: body.revision,
        settings: body.settings as SlideSettingsUpdate,
      }));
    }

    if (route === '/presentation') {
      if (request.method !== 'PUT') return methodNotAllowed(response, 'PUT');
      const body = await readJsonBody(request);
      const isSetting = (value: unknown) => value === undefined || value === null || isRecord(value);
      if (!isRecord(body) || typeof body.settingsRevision !== 'string' || !isSetting(body.theme) || !isSetting(body.master)) {
        return sendJson(response, 400, { error: 'Expected { settingsRevision, theme?, master? }.' });
      }
      return sendJson(response, 200, await savePresentationSettings(context.root, {
        settingsRevision: body.settingsRevision,
        ...(body.theme !== undefined ? { theme: body.theme as ThemeSettings | null } : {}),
        ...(body.master !== undefined ? { master: body.master as MasterSettings | null } : {}),
      }));
    }

    if (route === '/canvas') {
      if (request.method !== 'PUT') return methodNotAllowed(response, 'PUT');
      const body = await readJsonBody(request, MAX_CANVAS_BODY_BYTES);
      if (isRecord(body) && body.restore !== undefined) {
        if (typeof body.expect !== 'string' || !isRecord(body.restore)) {
          return sendJson(response, 400, { error: 'Expected { expect, restore: { format, settings, layouts } }.' });
        }
        return sendJson(response, 200, await restoreCanvas(context.root, { expect: body.expect, snapshot: body.restore }));
      }
      if (!isRecord(body) || typeof body.settingsRevision !== 'string' ||
          typeof body.width !== 'number' || typeof body.height !== 'number' ||
          (body.policy !== undefined && !isCanvasPolicy(body.policy))) {
        return sendJson(response, 400, { error: 'Expected { settingsRevision, width, height, policy?: "scale" | "keep" }.' });
      }
      return sendJson(response, 200, await resizeCanvas(context.root, {
        settingsRevision: body.settingsRevision,
        width: body.width,
        height: body.height,
        ...(body.policy !== undefined ? { policy: body.policy } : {}),
      }));
    }

    if (route === '/text') {
      if (request.method === 'GET') {
        const id = url.searchParams.get('id');
        const objectId = url.searchParams.get('objectId');
        if (!id || !objectId) return sendJson(response, 400, { error: 'A slide id and object id are required.' });
        return sendJson(response, 200, await readSlideText(context.root, { id, objectId }, context.editablePluginComponents));
      }
      if (request.method !== 'PUT') return methodNotAllowed(response, 'GET, PUT');
      const body = await readJsonBody(request);
      if (!isRecord(body) || typeof body.id !== 'string' || !body.id ||
          typeof body.objectId !== 'string' || !body.objectId ||
          typeof body.revision !== 'string' || typeof body.text !== 'string') {
        return sendJson(response, 400, { error: 'Expected { id, objectId, revision, text }.' });
      }
      return sendJson(response, 200, await saveSlideText(context.root, {
        id: body.id,
        objectId: body.objectId,
        revision: body.revision,
        text: body.text,
        runs: body.runs,
      }, context.editablePluginComponents));
    }

    if (route === '/objects') {
      if (request.method === 'GET') {
        const id = url.searchParams.get('id');
        const objectIds = url.searchParams.getAll('objectIds');
        if (id && objectIds.length) {
          if (objectIds.some((objectId) => !objectId)) return sendJson(response, 400, { error: 'Object ids must not be empty.' });
          return sendJson(response, 200, await readSlideObjects(context.root, { id, objectIds }));
        }
        const objectId = url.searchParams.get('objectId');
        if (!id || !objectId) return sendJson(response, 400, { error: 'A slide id and object id are required.' });
        return sendJson(response, 200, await readSlideObject(context.root, { id, objectId }));
      }
      if (request.method === 'DELETE') {
        const body = await readJsonBody(request);
        if (!isRecord(body) || typeof body.id !== 'string' || typeof body.revision !== 'string' ||
            !Array.isArray(body.objectIds) || !body.objectIds.every((value) => typeof value === 'string' && value)) {
          return sendJson(response, 400, { error: 'Expected { id, revision, objectIds }.' });
        }
        return sendJson(response, 200, await deleteSlideObjects(context.root, {
          id: body.id,
          revision: body.revision,
          objectIds: body.objectIds as string[],
        }));
      }
      if (request.method !== 'POST') return methodNotAllowed(response, 'GET, POST, DELETE');
      const body = await readJsonBody(request, MAX_OBJECTS_BODY_BYTES);
      if (isRecord(body) && body.objects !== undefined) {
        if (typeof body.id !== 'string' || typeof body.revision !== 'string' || !Array.isArray(body.objects) ||
            body.kind !== undefined || body.snippet !== undefined || body.layout !== undefined) {
          return sendJson(response, 400, { error: 'Expected { id, revision, objects: [{ snippet, layout? }] }.' });
        }
        return sendJson(response, 201, await insertSlideObjects(context.root, {
          id: body.id,
          revision: body.revision,
          objects: body.objects,
        }));
      }
      if (!isRecord(body) || typeof body.id !== 'string' || typeof body.revision !== 'string' ||
          (body.kind !== undefined && !isNewObjectKind(body.kind)) ||
          (body.snippet !== undefined && typeof body.snippet !== 'string') ||
          (body.asset !== undefined && typeof body.asset !== 'string') ||
          (body.alt !== undefined && typeof body.alt !== 'string')) {
        return sendJson(response, 400, { error: 'Expected { id, revision, kind or snippet, layout }.' });
      }
      return sendJson(response, 201, await insertSlideObject(context.root, {
        id: body.id,
        revision: body.revision,
        ...(body.kind !== undefined ? { kind: body.kind } : {}),
        ...(body.snippet !== undefined ? { snippet: body.snippet } : {}),
        ...(body.asset !== undefined ? { asset: body.asset } : {}),
        ...(body.alt !== undefined ? { alt: body.alt } : {}),
        ...(body.layout !== undefined ? { layout: body.layout } : {}),
      }));
    }

    if (route === '/object-attributes') {
      if (request.method !== 'PUT') return methodNotAllowed(response, 'PUT');
      const body = await readJsonBody(request);
      if (!isRecord(body) || typeof body.id !== 'string' || typeof body.revision !== 'string' ||
          typeof body.objectId !== 'string' || !body.objectId || typeof body.name !== 'string' ||
          (typeof body.value !== 'string' && body.value !== null)) {
        return sendJson(response, 400, { error: 'Expected { id, revision, objectId, name, value } with a string or null value.' });
      }
      return sendJson(response, 200, await saveObjectAttribute(context.root, {
        id: body.id,
        revision: body.revision,
        objectId: body.objectId,
        name: body.name,
        value: body.value,
      }));
    }

    if (route === '/list') {
      if (request.method !== 'PUT') return methodNotAllowed(response, 'PUT');
      const body = await readJsonBody(request);
      if (!isRecord(body) || typeof body.id !== 'string' || typeof body.revision !== 'string' ||
          typeof body.objectId !== 'string' || !body.objectId || !isListConversion(body.to)) {
        return sendJson(response, 400, { error: 'Expected { id, revision, objectId, to: "bulleted" | "numbered" | "paragraphs" }.' });
      }
      return sendJson(response, 200, await saveMarkdownList(context.root, {
        id: body.id,
        revision: body.revision,
        objectId: body.objectId,
        to: body.to,
      }));
    }

    if (route === '/slide-content') {
      if (request.method !== 'PUT') return methodNotAllowed(response, 'PUT');
      const body = await readJsonBody(request);
      if (!isRecord(body) || typeof body.id !== 'string' || typeof body.revision !== 'string' ||
          typeof body.source !== 'string' || !('layout' in body) ||
          (body.format !== undefined && body.format !== 'md' && body.format !== 'mdx')) {
        return sendJson(response, 400, { error: 'Expected { id, revision, source, layout }.' });
      }
      return sendJson(response, 200, await restoreSlideContent(context.root, {
        id: body.id,
        revision: body.revision,
        source: body.source,
        layout: body.layout,
        ...(body.format ? { format: body.format as 'md' | 'mdx' } : {}),
      }));
    }

    if (route === '/assets') {
      if (request.method !== 'POST') return methodNotAllowed(response, 'POST');
      const body = await readJsonBody(request, MAX_ASSET_BODY_BYTES);
      if (!isRecord(body) || typeof body.name !== 'string' || typeof body.data !== 'string' ||
          !/^[A-Za-z0-9+/]*={0,2}$/u.test(body.data)) {
        return sendJson(response, 400, { error: 'Expected { name, data } with base64 data.' });
      }
      return sendJson(response, 201, await saveImageAsset(context.root, {
        name: body.name,
        data: Buffer.from(body.data, 'base64'),
      }));
    }

    if (route === '/slides') {
      if (request.method === 'DELETE') {
        const body = await readJsonBody(request);
        if (!isRecord(body) || typeof body.id !== 'string' || typeof body.revision !== 'string') {
          return sendJson(response, 400, { error: 'Expected { id, revision }.' });
        }
        return sendJson(response, 200, await deleteSlide(context.root, { id: body.id, revision: body.revision }));
      }
      if (request.method === 'PATCH') {
        const body = await readJsonBody(request);
        if (!isRecord(body) || typeof body.id !== 'string' || typeof body.toIndex !== 'number') {
          return sendJson(response, 400, { error: 'Expected { id, toIndex }.' });
        }
        return sendJson(response, 200, await moveSlide(context.root, { id: body.id, toIndex: body.toIndex }));
      }
      if (request.method !== 'POST') return methodNotAllowed(response, 'POST, PATCH, DELETE');
      const body = await readJsonBody(request);
      if (isRecord(body) && body.restore !== undefined) {
        const restore = body.restore;
        if (!isRecord(restore) || typeof restore.index !== 'number' || !isRecord(restore.slide) ||
            typeof restore.slide.id !== 'string' || typeof restore.slide.title !== 'string' ||
            typeof restore.slide.source !== 'string' ||
            (restore.slide.format !== undefined && restore.slide.format !== 'md' && restore.slide.format !== 'mdx') ||
            (restore.slide.transition !== undefined && !isTransition(restore.slide.transition)) ||
            !['slideLayout', 'section', 'background'].every((key) => isOptionalString((restore.slide as Record<string, unknown>)[key])) ||
            !isOptionalStringList(restore.slide.hide) || !isOptionalStringList(restore.slide.show) ||
            (restore.slide.skip !== undefined && typeof restore.slide.skip !== 'boolean')) {
          return sendJson(response, 400, { error: 'Expected { restore: { index, slide } }.' });
        }
        const slide = restore.slide;
        return sendJson(response, 201, await restoreSlide(context.root, {
          index: restore.index,
          slide: {
            id: slide.id as string,
            title: slide.title as string,
            source: slide.source as string,
            layout: slide.layout,
            ...(slide.format ? { format: slide.format as 'md' | 'mdx' } : {}),
            ...(slide.transition ? { transition: slide.transition as Transition } : {}),
            ...(slide.slideLayout !== undefined ? { slideLayout: slide.slideLayout as string } : {}),
            ...(slide.section !== undefined ? { section: slide.section as string } : {}),
            ...(slide.background !== undefined ? { background: slide.background as string } : {}),
            ...(slide.hide !== undefined ? { hide: slide.hide as MasterElement[] } : {}),
            ...(slide.show !== undefined ? { show: slide.show as MasterElement[] } : {}),
            ...(slide.skip === true ? { skip: true } : {}),
          },
        }));
      }
      if (!isRecord(body) || (body.afterId !== undefined && (typeof body.afterId !== 'string' || !body.afterId))) {
        return sendJson(response, 400, { error: 'Expected an optional afterId.' });
      }
      return sendJson(response, 201, await createSlide(context.root, { afterId: body.afterId }));
    }

    if (route === '/duplicate') {
      if (request.method !== 'POST') return methodNotAllowed(response, 'POST');
      const body = await readJsonBody(request);
      if (!isRecord(body) || typeof body.id !== 'string' || typeof body.revision !== 'string') {
        return sendJson(response, 400, { error: 'Expected { id, revision }.' });
      }
      return sendJson(response, 200, await duplicateSlide(context.root, {
        id: body.id,
        revision: body.revision,
      }));
    }
  } catch (error) {
    if (error instanceof ProjectStoreError) {
      return sendJson(response, error.statusCode, { error: error.message });
    }
    if (error instanceof RequestBodyError) {
      return sendJson(response, error.statusCode, { error: error.message });
    }
    console.error('Mekurist project operation failed:', error);
    return sendJson(response, 500, { error: 'The project operation failed.' });
  }
}

class RequestBodyError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = 'RequestBodyError';
  }
}

async function readJsonBody(request: IncomingMessage, limit = MAX_BODY_BYTES): Promise<unknown> {
  const contentType = singleHeader(request.headers['content-type']);
  if (!contentType || contentType.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    throw new RequestBodyError('Content-Type must be application/json.', 415);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of request) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.byteLength;
      if (size > limit) throw new RequestBodyError(`Request body exceeds ${Math.round(limit / 1024 / 1024)} MiB.`, 413);
      chunks.push(bytes);
    }
  } catch (error) {
    if (error instanceof RequestBodyError) throw error;
    throw new RequestBodyError('Could not read request body.', 400);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new RequestBodyError('Request body is not valid JSON.', 400);
  }
}

function normalizeBase(value: string): string {
  let pathname = value;
  if (/^https?:\/\//i.test(value)) {
    try {
      pathname = new URL(value).pathname;
    } catch {
      throw new TypeError('The Vite base must be a valid URL or path.');
    }
  }
  if (!pathname.startsWith('/') || pathname.includes('?') || pathname.includes('#') || pathname.includes('\\')) {
    throw new TypeError('The Vite base must be an absolute URL path.');
  }
  const normalized = `/${pathname.split('/').filter(Boolean).join('/')}`;
  return normalized === '/' ? '/' : `${normalized}/`;
}

function singleHeader(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function isLoopbackAuthority(authority: string): boolean {
  if (!authority || authority.length > 255 || /[\s,@/\\]/.test(authority)) return false;
  let parsed: URL;
  try {
    parsed = new URL(`http://${authority}`);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) return false;
  if (parsed.host.toLowerCase() !== authority.toLowerCase()) return false;
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (hostname === 'localhost' || hostname === '::1') return true;
  if (isIP(hostname) !== 4) return false;
  const firstOctet = Number(hostname.split('.', 1)[0]);
  return firstOctet === 127;
}

function isSameLoopbackOrigin(origin: string, host: string): boolean {
  if (origin.length > 512) return false;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return false;
  if (parsed.pathname !== '/' || parsed.search || parsed.hash || !isLoopbackAuthority(parsed.host)) return false;
  return parsed.host.toLowerCase() === host.toLowerCase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Shape check for PUT /api/slide-settings; the project store validates the values. */
function isSlideSettingsBody(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return Object.entries(value).every(([key, setting]) => {
    if (key === 'hide' || key === 'show') return setting === null || isOptionalStringList(setting);
    if (key === 'skip') return setting === null || typeof setting === 'boolean';
    return ['transition', 'layout', 'section', 'background'].includes(key) && (setting === null || typeof setting === 'string');
  });
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string';
}

function isOptionalStringList(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.every((item) => typeof item === 'string'));
}

function isTransition(value: unknown): value is Transition {
  return value === 'none' || value === 'fade' || value === 'magic-move' || value === 'text-only';
}

function methodNotAllowed(response: ServerResponse, methods: string): void {
  response.setHeader('Allow', methods);
  sendJson(response, 405, { error: `Method not allowed. Use ${methods}.` });
}

function sendJson(response: ServerResponse, statusCode: number, body: unknown): void {
  response.statusCode = statusCode;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.end(JSON.stringify(body));
}
