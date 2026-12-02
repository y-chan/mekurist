import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { devApi } from './dev-api.js';

describe('dev API', () => {
  let root = '';
  let middleware: ((
    request: IncomingMessage,
    response: ServerResponse,
    next: (error?: unknown) => void,
  ) => void) | undefined;

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'mekurist-api-'));
    await mkdir(path.join(root, 'slides'));
    await writeFile(path.join(root, 'presentation.json'), JSON.stringify({
      version: 1,
      title: 'API fixture',
      width: 1280,
      height: 720,
      slides: [{ id: 'intro', title: 'Intro' }, { id: 'editable', title: 'Editable' }],
    }));
    await writeFile(path.join(root, 'slides/intro.md'), '# Intro\n');
    await writeFile(path.join(root, 'slides/editable.mdx'), '<Text id="caption">Before</Text>\n');

    const plugin = devApi({
      root,
      base: '/deck/',
      renderSlide: (_project, slide, base) => {
        if (slide.source.includes('broken')) throw new Error('MDX compile error: unexpected token');
        return `<main data-base="${base}">${slide.source}</main>`;
      },
    });
    plugin.configureServer({
      config: { root, base: '/deck/' },
      middlewares: { use: (handler) => { middleware = handler; } },
    });
  });

  afterAll(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  it('serves the project and render output under the configured base', async () => {
    const projectResponse = await request('/deck/api/project');
    expect(projectResponse.status).toBe(200);
    expect(JSON.parse(projectResponse.body).slides[0].id).toBe('intro');

    const renderResponse = await request('/deck/api/render?id=intro');
    expect(renderResponse.status).toBe(200);
    expect(renderResponse.body).toContain('data-base="/deck/"');
  });

  it('rejects cross-origin mutations and returns render errors without a stack', async () => {
    const blocked = await request('/deck/api/duplicate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://evil.invalid' },
      body: JSON.stringify({ id: 'intro', revision: 'ignored' }),
    });
    expect(blocked.status).toBe(403);

    await writeFile(path.join(root, 'slides/intro.md'), '# broken\n');
    const renderResponse = await request('/deck/api/render?id=intro');
    expect(renderResponse.status).toBe(422);
    expect(JSON.parse(renderResponse.body)).toEqual({ error: 'MDX compile error: unexpected token' });
  });

  it('reads and saves a plain MDX text block under the configured base', async () => {
    const url = '/deck/api/text';
    const target = { id: 'editable', objectId: 'caption' };
    const loaded = await request(`${url}?${new URLSearchParams(target)}`);
    expect(loaded.status).toBe(200);
    const before = JSON.parse(loaded.body);
    expect(before.text).toBe('Before');
    const put = {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:4321' },
      body: JSON.stringify({ ...target, revision: before.revision, text: 'After' }),
    };

    const saved = await request(url, put);
    expect(saved.status).toBe(200);
    expect(JSON.parse(saved.body).slides[1].source).toContain('After');
    const stale = await request(url, put);
    expect(stale.status).toBe(409);
    const unmatched = await request(`${url}?id=editable&objectId=missing`);
    expect(unmatched.status).toBe(422);
    const unsupported = await request(`${url}?id=intro&objectId=caption`);
    expect(unsupported.status).toBe(422);
  });

  it('validates object kinds and edits literal attributes', async () => {
    const headers = { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:4321' };
    const revision = async () => JSON.parse((await request('/deck/api/project')).body).slides[1].revision as string;
    const unknown = await request('/deck/api/objects', { method: 'POST', headers, body: JSON.stringify({ id: 'editable', revision: await revision(), kind: 'polygon' }) });
    expect(unknown.status).toBe(400);
    const inserted = await request('/deck/api/objects', { method: 'POST', headers, body: JSON.stringify({ id: 'editable', revision: await revision(), kind: 'arrow' }) });
    expect(inserted.status).toBe(201);
    expect(JSON.parse(inserted.body).objectId).toBe('arrow');

    const attribute = (value: unknown, name = 'head') => request('/deck/api/object-attributes', {
      method: 'PUT', headers, body: JSON.stringify({ id: 'editable', objectId: 'arrow', name, value, revision: '' }),
    });
    expect((await attribute(3)).status).toBe(400);
    const saved = await request('/deck/api/object-attributes', {
      method: 'PUT', headers, body: JSON.stringify({ id: 'editable', objectId: 'arrow', name: 'head', value: 'both', revision: await revision() }),
    });
    expect(saved.status).toBe(200);
    expect(JSON.parse(saved.body).slides[1].source).toContain('<Arrow id="arrow" head="both" />');
    expect((await attribute('none')).status).toBe(409);
    const refused = await request('/deck/api/object-attributes', {
      method: 'PUT', headers, body: JSON.stringify({ id: 'editable', objectId: 'arrow', name: 'id', value: 'other', revision: await revision() }),
    });
    expect(refused.status).toBe(422);
  });

  it('copies and pastes several objects in one request each', async () => {
    const headers = { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:4321' };
    const revision = async () => JSON.parse((await request('/deck/api/project')).body).slides[1].revision as string;
    const copied = await request(`/deck/api/objects?${new URLSearchParams([['id', 'editable'], ['objectIds', 'caption'], ['objectIds', 'caption']])}`);
    expect(copied.status).toBe(200);
    const { objects } = JSON.parse(copied.body) as { objects: { objectId: string; snippet: string }[] };
    expect(objects.map((object) => object.objectId)).toEqual(['caption']);
    expect((await request('/deck/api/objects?id=editable&objectIds=caption&objectIds=missing')).status).toBe(422);

    const paste = (body: unknown) => request('/deck/api/objects', { method: 'POST', headers, body: JSON.stringify(body) });
    const pasted = await paste({ id: 'editable', revision: await revision(), objects: [...objects, ...objects] });
    expect(pasted.status).toBe(201);
    expect(JSON.parse(pasted.body).objectIds).toEqual(['caption-2', 'caption-3']);
    expect((await paste({ id: 'editable', revision: await revision(), objects: 'caption' })).status).toBe(400);
    expect((await paste({ id: 'editable', revision: await revision(), objects, kind: 'text' })).status).toBe(400);
    expect((await paste({ id: 'editable', revision: await revision(), objects: [] })).status).toBe(422);
    expect((await paste({ id: 'editable', revision: 'stale', objects })).status).toBe(409);
  });

  it('adds a Markdown list and changes its kind', async () => {
    const headers = { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:4321' };
    const revision = async () => JSON.parse((await request('/deck/api/project')).body).slides[1].revision as string;
    const inserted = await request('/deck/api/objects', { method: 'POST', headers, body: JSON.stringify({ id: 'editable', revision: await revision(), kind: 'list' }) });
    expect(inserted.status).toBe(201);
    const { objectId } = JSON.parse(inserted.body) as { objectId: string };
    expect(objectId).toMatch(/^md-block-/);
    const list = (to: unknown) => request('/deck/api/list', {
      method: 'PUT', headers, body: JSON.stringify({ id: 'editable', revision: '', objectId, to }),
    });
    expect((await list('checklist')).status).toBe(400);
    expect((await list('numbered')).status).toBe(409);
    const saved = await request('/deck/api/list', {
      method: 'PUT', headers, body: JSON.stringify({ id: 'editable', revision: await revision(), objectId, to: 'numbered' }),
    });
    expect(saved.status).toBe(200);
    expect(JSON.parse(saved.body)).toMatchObject({ objectId });
    expect(JSON.parse(saved.body).project.slides[1].source).toMatch(/\n1\. Item\n$/);
  });

  async function request(
    url: string,
    options: { method?: string; headers?: Record<string, string>; body?: string } = {},
  ): Promise<{ status: number; headers: Record<string, string>; body: string }> {
    const chunks = options.body ? [Buffer.from(options.body)] : [];
    const incoming = Object.assign(Readable.from(chunks), {
      method: options.method ?? 'GET',
      url,
      headers: {
        host: '127.0.0.1:4321',
        ...Object.fromEntries(Object.entries(options.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value])),
      },
    }) as unknown as IncomingMessage;
    const headers: Record<string, string> = {};

    return new Promise((resolve) => {
      const outgoing = {
        statusCode: 200,
        setHeader(name: string, value: string) { headers[name.toLowerCase()] = value; },
        end(body = '') { resolve({ status: this.statusCode, headers, body: String(body) }); },
      };
      if (!middleware) throw new Error('Vite middleware was not registered.');
      middleware(incoming, outgoing as unknown as ServerResponse, () => {
        outgoing.statusCode = 404;
        outgoing.end();
      });
    });
  }
});
