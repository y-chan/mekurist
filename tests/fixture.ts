import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test as base } from '@playwright/test';

const exec = promisify(execFile);
const repo = fileURLToPath(new URL('../', import.meta.url));
const astroCli = path.join(repo, 'node_modules', 'astro', 'bin', 'astro.mjs');
const deploymentBase = '/deck';
const mimeTypes: Record<string, string> = {
  '.css': 'text/css',
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.webp': 'image/webp',
};

async function listen(server: Server) {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject).listen(0, '127.0.0.1', resolve);
  });
  return (server.address() as AddressInfo).port;
}

async function close(server: Server) {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function astro(root: string, ...args: string[]) {
  try {
    return await exec(process.execPath, [astroCli, ...args], {
      cwd: root,
      env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1', MEKURIST_BASE: deploymentBase },
      timeout: 40_000,
    });
  } catch (cause) {
    const error = cause as Error & { stderr?: string; stdout?: string };
    throw new Error([error.message, error.stdout, error.stderr].filter(Boolean).join('\n'), { cause });
  }
}

async function serveStatic<T>(root: string, use: (url: string) => Promise<T>) {
  const dist = path.join(root, 'dist');
  const server = createServer(async (request, response) => {
    try {
      const { pathname } = new URL(request.url ?? '/', 'http://127.0.0.1');
      const relative = pathname.slice(deploymentBase.length + 1);
      if (!pathname.startsWith(deploymentBase + '/') || relative.includes('..')) {
        response.writeHead(404).end();
        return;
      }
      const file = path.join(dist, relative.endsWith('/') || !relative ? relative + 'index.html' : relative);
      const contents = await readFile(file);
      response.writeHead(200, { 'Content-Type': mimeTypes[path.extname(file)] ?? 'application/octet-stream' });
      response.end(contents);
    } catch {
      response.writeHead(404).end();
    }
  });
  const port = await listen(server);
  try {
    return await use(`http://127.0.0.1:${port}${deploymentBase}/`);
  } finally {
    await close(server);
  }
}

/** The background dev server can accept connections before it serves pages; wait until it does. */
async function waitForServer(url: string, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      await response.arrayBuffer();
      if (response.ok) return;
      lastError = new Error(`${url} returned ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`The dev server did not start: ${String(lastError)}`);
}

interface Workspace {
  root: string;
  editorUrl: string;
  buildAndServe<T>(use: (url: string) => Promise<T>): Promise<T>;
}

export const test = base.extend<{ workspace: Workspace }>({
  workspace: async ({}, use, info) => {
    const root = await mkdtemp(path.join(tmpdir(), 'mekurist-e2e-'));
    let started = false;
    try {
      const entries = ['astro.config.mjs', 'package.json', 'tsconfig.json', 'presentation.json', 'mekurist.config.ts', 'plugins', 'packages', 'public', 'slides', 'src'];
      await Promise.all(entries.map((name) => cp(path.join(repo, name), path.join(root, name), { recursive: true })));
      await symlink(path.join(repo, 'node_modules'), path.join(root, 'node_modules'), 'junction');

      const reservation = createServer();
      const port = await listen(reservation);
      await close(reservation);
      started = true;
      await astro(root, 'dev', '--background', '--port', String(port));
      await waitForServer(`http://127.0.0.1:${port}${deploymentBase}/`);
      await use({
        root,
        editorUrl: `http://127.0.0.1:${port}${deploymentBase}/`,
        async buildAndServe(useStatic) {
          await astro(root, 'dev', 'stop');
          started = false;
          await astro(root, 'build');
          return serveStatic(root, useStatic);
        },
      });
    } finally {
      try {
        if (started) {
          if (info.status !== info.expectedStatus) {
            const logs = await astro(root, 'dev', 'logs').catch(() => undefined);
            if (logs?.stdout) await info.attach('Astro development server log', { body: logs.stdout, contentType: 'text/plain' });
          }
          await astro(root, 'dev', 'stop');
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  },
});
