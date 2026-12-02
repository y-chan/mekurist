import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test as base } from '@playwright/test';

const exec = promisify(execFile);
const repo = fileURLToPath(new URL('../', import.meta.url));
const viteCli = path.join(repo, 'node_modules', 'vite', 'bin', 'vite.js');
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

const viteEnv = () => ({ ...process.env, MEKURIST_BASE: deploymentBase });

async function build(root: string) {
  try {
    return await exec(process.execPath, [viteCli, 'build'], { cwd: root, env: viteEnv(), timeout: 40_000 });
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

interface DevServer {
  process: ChildProcess;
  log: string[];
}

function startDevServer(root: string, port: number): DevServer {
  const child = spawn(process.execPath, [viteCli, '--port', String(port), '--strictPort'], { cwd: root, env: viteEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
  const log: string[] = [];
  child.stdout.on('data', (chunk) => log.push(String(chunk)));
  child.stderr.on('data', (chunk) => log.push(String(chunk)));
  return { process: child, log };
}

async function stopDevServer(server: DevServer) {
  if (server.process.exitCode !== null || server.process.signalCode !== null) return;
  const exited = new Promise((resolve) => server.process.once('exit', resolve));
  server.process.kill();
  await exited;
}

/** The dev server can accept connections before it serves pages; wait until it does. */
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
    let server: DevServer | undefined;
    try {
      const entries = ['vite.config.ts', 'package.json', 'tsconfig.json', 'presentation.json', 'mekurist.config.ts', 'plugins', 'packages', 'public', 'slides', 'src'];
      await Promise.all(entries.map((name) => cp(path.join(repo, name), path.join(root, name), { recursive: true })));
      // Link the installed packages one by one so that each workspace keeps its own Vite cache
      // (node_modules/.vite); Vite's cache hash includes the root, so a shared cache is rebuilt
      // by every parallel dev server and reloads the other workspaces' pages.
      await mkdir(path.join(root, 'node_modules'));
      const installed = (await readdir(path.join(repo, 'node_modules'))).filter((name) => !name.startsWith('.vite'));
      await Promise.all(installed.map((name) =>
        symlink(path.join(repo, 'node_modules', name), path.join(root, 'node_modules', name), 'junction')));

      const reservation = createServer();
      const port = await listen(reservation);
      await close(reservation);
      server = startDevServer(root, port);
      await waitForServer(`http://127.0.0.1:${port}${deploymentBase}/`);
      await use({
        root,
        editorUrl: `http://127.0.0.1:${port}${deploymentBase}/`,
        async buildAndServe(useStatic) {
          if (server) await stopDevServer(server);
          server = undefined;
          await build(root);
          return serveStatic(root, useStatic);
        },
      });
    } finally {
      try {
        if (server) {
          if (info.status !== info.expectedStatus && server.log.length) {
            await info.attach('Vite development server log', { body: server.log.join(''), contentType: 'text/plain' });
          }
          await stopDevServer(server);
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  },
});
