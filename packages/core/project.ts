import { constants as fsConstants } from 'node:fs';
import {
  link,
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  unlink,
} from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import matter from 'gray-matter';
import { createProcessor } from '@mdx-js/mdx';
import remarkFrontmatter from 'remark-frontmatter';
import { readMdxTextContent, replaceMdxText } from './mdx-text.js';
import { setLiteralAttribute } from './jsx-attributes.js';
import { anchorMarkdownObjects, locateMarkdownBlock, readMarkdownText, replaceMarkdownText } from './markdown-text.js';
import { appendMarkdownList, convertMarkdownBlock, type ListConversion } from './markdown-list.js';
import {
  appendSource,
  assertParsable,
  convertMarkdownToMdx,
  listJsxObjects,
  orderedObjectIds,
  prepareSnippet,
  readObjectSource,
  readObjectSources,
  removeObjectSource,
  SAFE_OBJECT_ID,
  sourceObjectIds,
  uniqueObjectId,
} from './objects.js';
import {
  canvasTransform,
  convertLayout,
  isCanvasDimension,
  isCanvasPolicy,
  isIdentityTransform,
  MAX_CANVAS_SIZE,
  MIN_CANVAS_SIZE,
  scaleThemeFontSize,
  type CanvasPolicy,
} from './canvas.js';
import { dropLoneGroups, isGroupId, keepWholeGroups, regroupPasted } from './groups.js';
import { resolveTheme } from '../renderer/design.js';
import { isImageCrop, type ImageCrop } from '../sdk/crop.js';
import { isVerticalAlign, type VerticalAlign } from '../sdk/vertical-align.js';

export type Transition = 'none' | 'fade' | 'magic-move' | 'text-only';

/** Master elements that a slide can hide or show. */
export type MasterElement = 'header' | 'footer' | 'pageNumber' | 'logo';

/** Colors, fonts and base font size of every slide. See docs/theme-master-layout.md. */
export interface ThemeSettings {
  preset?: string;
  background?: string;
  foreground?: string;
  accent?: string;
  muted?: string;
  fontFamily?: string;
  headingFontFamily?: string;
  fontSize?: number;
}

/** Header, footer, page number and logo shared by every slide. */
export interface MasterSettings {
  author?: string;
  affiliation?: string;
  date?: string;
  logo?: string;
  header?: string;
  footer?: string;
  pageNumber?: string;
}

/** Per-slide settings stored on the manifest entry or the mekurist:slide marker. */
export interface SlideSettings {
  transition?: Transition;
  layout?: string;
  section?: string;
  background?: string;
  hide?: MasterElement[];
  show?: MasterElement[];
  /** Leave the slide out of the presentation; it stays in the project and the editor. */
  skip?: boolean;
}

/** A change to slide settings: `null` removes a setting, a missing key keeps it. */
export type SlideSettingsUpdate = { [Key in keyof SlideSettings]?: SlideSettings[Key] | null };

export interface LayoutObject {
  position?: { x: number; y: number };
  size?: { width: number; height: number };
  rotation?: number;
  zIndex?: number;
  /** Visible region of an image as fractions of its natural size; see packages/sdk/crop.ts. */
  crop?: ImageCrop;
  /** Content alignment inside the box; see packages/sdk/vertical-align.ts. `top` is the default and is not stored. */
  verticalAlign?: Exclude<VerticalAlign, 'top'>;
  style?: Record<string, string | number>;
  /** Group ID shared by every member of a group, such as `group-1`; see groups.ts. */
  group?: string;
  /** Locked objects cannot be moved, resized or deleted in the editor. Only `true` is stored. */
  locked?: true;
}

export interface SlideLayout {
  version: 1;
  objects: Record<string, LayoutObject>;
}

export interface Slide {
  id: string;
  title: string;
  source: string;
  revision: string;
  transition?: Transition;
  /** Layout template name (the `layout` key of the manifest entry or marker). */
  slideLayout?: string;
  section?: string;
  background?: string;
  hide?: MasterElement[];
  show?: MasterElement[];
  /** Skipped slides are not part of the presentation. */
  skip?: true;
  /** Source format inferred from slides/<id>.md or slides/<id>.mdx. */
  format?: 'md' | 'mdx';
  /** True when ordinary Markdown blocks in an MDX slide are editable on the canvas. */
  editableMarkdown?: boolean;
  /** Asset paths in presentation.mdx resolve from the project root. */
  assetRoot?: 'project' | 'slides';
  layout: SlideLayout;
}

export interface Project {
  title: string;
  width: number;
  height: number;
  theme: ThemeSettings;
  master: MasterSettings;
  /** Covers the title, canvas size, theme and master. */
  settingsRevision: string;
  slides: Slide[];
}

interface ManifestSlide {
  id: string;
  title: string;
  transition?: Transition;
  layout?: string;
  section?: string;
  background?: string;
  hide?: MasterElement[];
  show?: MasterElement[];
  skip?: boolean;
  [key: string]: unknown;
}

interface Manifest {
  version: 1;
  title: string;
  width: number;
  height: number;
  slides: ManifestSlide[];
  [key: string]: unknown;
}

interface FileSource {
  relativePath: string;
  bytes: Buffer;
  text: string;
  format: 'md' | 'mdx';
  editableMarkdown?: boolean;
  container?: { start: number; end: number };
}

interface SnapshotSlide {
  manifestSlide: ManifestSlide;
  sourceFile: FileSource;
  layout: SlideLayout;
  layoutBytes?: Buffer;
  projectSlide: Slide;
}

interface ProjectSnapshot {
  root: string;
  manifestPath: string;
  manifest: Manifest;
  manifestBytes: Buffer;
  storageFormat: 'split' | 'single-mdx';
  singleFileText?: string;
  project: Project;
  slides: Map<string, SnapshotSlide>;
}

export class ProjectStoreError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 422) {
    super(message);
    this.name = 'ProjectStoreError';
    this.statusCode = statusCode;
  }
}

export class RevisionConflictError extends ProjectStoreError {
  constructor(message = 'The slide changed on disk. Reload it before saving.') {
    super(message, 409);
    this.name = 'RevisionConflictError';
  }
}

const SAFE_SLIDE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const SLIDE_SETTING_KEYS = ['transition', 'layout', 'section', 'background', 'hide', 'show', 'skip'] as const;
const MASTER_ELEMENTS: readonly MasterElement[] = ['header', 'footer', 'pageNumber', 'logo'];
const THEME_PRESETS = ['default', 'dark', 'paper'];
const THEME_CSS_KEYS = ['background', 'foreground', 'accent', 'muted', 'fontFamily', 'headingFontFamily'] as const;
const MASTER_TEXT_KEYS = ['author', 'affiliation', 'date', 'header', 'footer', 'pageNumber'] as const;
const LAYOUT_NAME = /^[a-z0-9-]+$/u;
const LINE_BREAK = /[\n\r\v\f\u0085\u2028\u2029]/u;
const MAX_LAYOUT_BYTES = 2 * 1024 * 1024;
const UTF8_BOM = Buffer.from('\uFEFF', 'utf8');
const projectMutationLocks = new Map<string, Promise<void>>();
const singleMdxParser = createProcessor({ format: 'mdx', remarkPlugins: [remarkFrontmatter] });

interface MdxNode {
  type?: string;
  depth?: number;
  value?: string;
  children?: MdxNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
}

/** Read and validate a Mekurist project rooted at `projectRoot`. */
export async function readProject(projectRoot = process.cwd()): Promise<Project> {
  return (await readProjectSnapshot(projectRoot)).project;
}

/**
 * Persist a new layout only if the caller's source+layout revision is current.
 */
export async function saveLayout(
  projectRoot: string,
  input: { id: string; revision: string; layout: unknown },
): Promise<Project> {
  const layout = validateLayout(input.layout);
  return withProjectMutationLock(projectRoot, async () => {
    const snapshot = await readProjectSnapshot(projectRoot);
    const current = snapshot.slides.get(input.id);
    if (!current || current.projectSlide.revision !== input.revision) {
      throw new RevisionConflictError();
    }

    const layoutFile = `slides/${input.id}.layout.json`;
    const target = safeJoin(snapshot.root, layoutFile);
    const assertRevision = async (expected: string) => {
      const latest = await readProjectSnapshot(snapshot.root);
      if (latest.slides.get(input.id)?.projectSlide.revision !== expected) {
        throw new RevisionConflictError();
      }
    };

    const original = current.sourceFile;
    const positioned = new Set(Object.entries(layout.objects).filter(([, object]) => object.position).map(([id]) => id));
    let source = original.text;
    if (snapshot.storageFormat === 'single-mdx') {
      source = ensureSlideMarker(source, input.id, manifestSlideSettings(current.manifestSlide));
      source = editSource(() => anchorMarkdownObjects(source, input.id, positioned, 'mdx'));
    } else {
      source = editSource(() => anchorMarkdownObjects(original.text, input.id, positioned, original.format));
    }
    let expectedRevision = input.revision;
    if (source !== original.text) {
      const bytes = encodeSource(original, source);
      await writeSlideSource(snapshot, current, source, bytes, input.revision);
      expectedRevision = calculateRevision(snapshot.manifest, current.manifestSlide, { ...original, bytes }, current.layoutBytes);
    }

    try {
      await ensureSlidesDirectory(snapshot.root);
      await assertSafeDestination(snapshot.root, layoutFile, true);
      await atomicWrite(target, serializeLayout(layout), async () => {
        await assertRevision(expectedRevision);
        await assertSafeDestination(snapshot.root, layoutFile, true);
      });
    } catch (error) {
      if (expectedRevision !== input.revision && snapshot.storageFormat !== 'single-mdx') {
        await atomicWrite(safeJoin(snapshot.root, original.relativePath), original.bytes, async () => {
          await assertRevision(expectedRevision);
          await assertSafeDestination(snapshot.root, original.relativePath, false);
        }).catch(() => undefined); // If another writer has changed the files, retain the ID comments.
      }
      throw error;
    }
    return readProject(snapshot.root);
  });
}

/** Persist the transition used when moving between this slide and its neighbor. */
export async function saveSlideTransition(
  projectRoot: string,
  input: { id: string; revision: string; transition: Transition },
): Promise<Project> {
  if (!isTransition(input.transition)) throw new ProjectStoreError('The slide transition is unsupported.');
  return saveSlideSettings(projectRoot, { id: input.id, revision: input.revision, settings: { transition: input.transition } });
}

/**
 * Change a slide's transition, layout, section, background, master visibility and skip flag.
 * A key set to `null` removes the setting; a missing key keeps it. `skip: false` removes the flag.
 */
export async function saveSlideSettings(
  projectRoot: string,
  input: { id: string; revision: string; settings: SlideSettingsUpdate },
): Promise<Project> {
  const update = validateSlideSettingsUpdate(input.settings);
  return withProjectMutationLock(projectRoot, async () => {
    const snapshot = await readProjectSnapshot(projectRoot);
    const slide = snapshot.slides.get(input.id);
    if (!slide || slide.projectSlide.revision !== input.revision) throw new RevisionConflictError();
    const current = manifestSlideSettings(slide.manifestSlide);
    const next: SlideSettings = { ...current };
    for (const [key, value] of Object.entries(update) as [keyof SlideSettings, unknown][]) {
      if (value === null) delete next[key];
      else (next as Record<string, unknown>)[key] = value;
    }
    const normalized = normalizeSlideSettings(next);
    if (canonicalJson(normalized) === canonicalJson(normalizeSlideSettings(current))) return snapshot.project;

    if (snapshot.storageFormat === 'single-mdx') {
      const updated = ensureSlideMarker(slide.sourceFile.text, input.id, normalized);
      const bytes = encodeSource(slide.sourceFile, updated);
      await writeSlideSource(snapshot, slide, updated, bytes, input.revision);
    } else {
      const slides = snapshot.manifest.slides.map((candidate) => {
        if (candidate.id !== input.id) return candidate;
        // Assigning an existing key keeps its position; only changed keys are touched.
        const entry: Record<string, unknown> = { ...candidate };
        for (const key of Object.keys(update) as (keyof SlideSettings)[]) {
          if (normalized[key] === undefined) delete entry[key];
          else entry[key] = normalized[key];
        }
        return entry as ManifestSlide;
      });
      await writeManifest(snapshot, { ...snapshot.manifest, slides }, input.id, input.revision);
    }
    return readProject(snapshot.root);
  });
}

/**
 * Replace the presentation theme and/or master. A given object replaces the
 * whole setting, `null` removes it and a missing key keeps it.
 */
export async function savePresentationSettings(
  projectRoot: string,
  input: { settingsRevision: string; theme?: ThemeSettings | null; master?: MasterSettings | null },
): Promise<Project> {
  const theme = input.theme === undefined || input.theme === null ? input.theme : validateTheme(input.theme, 'theme');
  const master = input.master === undefined || input.master === null ? input.master : validateMaster(input.master, 'master');
  return withProjectMutationLock(projectRoot, async () => {
    const snapshot = await readProjectSnapshot(projectRoot);
    const { project } = snapshot;
    if (project.settingsRevision !== input.settingsRevision) {
      throw new RevisionConflictError('The presentation settings changed on disk. Reload them before saving.');
    }
    const changes: { theme?: ThemeSettings; master?: MasterSettings } = {};
    if (theme !== undefined) changes.theme = theme ?? {};
    if (master !== undefined) changes.master = master ?? {};
    const unchanged = (changes.theme === undefined || canonicalJson(changes.theme) === canonicalJson(project.theme)) &&
      (changes.master === undefined || canonicalJson(changes.master) === canonicalJson(project.master));
    if (unchanged) return project;

    if (snapshot.storageFormat === 'single-mdx') {
      const text = snapshot.singleFileText!;
      const updated = replaceFrontmatterSettings(text, Object.fromEntries(Object.entries(changes)
        .map(([key, value]) => [key, Object.keys(value).length ? value : undefined])));
      await assertSafeDestination(snapshot.root, 'presentation.mdx', false);
      await atomicWrite(snapshot.manifestPath, encodeWholeSource(snapshot.manifestBytes, updated), async () => {
        const latest = await readProjectSnapshot(snapshot.root);
        if (latest.storageFormat !== 'single-mdx' || !latest.manifestBytes.equals(snapshot.manifestBytes)) {
          throw new RevisionConflictError('The presentation settings changed on disk. Reload them before saving.');
        }
        await assertSafeDestination(snapshot.root, 'presentation.mdx', false);
      });
    } else {
      let manifest = snapshot.manifest;
      for (const [key, value] of Object.entries(changes)) {
        manifest = setManifestKey(manifest, key, Object.keys(value).length ? value : undefined);
      }
      await writeManifest(snapshot, manifest);
    }
    return readProject(snapshot.root);
  });
}

/**
 * The exact text of every file a slide-size change can touch, used to undo
 * and redo it byte for byte. See docs/slide-size.md.
 */
export interface CanvasSnapshot {
  /** Hash of `format`, `settings` and `layouts`. Send it as `expect` to restore another snapshot. */
  revision: string;
  format: 'split' | 'single-mdx';
  /**
   * The whole presentation.json, or the presentation.mdx frontmatter block
   * together with one line break that follows it (empty without frontmatter).
   */
  settings: string;
  /** Layout file text by slide ID, or null for a slide without a layout file. */
  layouts: Record<string, string | null>;
}

export interface ResizeCanvasInput {
  settingsRevision: string;
  width: number;
  height: number;
  /** `scale` (default) or `keep`. */
  policy?: CanvasPolicy;
}

const CANVAS_CONFLICT = 'The slide size or layouts changed on disk since then.';
/** Keys that a slide-size change and its undo may change in presentation.json or the frontmatter. */
const CANVAS_SETTING_KEYS = ['width', 'height', 'theme'];

/**
 * Change the canvas size and convert every slide layout with `policy`.
 *
 * The layout files are written first and the settings file last, each one
 * atomically after checking that it still has the bytes this call read. This
 * is not one transaction: if a later write fails, the files already written
 * are put back when they still hold what this call wrote. Returns the exact
 * file contents before and after for undo (see restoreCanvas).
 */
export async function resizeCanvas(
  projectRoot: string,
  input: ResizeCanvasInput,
): Promise<{ project: Project; before: CanvasSnapshot; after: CanvasSnapshot }> {
  if (!isCanvasDimension(input.width) || !isCanvasDimension(input.height)) {
    throw new ProjectStoreError(`The slide width and height must be whole numbers from ${MIN_CANVAS_SIZE} to ${MAX_CANVAS_SIZE}.`);
  }
  const policy = input.policy ?? 'scale';
  if (!isCanvasPolicy(policy)) throw new ProjectStoreError('The resize policy must be "scale" or "keep".');
  return withProjectMutationLock(projectRoot, async () => {
    const snapshot = await readProjectSnapshot(projectRoot);
    const { project } = snapshot;
    if (project.settingsRevision !== input.settingsRevision) {
      throw new RevisionConflictError('The presentation settings changed on disk. Reload them before saving.');
    }
    const before = canvasSnapshotOf(snapshot);
    if (input.width === project.width && input.height === project.height) return { project, before, after: before };

    const transform = canvasTransform(project, input, policy);
    const layouts: CanvasFileWrite[] = [];
    if (!isIdentityTransform(transform)) {
      for (const slide of snapshot.slides.values()) {
        if (!slide.layoutBytes) continue;
        const next = serializeLayout(convertLayout(slide.layout, transform));
        if (!next.equals(slide.layoutBytes)) {
          layouts.push({ relative: `slides/${slide.projectSlide.id}.layout.json`, original: slide.layoutBytes, next });
        }
      }
    }

    // Flow text follows the theme size, so it is scaled with everything else.
    const changes: Record<string, unknown> = { width: input.width, height: input.height };
    if (policy === 'scale' && transform.scale !== 1) {
      const fontSize = scaleThemeFontSize(resolveTheme(project.theme).fontSize, transform.scale);
      const ownTheme = snapshot.storageFormat === 'split' && isRecord(snapshot.manifest.theme) ? snapshot.manifest.theme : project.theme;
      changes.theme = { ...ownTheme, fontSize };
    }
    let settingsBytes: Buffer;
    if (snapshot.storageFormat === 'single-mdx') {
      settingsBytes = encodeWholeSource(snapshot.manifestBytes, replaceFrontmatterSettings(snapshot.singleFileText!, changes));
    } else {
      let manifest = snapshot.manifest;
      for (const [key, value] of Object.entries(changes)) manifest = setManifestKey(manifest, key, value);
      settingsBytes = serializeManifest(manifest);
    }
    await commitCanvasFiles(snapshot, layouts, settingsBytes);
    const latest = await readProjectSnapshot(snapshot.root);
    return { project: latest.project, before, after: canvasSnapshotOf(latest) };
  });
}

/**
 * Put back a snapshot returned by resizeCanvas or restoreCanvas, for undo and
 * redo. `expect` is the revision of the snapshot the files must match now;
 * otherwise nothing is written and the call fails with status 409. Only the
 * canvas size, the theme and the layout files can change this way.
 */
export async function restoreCanvas(
  projectRoot: string,
  input: { expect: string; snapshot: unknown },
): Promise<{ project: Project; snapshot: CanvasSnapshot }> {
  const target = validateCanvasSnapshot(input.snapshot);
  return withProjectMutationLock(projectRoot, async () => {
    const snapshot = await readProjectSnapshot(projectRoot);
    const current = canvasSnapshotOf(snapshot);
    if (current.revision !== input.expect || current.format !== target.format ||
        canonicalJson(Object.keys(current.layouts).sort()) !== canonicalJson(Object.keys(target.layouts).sort())) {
      throw new RevisionConflictError(CANVAS_CONFLICT);
    }

    let settingsBytes: Buffer;
    if (snapshot.storageFormat === 'single-mdx') {
      const text = target.settings + splitFrontmatter(snapshot.singleFileText!).body;
      if (splitFrontmatter(text).prefix !== target.settings) throw new ProjectStoreError('The snapshot frontmatter is invalid.');
      const data = (raw: string) => {
        try {
          return matter(raw).data as Record<string, unknown>;
        } catch {
          throw new ProjectStoreError('The snapshot frontmatter is invalid.');
        }
      };
      assertOnlyCanvasKeysDiffer(data(snapshot.singleFileText!), data(text), 'presentation.mdx');
      settingsBytes = encodeWholeSource(snapshot.manifestBytes, text);
    } else {
      assertOnlyCanvasKeysDiffer(snapshot.manifest, parseManifest(target.settings), 'presentation.json');
      settingsBytes = Buffer.from(target.settings, 'utf8');
    }

    const layouts: CanvasFileWrite[] = [];
    for (const [id, text] of Object.entries(target.layouts)) {
      const original = snapshot.slides.get(id)?.layoutBytes;
      const next = text === null ? undefined : Buffer.from(text, 'utf8');
      if (next) parseLayout(text!.replace(/^﻿/u, ''), `Layout of slide "${id}"`);
      if (original && next ? original.equals(next) : original === next) continue;
      layouts.push({ relative: `slides/${id}.layout.json`, ...(original ? { original } : {}), ...(next ? { next } : {}) });
    }
    await commitCanvasFiles(snapshot, layouts, settingsBytes);
    const latest = await readProjectSnapshot(snapshot.root);
    return { project: latest.project, snapshot: canvasSnapshotOf(latest) };
  });
}

interface CanvasFileWrite {
  relative: string;
  /** Bytes the file must still have; undefined when it must not exist. */
  original?: Buffer;
  /** Bytes to write; undefined to remove the file. */
  next?: Buffer;
}

/**
 * Write layout files, then the settings file. Each write checks the file and
 * the settings file are unchanged since `snapshot`; on failure the files
 * already written are restored where they still hold the new bytes.
 */
async function commitCanvasFiles(snapshot: ProjectSnapshot, layouts: CanvasFileWrite[], settingsBytes: Buffer): Promise<void> {
  const settingsRelative = snapshot.storageFormat === 'single-mdx' ? 'presentation.mdx' : 'presentation.json';
  const settings: CanvasFileWrite = { relative: settingsRelative, original: snapshot.manifestBytes, next: settingsBytes };
  const assertUnchanged = async (file: CanvasFileWrite) => {
    const now = await readSafeFile(snapshot.root, file.relative, true);
    if (file.original ? !now?.equals(file.original) : now !== undefined) throw new RevisionConflictError(CANVAS_CONFLICT);
  };
  const apply = async (file: CanvasFileWrite, bytes: Buffer | undefined, checks: CanvasFileWrite[]) => {
    const target = safeJoin(snapshot.root, file.relative);
    await assertSafeDestination(snapshot.root, file.relative, true);
    const beforeCommit = async () => {
      for (const check of checks) await assertUnchanged(check);
      await assertSafeDestination(snapshot.root, file.relative, true);
    };
    if (bytes) {
      await atomicWrite(target, bytes, beforeCommit);
    } else {
      await beforeCommit();
      await unlink(target).catch((error) => {
        if (!isCode(error, 'ENOENT')) throw error;
      });
    }
  };

  if (layouts.length) await ensureSlidesDirectory(snapshot.root);
  const written: CanvasFileWrite[] = [];
  try {
    for (const file of layouts) {
      await apply(file, file.next, [file, settings]);
      written.push(file);
    }
    if (!settingsBytes.equals(snapshot.manifestBytes)) await apply(settings, settingsBytes, [settings]);
  } catch (error) {
    for (const file of written.reverse()) {
      // Put a file back only if it still holds what this call wrote.
      await apply(file, file.original, [{ relative: file.relative, ...(file.next ? { original: file.next } : {}) }])
        .catch(() => undefined);
    }
    throw error;
  }
}

function canvasSnapshotOf(snapshot: ProjectSnapshot): CanvasSnapshot {
  const settings = snapshot.storageFormat === 'single-mdx'
    ? splitFrontmatter(snapshot.singleFileText!).prefix
    : decodeExactUtf8(snapshot.manifestBytes, 'presentation.json');
  const layouts: Record<string, string | null> = {};
  for (const slide of snapshot.manifest.slides) {
    const bytes = snapshot.slides.get(slide.id)?.layoutBytes;
    layouts[slide.id] = bytes ? decodeExactUtf8(bytes, `slides/${slide.id}.layout.json`) : null;
  }
  return { revision: canvasSnapshotRevision(snapshot.storageFormat, settings, layouts), format: snapshot.storageFormat, settings, layouts };
}

function canvasSnapshotRevision(format: CanvasSnapshot['format'], settings: string, layouts: CanvasSnapshot['layouts']): string {
  return `sha256:${createHash('sha256').update(canonicalJson({ format, settings, layouts })).digest('hex')}`;
}

function validateCanvasSnapshot(value: unknown): Omit<CanvasSnapshot, 'revision'> {
  const invalid = () => new ProjectStoreError('Expected a slide size snapshot { format, settings, layouts }.');
  if (!isRecord(value) || (value.format !== 'split' && value.format !== 'single-mdx') ||
      typeof value.settings !== 'string' || !value.settings.isWellFormed() || value.settings.includes('\0') || !isRecord(value.layouts)) {
    throw invalid();
  }
  const layouts: Record<string, string | null> = Object.create(null) as Record<string, string | null>;
  for (const [id, text] of Object.entries(value.layouts)) {
    if (!SAFE_SLIDE_ID.test(id)) throw invalid();
    if (text !== null && (typeof text !== 'string' || !text.isWellFormed() || text.includes('\0'))) throw invalid();
    layouts[id] = text;
  }
  return { format: value.format, settings: value.settings, layouts };
}

/** Fail unless the two settings objects differ only in width, height and theme, and those are valid. */
function assertOnlyCanvasKeysDiffer(current: Record<string, unknown>, next: Record<string, unknown>, label: string): void {
  const rest = (data: Record<string, unknown>) => Object.fromEntries(Object.entries(data).filter(([key]) => !CANVAS_SETTING_KEYS.includes(key)));
  if (canonicalJson(rest(current)) !== canonicalJson(rest(next))) {
    throw new ProjectStoreError(`The snapshot changes more than the slide size and theme of ${label}.`);
  }
  if ((next.width !== undefined && !isPositiveFinite(next.width)) || (next.height !== undefined && !isPositiveFinite(next.height))) {
    throw new ProjectStoreError(`The snapshot width and height of ${label} must be positive numbers.`);
  }
  if (next.theme != null) validateTheme(next.theme, `${label} theme`);
}

/**
 * Split presentation.mdx text into its frontmatter block (including the line
 * break after the closing `---` and one more line break, if present) and the
 * rest. Without frontmatter the prefix is empty.
 */
function splitFrontmatter(text: string): { prefix: string; body: string } {
  if (!text.startsWith('---') || text[3] === '-') return { prefix: '', body: text };
  const firstLineEnd = text.search(/\r?\n/u);
  if (firstLineEnd < 0) return { prefix: '', body: text };
  const close = text.indexOf('\n---', text.indexOf('\n', firstLineEnd));
  if (close < 0) return { prefix: '', body: text };
  let end = close + 4;
  for (let breaks = 0; breaks < 2; breaks++) {
    if (text.startsWith('\r\n', end)) end += 2;
    else if (text[end] === '\n') end += 1;
    else break;
  }
  return { prefix: text.slice(0, end), body: text.slice(end) };
}

/** Rewrite presentation.json if neither it nor the given slide changed since the snapshot. */
async function writeManifest(snapshot: ProjectSnapshot, manifest: Manifest, slideId?: string, revision?: string): Promise<void> {
  await assertSafeDestination(snapshot.root, 'presentation.json', false);
  await atomicWrite(snapshot.manifestPath, serializeManifest(manifest), async () => {
    const latest = await readProjectSnapshot(snapshot.root);
    if (latest.storageFormat !== 'split' || !latest.manifestBytes.equals(snapshot.manifestBytes) ||
        (slideId !== undefined && latest.slides.get(slideId)?.projectSlide.revision !== revision)) {
      throw new RevisionConflictError();
    }
    await assertSafeDestination(snapshot.root, 'presentation.json', false);
  });
}

/** Set or remove a top-level manifest key; a new key goes before `slides`. */
function setManifestKey(manifest: Manifest, key: string, value: unknown): Manifest {
  const entries = Object.entries(manifest).flatMap(([name, current]): [string, unknown][] => {
    if (name !== key) return [[name, current]];
    return value === undefined ? [] : [[name, value]];
  });
  if (value !== undefined && !Object.hasOwn(manifest, key)) {
    const slidesIndex = entries.findIndex(([name]) => name === 'slides');
    entries.splice(slidesIndex < 0 ? entries.length : slidesIndex, 0, [key, value]);
  }
  return Object.fromEntries(entries) as Manifest;
}

/** Read one editable MDX text block and the revision it came from. */
export async function readSlideText(
  projectRoot: string,
  input: { id: string; objectId: string },
  editablePluginComponents?: readonly string[],
): Promise<ReturnType<typeof readMdxTextContent> & { revision: string }> {
  const snapshot = await readProjectSnapshot(projectRoot);
  const slide = snapshot.slides.get(input.id);
  if (!slide) throw new ProjectStoreError('Slide was not found.', 404);
  const { format, text } = slide.sourceFile;
  const isMarkdownTarget = format === 'md' || (slide.sourceFile.editableMarkdown && input.objectId.startsWith('markdown:'));
  const content = editSource(() => isMarkdownTarget
    ? readMarkdownText(text, input.objectId, format)
    : readMdxTextContent(text, input.objectId, editablePluginComponents));
  return { ...content, revision: slide.projectSlide.revision };
}

/** Update one text block without rewriting the surrounding MDX or layout. */
export async function saveSlideText(
  projectRoot: string,
  input: { id: string; objectId: string; revision: string; text: string; runs?: unknown },
  editablePluginComponents?: readonly string[],
): Promise<Project> {
  return withProjectMutationLock(projectRoot, async () => {
    const snapshot = await readProjectSnapshot(projectRoot);
    const slide = snapshot.slides.get(input.id);
    if (!slide || slide.projectSlide.revision !== input.revision) throw new RevisionConflictError();

    const sourceFile = slide.sourceFile;
    const isMarkdownTarget = sourceFile.format === 'md' || (sourceFile.editableMarkdown && input.objectId.startsWith('markdown:'));
    let updated = editSource(() => isMarkdownTarget
      ? replaceMarkdownText(sourceFile.text, input.objectId, input.text, sourceFile.format)
      : replaceMdxText(sourceFile.text, input.objectId, input.text, input.runs, editablePluginComponents));
    if (snapshot.storageFormat === 'single-mdx') {
      updated = ensureSlideMarker(updated, slide.projectSlide.id, manifestSlideSettings(slide.manifestSlide));
    }
    if (updated === sourceFile.text) return snapshot.project;

    const bytes = encodeSource(sourceFile, updated);
    await writeSlideSource(snapshot, slide, updated, bytes, input.revision);
    return readProject(snapshot.root);
  });
}

/**
 * Set or remove one literal attribute (a component prop such as `head="both"`)
 * on an MDX object, without rewriting the rest of the source. `value: null`
 * removes the attribute. Expressions and spread props are refused.
 */
export async function saveObjectAttribute(
  projectRoot: string,
  input: { id: string; objectId: string; revision: string; name: string; value: string | null },
): Promise<Project> {
  return withProjectMutationLock(projectRoot, async () => {
    const snapshot = await readProjectSnapshot(projectRoot);
    const slide = snapshot.slides.get(input.id);
    if (!slide || slide.projectSlide.revision !== input.revision) throw new RevisionConflictError();
    const sourceFile = slide.sourceFile;
    if (sourceFile.format !== 'mdx') throw new ProjectStoreError('Only MDX objects have attributes.');
    let updated = editSource(() => setLiteralAttribute(sourceFile.text, input.objectId, input.name, input.value));
    if (updated === sourceFile.text) return snapshot.project;
    if (snapshot.storageFormat === 'single-mdx') {
      updated = ensureSlideMarker(updated, slide.projectSlide.id, manifestSlideSettings(slide.manifestSlide));
    }
    await writeSlideSource(snapshot, slide, updated, encodeSource(sourceFile, updated), input.revision);
    return readProject(snapshot.root);
  });
}

/** `list` appends a Markdown list block; the others append a standard component. */
export const NEW_OBJECT_KINDS = ['text', 'rectangle', 'ellipse', 'image', 'line', 'arrow', 'list'] as const;
export type NewObjectKind = typeof NEW_OBJECT_KINDS[number];

export function isNewObjectKind(value: unknown): value is NewObjectKind {
  return typeof value === 'string' && (NEW_OBJECT_KINDS as readonly string[]).includes(value);
}

export interface InsertObjectInput {
  id: string;
  revision: string;
  /** Create a standard component, or paste a snippet copied with readSlideObject. */
  kind?: NewObjectKind;
  snippet?: string;
  /** Project path of an image under public/, such as `assets/images/photo.webp`. */
  asset?: string;
  alt?: string;
  layout?: unknown;
}

const ASSET_PATH = /^assets\/(?:[A-Za-z0-9_][A-Za-z0-9._-]{0,127}\/)*[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/u;
const IMAGE_EXTENSIONS = new Set(['.apng', '.avif', '.gif', '.jpeg', '.jpg', '.png', '.svg', '.webp']);
const MAX_ASSET_BYTES = 20 * 1024 * 1024;

/** Insert a standard component or a copied object after the slide's content. */
export async function insertSlideObject(
  projectRoot: string,
  input: InsertObjectInput,
): Promise<{ project: Project; objectId: string }> {
  const layoutInput = input.layout === undefined ? {} : input.layout;
  return withProjectMutationLock(projectRoot, async () => {
    const snapshot = await readProjectSnapshot(projectRoot);
    const slide = snapshot.slides.get(input.id);
    if (!slide || slide.projectSlide.revision !== input.revision) throw new RevisionConflictError();

    const original = slide.sourceFile;
    if (input.kind === 'list') {
      // A list is Markdown, so a .md slide stays Markdown and the list flows with the other blocks.
      if (input.snippet !== undefined) throw new ProjectStoreError('Send either a kind or a snippet.');
      assertEditableMarkdown(original);
      const added = editSource(() => appendMarkdownList(original.text, input.id, original.format));
      let updated = added.source;
      if (snapshot.storageFormat === 'single-mdx') updated = ensureSlideMarker(updated, input.id, manifestSlideSettings(slide.manifestSlide));
      await commitSlideFiles(snapshot, slide, input.revision, { text: updated, layout: slide.layout });
      return { project: await readProject(snapshot.root), objectId: added.objectId };
    }
    const text = original.format === 'md' ? editSource(() => convertMarkdownToMdx(original.text)) : original.text;
    const taken = editSource(() => sourceObjectIds(text, input.id, 'mdx'));
    for (const id of Object.keys(slide.layout.objects)) taken.add(id);

    let snippet: string;
    let objectId = '';
    if (input.snippet !== undefined) {
      if (input.kind !== undefined) throw new ProjectStoreError('Send either a kind or a snippet.');
      const prepared = editSource(() => prepareSnippet(String(input.snippet)));
      if (prepared.id) {
        objectId = uniqueObjectId(SAFE_OBJECT_ID.test(prepared.id) ? prepared.id : 'object', taken);
        snippet = prepared.rename(objectId);
      } else snippet = prepared.text;
    } else {
      const base = input.kind === 'text' || input.kind === 'image' || input.kind === 'line' || input.kind === 'arrow' ? input.kind : 'shape';
      objectId = uniqueObjectId(base, taken);
      snippet = objectSnippet(input, objectId, slide.projectSlide.assetRoot ?? 'slides');
    }

    let updated = editSource(() => appendSource(text, snippet));
    editSource(() => assertParsable(updated, 'mdx'));
    if (snapshot.storageFormat === 'single-mdx') updated = ensureSlideMarker(updated, input.id, manifestSlideSettings(slide.manifestSlide));

    let layout = slide.layout;
    if (objectId) {
      const placed = validateLayout({ version: 1, objects: { [objectId]: layoutInput } }).objects[objectId]!;
      if (input.snippet !== undefined) {
        // A pasted object is a new, independent object: it does not join the
        // group of the copied object and is not locked.
        delete placed.group;
        delete placed.locked;
      }
      layout = { version: 1, objects: { ...slide.layout.objects, [objectId]: placed } };
    }
    await commitSlideFiles(snapshot, slide, input.revision, { text: updated, format: 'mdx', layout });
    return { project: await readProject(snapshot.root), objectId };
  });
}

/** At most this many objects are copied or pasted at once. */
export const MAX_BATCH_OBJECTS = 200;
/** At most this many characters of source are copied or pasted at once. */
export const MAX_BATCH_SOURCE_LENGTH = 1_000_000;

/** One object to paste: a snippet read with readSlideObjects and its layout. */
export interface PastedObject {
  snippet: string;
  layout?: unknown;
}

/**
 * Paste several copied objects after the slide's content, in the given order,
 * with one write of the source and the layout, so the paste is one revision.
 * Each JSX object keeps its ID when the slide does not use it yet and is
 * renamed otherwise; Markdown blocks are appended in document flow without a
 * layout entry. Pasted objects that share a `group` form a new group, and
 * `locked` is dropped. Returns the new object IDs in source order.
 */
export async function insertSlideObjects(
  projectRoot: string,
  input: { id: string; revision: string; objects: unknown },
): Promise<{ project: Project; objectIds: string[] }> {
  const items = validatePastedObjects(input.objects);
  return withProjectMutationLock(projectRoot, async () => {
    const snapshot = await readProjectSnapshot(projectRoot);
    const slide = snapshot.slides.get(input.id);
    if (!slide || slide.projectSlide.revision !== input.revision) throw new RevisionConflictError();

    const original = slide.sourceFile;
    const text = original.format === 'md' ? editSource(() => convertMarkdownToMdx(original.text)) : original.text;
    const before = new Set(editSource(() => orderedObjectIds(text, input.id, 'mdx')));
    const taken = editSource(() => sourceObjectIds(text, input.id, 'mdx'));
    for (const id of Object.keys(slide.layout.objects)) taken.add(id);

    let updated = text;
    const placed: Record<string, LayoutObject> = {};
    items.forEach((item, index) => {
      const prepared = editSource(() => {
        try {
          return prepareSnippet(item.snippet);
        } catch (error) {
          throw new Error(`Object ${index + 1}: ${error instanceof Error ? error.message : 'The copied content is not valid.'}`);
        }
      });
      let snippet = prepared.text;
      if (prepared.id) {
        const objectId = uniqueObjectId(SAFE_OBJECT_ID.test(prepared.id) ? prepared.id : 'object', taken);
        taken.add(objectId);
        snippet = prepared.rename(objectId);
        const layout = validateLayout({ version: 1, objects: { [objectId]: item.layout ?? {} } }).objects[objectId]!;
        delete layout.locked;
        placed[objectId] = layout;
      }
      updated = editSource(() => appendSource(updated, snippet));
    });
    editSource(() => assertParsable(updated, 'mdx'));
    const objectIds = editSource(() => orderedObjectIds(updated, input.id, 'mdx')).filter((id) => !before.has(id));
    if (snapshot.storageFormat === 'single-mdx') updated = ensureSlideMarker(updated, input.id, manifestSlideSettings(slide.manifestSlide));

    const objects = { ...slide.layout.objects, ...regroupPasted(placed, slide.layout.objects) };
    await commitSlideFiles(snapshot, slide, input.revision, { text: updated, format: 'mdx', layout: { version: 1, objects } });
    return { project: await readProject(snapshot.root), objectIds };
  });
}

function validatePastedObjects(value: unknown): PastedObject[] {
  if (!Array.isArray(value) || !value.length) throw new ProjectStoreError('Choose the objects to paste.');
  if (value.length > MAX_BATCH_OBJECTS) throw new ProjectStoreError(`Paste at most ${MAX_BATCH_OBJECTS} objects at once.`);
  let length = 0;
  return value.map((item: unknown, index) => {
    if (!isRecord(item) || typeof item.snippet !== 'string' || (item.layout !== undefined && !isRecord(item.layout))) {
      throw new ProjectStoreError(`Object ${index + 1} must have a snippet and an optional layout object.`);
    }
    length += item.snippet.length;
    if (length > MAX_BATCH_SOURCE_LENGTH) throw new ProjectStoreError('The copied objects are too large to paste at once.');
    return { snippet: item.snippet, ...(item.layout !== undefined ? { layout: item.layout } : {}) };
  });
}

function assertEditableMarkdown(file: FileSource): void {
  if (file.format === 'mdx' && !file.editableMarkdown) throw new ProjectStoreError('Markdown blocks in this slide are not editable.');
}

/**
 * Turn a top-level Markdown paragraph or list into a bulleted list, a numbered
 * list or paragraphs. Only that block's lines change. When a list becomes
 * several paragraphs, layout entries of the unanchored blocks after it follow
 * their blocks to the new IDs.
 */
export async function saveMarkdownList(
  projectRoot: string,
  input: { id: string; revision: string; objectId: string; to: ListConversion },
): Promise<{ project: Project; objectId: string }> {
  return withProjectMutationLock(projectRoot, async () => {
    const snapshot = await readProjectSnapshot(projectRoot);
    const slide = snapshot.slides.get(input.id);
    if (!slide || slide.projectSlide.revision !== input.revision) throw new RevisionConflictError();
    const file = slide.sourceFile;
    assertEditableMarkdown(file);
    const result = editSource(() => convertMarkdownBlock(file.text, input.id, input.objectId, input.to, file.format));
    if (result.source === file.text) return { project: snapshot.project, objectId: result.objectId };
    let updated = result.source;
    if (snapshot.storageFormat === 'single-mdx') updated = ensureSlideMarker(updated, input.id, manifestSlideSettings(slide.manifestSlide));
    const objects = Object.fromEntries(Object.entries(slide.layout.objects).map(([id, spec]) => [result.renamed[id] ?? id, spec]));
    await commitSlideFiles(snapshot, slide, input.revision, { text: updated, layout: { version: 1, objects } });
    return { project: await readProject(snapshot.root), objectId: result.objectId };
  });
}

function objectSnippet(input: InsertObjectInput, id: string, assetRoot: 'project' | 'slides'): string {
  switch (input.kind) {
    case 'text': return `<Text id="${id}">Text</Text>`;
    case 'rectangle': return `<Shape id="${id}" />`;
    case 'ellipse': return `<Shape id="${id}" shape="ellipse" />`;
    case 'line': return `<Line id="${id}" />`;
    case 'arrow': return `<Arrow id="${id}" />`;
    case 'image': {
      if (typeof input.asset !== 'string' || !ASSET_PATH.test(input.asset)) {
        throw new ProjectStoreError('Choose an image stored under public/assets/.');
      }
      const alt = typeof input.alt === 'string' ? input.alt.replace(/[\0-\x1f"{}<>]/gu, '').trim().slice(0, 300) : '';
      const src = `${assetRoot === 'project' ? './' : '../'}${input.asset}`;
      return `<Image id="${id}" src="${src}" alt="${alt}" />`;
    }
    default: throw new ProjectStoreError('Unsupported object kind.');
  }
}

/** Remove objects from the slide source and their entries from the layout. */
export async function deleteSlideObjects(
  projectRoot: string,
  input: { id: string; revision: string; objectIds: string[] },
): Promise<Project> {
  if (!input.objectIds.length || input.objectIds.length > 500) throw new ProjectStoreError('Choose the objects to delete.');
  return withProjectMutationLock(projectRoot, async () => {
    const snapshot = await readProjectSnapshot(projectRoot);
    const slide = snapshot.slides.get(input.id);
    if (!slide || slide.projectSlide.revision !== input.revision) throw new RevisionConflictError();
    const { format } = slide.sourceFile;
    let updated = slide.sourceFile.text;
    // Markdown block IDs depend on block order, so locate every range before
    // removing any of them and remove from the end of the file.
    const ranges = input.objectIds.map((objectId) => ({
      objectId,
      start: editSource(() => objectStart(slide.sourceFile.text, objectId, input.id, format)),
    })).sort((left, right) => right.start - left.start);
    for (const { objectId } of ranges) {
      updated = editSource(() => removeObjectSource(updated, objectId, input.id, format));
    }
    editSource(() => assertParsable(updated, format));
    if (snapshot.storageFormat === 'single-mdx') updated = ensureSlideMarker(updated, input.id, manifestSlideSettings(slide.manifestSlide));
    const remaining = { ...slide.layout.objects };
    for (const objectId of input.objectIds) delete remaining[objectId];
    // A group needs two members; the last one left becomes an ordinary object.
    const objects = dropLoneGroups(remaining);
    await commitSlideFiles(snapshot, slide, input.revision, { text: updated, layout: { version: 1, objects } });
    return readProject(snapshot.root);
  });
}

function objectStart(source: string, objectId: string, slideId: string, format: 'md' | 'mdx'): number {
  const jsx = format === 'mdx' ? listJsxObjects(source).find((object) => object.id === objectId) : undefined;
  if (jsx) return jsx.start;
  const block = locateMarkdownBlock(source, slideId, objectId, format);
  if (!block) throw new Error(`Object "${objectId}" was not found in the slide source.`);
  return block.start;
}

/** Read the source and layout of one object so it can be pasted elsewhere. */
export async function readSlideObject(
  projectRoot: string,
  input: { id: string; objectId: string },
): Promise<{ snippet: string; layout?: LayoutObject }> {
  const snapshot = await readProjectSnapshot(projectRoot);
  const slide = snapshot.slides.get(input.id);
  if (!slide) throw new ProjectStoreError('Slide was not found.', 404);
  const snippet = editSource(() => readObjectSource(slide.sourceFile.text, input.objectId, input.id, slide.sourceFile.format));
  const layout = slide.layout.objects[input.objectId];
  return { snippet, ...(layout ? { layout } : {}) };
}

/**
 * Read the source and layout of several objects, in source order, so they can
 * be pasted together. A group is kept only when every member that is in the
 * source was copied; the members of a partly copied group paste ungrouped.
 */
export async function readSlideObjects(
  projectRoot: string,
  input: { id: string; objectIds: readonly string[] },
): Promise<{ objects: { objectId: string; snippet: string; layout?: LayoutObject }[] }> {
  const objectIds = [...new Set(input.objectIds)];
  if (!objectIds.length || objectIds.some((id) => typeof id !== 'string' || !id)) throw new ProjectStoreError('Choose the objects to copy.');
  if (objectIds.length > MAX_BATCH_OBJECTS) throw new ProjectStoreError(`Copy at most ${MAX_BATCH_OBJECTS} objects at once.`);
  const snapshot = await readProjectSnapshot(projectRoot);
  const slide = snapshot.slides.get(input.id);
  if (!slide) throw new ProjectStoreError('Slide was not found.', 404);
  const { text, format } = slide.sourceFile;
  const sources = editSource(() => readObjectSources(text, objectIds, input.id, format));
  if (sources.reduce((total, object) => total + object.snippet.length, 0) > MAX_BATCH_SOURCE_LENGTH) {
    throw new ProjectStoreError('The selected objects are too large to copy at once.');
  }
  const copied: Record<string, LayoutObject> = {};
  for (const { id } of sources) {
    const layout = slide.layout.objects[id];
    if (layout) copied[id] = layout;
  }
  const present = editSource(() => sourceObjectIds(text, input.id, format));
  const layouts = keepWholeGroups(copied, slide.layout.objects, (id) => present.has(id));
  return {
    objects: sources.map(({ id, snippet }) => ({ objectId: id, snippet, ...(layouts[id] ? { layout: layouts[id] } : {}) })),
  };
}

/** Replace one slide's source and layout, for example to undo an edit. */
export async function restoreSlideContent(
  projectRoot: string,
  input: { id: string; revision: string; source: string; layout: unknown; format?: 'md' | 'mdx' },
): Promise<Project> {
  const layout = validateLayout(input.layout);
  if (typeof input.source !== 'string' || input.source.includes('\0') || !input.source.isWellFormed()) {
    throw new ProjectStoreError('The slide source is not valid text.');
  }
  return withProjectMutationLock(projectRoot, async () => {
    const snapshot = await readProjectSnapshot(projectRoot);
    const slide = snapshot.slides.get(input.id);
    if (!slide || slide.projectSlide.revision !== input.revision) throw new RevisionConflictError();
    const format = snapshot.storageFormat === 'single-mdx' ? 'mdx' : input.format ?? slide.sourceFile.format;
    editSource(() => assertParsable(input.source, format));
    let text = input.source;
    if (snapshot.storageFormat === 'single-mdx') text = ensureSlideMarker(text, input.id, manifestSlideSettings(slide.manifestSlide));
    await commitSlideFiles(snapshot, slide, input.revision, { text, format, layout });
    return readProject(snapshot.root);
  });
}

/**
 * Write a slide's source and layout. The source is written first; if the
 * layout cannot be written, the original source is restored.
 */
async function commitSlideFiles(
  snapshot: ProjectSnapshot,
  slide: SnapshotSlide,
  revision: string,
  next: { text: string; format?: 'md' | 'mdx'; layout: SlideLayout },
): Promise<void> {
  const original = slide.sourceFile;
  const format = next.format ?? original.format;
  const sourceChanged = next.text !== original.text || format !== original.format;
  const layoutBytes = serializeLayout(next.layout);
  const layoutChanged = slide.layoutBytes
    ? !slide.layoutBytes.equals(layoutBytes)
    : Object.keys(next.layout.objects).length > 0;
  if (!sourceChanged && !layoutChanged) return;

  const id = slide.projectSlide.id;
  let rollback: (() => Promise<void>) | undefined;
  if (sourceChanged) {
    const bytes = encodeSource(original, next.text);
    if (format !== original.format) {
      if (snapshot.storageFormat !== 'split') throw new ProjectStoreError('Single-file slides are always MDX.');
      const target = `slides/${id}.${format}`;
      await assertSafeDestination(snapshot.root, original.relativePath, false);
      await assertSafeDirectory(snapshot.root, 'slides');
      const latest = await readProjectSnapshot(snapshot.root);
      if (latest.slides.get(id)?.projectSlide.revision !== revision) throw new RevisionConflictError();
      await atomicWriteNew(safeJoin(snapshot.root, target), bytes);
      await unlink(safeJoin(snapshot.root, original.relativePath));
      rollback = async () => {
        await atomicWriteNew(safeJoin(snapshot.root, original.relativePath), original.bytes);
        await unlink(safeJoin(snapshot.root, target));
      };
    } else {
      await writeSlideSource(snapshot, slide, next.text, bytes, revision);
      rollback = () => restoreSlideSource(snapshot, slide);
    }
  }
  if (!layoutChanged) return;

  const expected = sourceChanged ? (await readProjectSnapshot(snapshot.root)).slides.get(id) : slide;
  if (!expected || expected.sourceFile.text !== next.text) {
    throw new RevisionConflictError();
  }
  const layoutFile = `slides/${id}.layout.json`;
  try {
    await ensureSlidesDirectory(snapshot.root);
    await assertSafeDestination(snapshot.root, layoutFile, true);
    await atomicWrite(safeJoin(snapshot.root, layoutFile), layoutBytes, async () => {
      const latest = await readProjectSnapshot(snapshot.root);
      if (latest.slides.get(id)?.projectSlide.revision !== expected.projectSlide.revision) throw new RevisionConflictError();
      await assertSafeDestination(snapshot.root, layoutFile, true);
    });
  } catch (error) {
    await rollback?.().catch(() => undefined);
    throw error;
  }
}

async function restoreSlideSource(snapshot: ProjectSnapshot, slide: SnapshotSlide): Promise<void> {
  if (snapshot.storageFormat === 'single-mdx') {
    await atomicWrite(snapshot.manifestPath, snapshot.manifestBytes);
    return;
  }
  await atomicWrite(safeJoin(snapshot.root, slide.sourceFile.relativePath), slide.sourceFile.bytes);
}

/** Remove a slide, its source and its layout file. */
export async function deleteSlide(
  projectRoot: string,
  input: { id: string; revision: string },
): Promise<Project> {
  return withProjectMutationLock(projectRoot, async () => {
    const snapshot = await readProjectSnapshot(projectRoot);
    const slide = snapshot.slides.get(input.id);
    if (!slide || slide.projectSlide.revision !== input.revision) throw new RevisionConflictError();
    const layoutFile = `slides/${input.id}.layout.json`;
    if (snapshot.storageFormat === 'single-mdx') {
      const range = slide.sourceFile.container!;
      const text = snapshot.singleFileText!;
      const updated = text.slice(0, range.start) + text.slice(range.end);
      await atomicWrite(snapshot.manifestPath, encodeWholeSource(snapshot.manifestBytes, updated), async () => {
        const latest = await readProjectSnapshot(snapshot.root);
        if (!latest.manifestBytes.equals(snapshot.manifestBytes)) throw new RevisionConflictError();
        await assertSafeDestination(snapshot.root, 'presentation.mdx', false);
      });
    } else {
      const manifest = { ...snapshot.manifest, slides: snapshot.manifest.slides.filter((candidate) => candidate.id !== input.id) };
      await atomicWrite(snapshot.manifestPath, serializeManifest(manifest), async () => {
        const latest = await readProjectSnapshot(snapshot.root);
        if (!latest.manifestBytes.equals(snapshot.manifestBytes) ||
            latest.slides.get(input.id)?.projectSlide.revision !== input.revision) throw new RevisionConflictError();
        await assertSafeDestination(snapshot.root, 'presentation.json', false);
      });
      await assertSafeDestination(snapshot.root, slide.sourceFile.relativePath, false);
      await unlink(safeJoin(snapshot.root, slide.sourceFile.relativePath));
    }
    if (slide.layoutBytes) {
      await assertSafeDestination(snapshot.root, layoutFile, false);
      await unlink(safeJoin(snapshot.root, layoutFile)).catch((error) => {
        if (!isCode(error, 'ENOENT')) throw error;
      });
    }
    return readProject(snapshot.root);
  });
}

export interface SlideRecord {
  id: string;
  title: string;
  transition?: Transition;
  source: string;
  format?: 'md' | 'mdx';
  /** Layout JSON (object positions) from slides/<id>.layout.json. */
  layout: unknown;
  /** Layout template name, stored as `layout` on the manifest entry or marker. */
  slideLayout?: string;
  section?: string;
  background?: string;
  hide?: MasterElement[];
  show?: MasterElement[];
  skip?: boolean;
}

/** Put a deleted slide back at `index` with its original ID, source and layout. */
export async function restoreSlide(
  projectRoot: string,
  input: { index: number; slide: SlideRecord },
): Promise<Project> {
  const { slide } = input;
  if (!Number.isInteger(input.index) || input.index < 0) throw new ProjectStoreError('Choose a valid slide position.');
  if (!SAFE_SLIDE_ID.test(slide.id)) throw new ProjectStoreError(`Invalid slide id "${slide.id}".`);
  if (typeof slide.title !== 'string' || typeof slide.source !== 'string' || slide.source.includes('\0') || !slide.source.isWellFormed()) {
    throw new ProjectStoreError('The slide record is invalid.');
  }
  if (slide.transition !== undefined && !isTransition(slide.transition)) throw new ProjectStoreError('The slide transition is unsupported.');
  const settings = normalizeSlideSettings(validateSlideSettings({
    transition: slide.transition,
    layout: slide.slideLayout,
    section: slide.section,
    background: slide.background,
    hide: slide.hide,
    show: slide.show,
    skip: slide.skip,
  }, `Slide "${slide.id}"`));
  const layout = validateLayout(slide.layout);
  const layoutBytes = Object.keys(layout.objects).length ? serializeLayout(layout) : undefined;
  return withProjectMutationLock(projectRoot, async () => {
    const snapshot = await readProjectSnapshot(projectRoot);
    if (snapshot.slides.has(slide.id)) throw new RevisionConflictError(`Slide "${slide.id}" already exists.`);
    if (snapshot.storageFormat === 'single-mdx') {
      const ordered = snapshot.manifest.slides.map((candidate) => snapshot.slides.get(candidate.id)!);
      const index = Math.min(input.index, ordered.length);
      const insertAt = index === 0
        ? ordered[0]?.sourceFile.container?.start ?? snapshot.singleFileText!.length
        : ordered[index - 1]!.sourceFile.container!.end;
      const content = ensureSlideMarker(slide.source, slide.id, settings);
      editSource(() => assertParsable(content, 'mdx'));
      return insertSingleMdxSection(snapshot, insertAt, content, slide.id, undefined, layoutBytes);
    }
    const format = slide.format ?? 'mdx';
    editSource(() => assertParsable(slide.source, format));
    const result = await insertSlide(snapshot, { title: slide.title, ...settings }, { format, bytes: Buffer.from(slide.source, 'utf8') }, undefined, layoutBytes, undefined, { id: slide.id, index: input.index });
    return result.project;
  });
}

/** Move a slide to a new position in the slide order. */
export async function moveSlide(
  projectRoot: string,
  input: { id: string; toIndex: number },
): Promise<Project> {
  if (!Number.isInteger(input.toIndex) || input.toIndex < 0) throw new ProjectStoreError('Choose a valid slide position.');
  return withProjectMutationLock(projectRoot, async () => {
    const snapshot = await readProjectSnapshot(projectRoot);
    const from = snapshot.manifest.slides.findIndex((slide) => slide.id === input.id);
    if (from < 0) throw new RevisionConflictError('The slide no longer exists.');
    const toIndex = Math.min(input.toIndex, snapshot.manifest.slides.length - 1);
    if (from === toIndex) return snapshot.project;
    if (snapshot.storageFormat === 'single-mdx') {
      const text = snapshot.singleFileText!;
      const ordered = snapshot.manifest.slides.map((slide) => snapshot.slides.get(slide.id)!);
      const lineEnding = text.includes('\r\n') ? '\r\n' : '\n';
      const sections = ordered.map((slide) => {
        const { start, end } = slide.sourceFile.container!;
        // Each moved section needs its own marker so its ID survives the move.
        const section = ensureSlideMarker(text.slice(start, end), slide.projectSlide.id, manifestSlideSettings(slide.manifestSlide));
        return section.replace(/\s*$/u, '') + lineEnding;
      });
      const [moved] = sections.splice(from, 1);
      sections.splice(toIndex, 0, moved!);
      const firstStart = ordered[0]!.sourceFile.container!.start;
      const updated = text.slice(0, firstStart) + sections.join(lineEnding);
      await atomicWrite(snapshot.manifestPath, encodeWholeSource(snapshot.manifestBytes, updated), async () => {
        const latest = await readProjectSnapshot(snapshot.root);
        if (!latest.manifestBytes.equals(snapshot.manifestBytes)) throw new RevisionConflictError();
        await assertSafeDestination(snapshot.root, 'presentation.mdx', false);
      });
    } else {
      const slides = [...snapshot.manifest.slides];
      const [moved] = slides.splice(from, 1);
      slides.splice(toIndex, 0, moved!);
      await atomicWrite(snapshot.manifestPath, serializeManifest({ ...snapshot.manifest, slides }), async () => {
        const latest = await readProjectSnapshot(snapshot.root);
        if (!latest.manifestBytes.equals(snapshot.manifestBytes)) throw new RevisionConflictError();
        await assertSafeDestination(snapshot.root, 'presentation.json', false);
      });
    }
    return readProject(snapshot.root);
  });
}

/** Store an uploaded image under public/assets/images and return its project path. */
export async function saveImageAsset(
  projectRoot: string,
  input: { name: string; data: Buffer },
): Promise<{ path: string }> {
  if (!input.data.byteLength || input.data.byteLength > MAX_ASSET_BYTES) throw new ProjectStoreError('Images must be smaller than 20 MiB.', 413);
  const parsed = path.parse(path.basename(String(input.name)));
  const extension = parsed.ext.toLowerCase();
  if (!IMAGE_EXTENSIONS.has(extension)) throw new ProjectStoreError('Choose a PNG, JPEG, GIF, WebP, AVIF or SVG image.');
  const stem = parsed.name.normalize('NFKD').replace(/[^A-Za-z0-9_-]+/gu, '-').replace(/^[-_]+|-+$/gu, '').slice(0, 80) || 'image';
  return withProjectMutationLock(projectRoot, async () => {
    const root = await realpath(path.resolve(projectRoot));
    for (const directory of ['public', 'public/assets', 'public/assets/images']) {
      await mkdir(safeJoin(root, directory)).catch((error) => {
        if (!isCode(error, 'EEXIST')) throw error;
      });
      await assertSafeDirectory(root, directory);
    }
    for (let suffix = 1; suffix < 1000; suffix++) {
      const name = `${stem}${suffix > 1 ? `-${suffix}` : ''}${extension}`;
      const relative = `public/assets/images/${name}`;
      const existing = await readSafeFile(root, relative, true);
      if (existing?.equals(input.data)) return { path: `assets/images/${name}` };
      if (existing) continue;
      try {
        await atomicWriteNew(safeJoin(root, relative), input.data);
      } catch (error) {
        if (isCode(error, 'EEXIST')) continue;
        throw error;
      }
      return { path: `assets/images/${name}` };
    }
    throw new ProjectStoreError('Could not choose a file name for the image.');
  });
}

function editSource<T>(operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    throw new ProjectStoreError(error instanceof Error ? error.message : 'Could not edit the slide text.');
  }
}

function encodeSource(file: FileSource, text: string): Buffer {
  return Buffer.from(file.bytes.subarray(0, UTF8_BOM.length).equals(UTF8_BOM) ? `\uFEFF${text}` : text, 'utf8');
}

/** Duplicate the source and optional layout, then insert the copy after its source. */
export async function duplicateSlide(
  projectRoot: string,
  input: { id: string; revision: string },
): Promise<{ project: Project; id: string }> {
  return withProjectMutationLock(projectRoot, async () => {
    const snapshot = await readProjectSnapshot(projectRoot);
    const original = snapshot.slides.get(input.id);
    if (!original || original.projectSlide.revision !== input.revision) {
      throw new RevisionConflictError();
    }

    if (snapshot.storageFormat === 'single-mdx') {
      return duplicateSingleMdxSlide(snapshot, original, input.revision);
    }

    return insertSlide(snapshot, {
      ...original.manifestSlide,
      title: `Copy of ${original.manifestSlide.title}`,
      transition: 'magic-move',
    }, original.sourceFile, input.id, original.layoutBytes, input.revision);
  });
}

/** Create a Markdown slide with an editable heading and no layout overrides. */
export async function createSlide(
  projectRoot: string,
  input: { afterId?: string },
): Promise<{ project: Project; id: string }> {
  return withProjectMutationLock(projectRoot, async () => {
    const snapshot = await readProjectSnapshot(projectRoot);
    if (input.afterId && !snapshot.slides.has(input.afterId)) {
      throw new RevisionConflictError('The slide to insert after no longer exists.');
    }
    if (snapshot.storageFormat === 'single-mdx') {
      return createSingleMdxSlide(snapshot, input.afterId);
    }
    if (snapshot.slides.size === 0) {
      await mkdir(safeJoin(snapshot.root, 'slides')).catch((error) => {
        if (!isCode(error, 'EEXIST')) throw error;
      });
    }
    const title = 'Untitled slide';
    return insertSlide(snapshot, { title }, {
      format: 'mdx',
      bytes: Buffer.from(`# ${title}\n`, 'utf8'),
    }, input.afterId);
  });
}

async function insertSlide(
  snapshot: ProjectSnapshot,
  metadata: { title: string; transition?: Transition; [key: string]: unknown },
  source: Pick<FileSource, 'format' | 'bytes'>,
  afterId?: string,
  layoutBytes?: Buffer,
  sourceRevision?: string,
  options: { id?: string; index?: number } = {},
): Promise<{ project: Project; id: string }> {
  await assertSafeDirectory(snapshot.root, 'slides');
  const taken = async (candidate: string) => snapshot.slides.has(candidate) ||
    await exists(safeJoin(snapshot.root, `slides/${candidate}.md`)) ||
    await exists(safeJoin(snapshot.root, `slides/${candidate}.mdx`)) ||
    await exists(safeJoin(snapshot.root, `slides/${candidate}.layout.json`));
  let id: string;
  if (options.id) {
    id = options.id;
    if (await taken(id)) throw new RevisionConflictError(`A slide or file named "${id}" already exists.`);
  } else {
    do {
      id = randomUUID();
    } while (await taken(id));
  }

  const sourcePath = safeJoin(snapshot.root, `slides/${id}.${source.format}`);
  const layoutPath = safeJoin(snapshot.root, `slides/${id}.layout.json`);
  const createdFiles: string[] = [];
  let manifestCommitted = false;
  try {
    await atomicWriteNew(sourcePath, source.bytes);
    createdFiles.push(sourcePath);
    if (layoutBytes) {
      await atomicWriteNew(layoutPath, layoutBytes);
      createdFiles.push(layoutPath);
    }

    const slides = [...snapshot.manifest.slides];
    const index = options.index !== undefined ? Math.min(options.index, slides.length)
      : afterId ? slides.findIndex((slide) => slide.id === afterId) + 1 : slides.length;
    slides.splice(index, 0, { ...metadata, id });
    const manifest = { ...snapshot.manifest, slides };
    await assertSafeDestination(snapshot.root, 'presentation.json', false);
    await atomicWrite(snapshot.manifestPath, serializeManifest(manifest), async () => {
      const latest = await readProjectSnapshot(snapshot.root);
      if (!latest.manifestBytes.equals(snapshot.manifestBytes) ||
          (afterId && sourceRevision && latest.slides.get(afterId)?.projectSlide.revision !== sourceRevision)) {
        throw new RevisionConflictError('The project changed on disk. Reload it before adding a slide.');
      }
      await assertSafeDestination(snapshot.root, 'presentation.json', false);
    });
    manifestCommitted = true;
    return { project: await readProject(snapshot.root), id };
  } catch (error) {
    if (!manifestCommitted) {
      await Promise.all(createdFiles.map((created) => unlink(created).catch(() => undefined)));
    }
    throw error;
  }
}

async function createSingleMdxSlide(snapshot: ProjectSnapshot, afterId?: string): Promise<{ project: Project; id: string }> {
  const title = 'Untitled slide';
  const id = randomUUID();
  const content = ensureSlideMarker(`# ${title}\n`, id);
  const after = afterId ? snapshot.slides.get(afterId) : undefined;
  const insertAt = after?.sourceFile.container?.end ?? snapshot.singleFileText!.length;
  const sourceRevision = after?.projectSlide.revision;
  const project = await insertSingleMdxSection(snapshot, insertAt, content, id, sourceRevision, undefined, afterId);
  return { project, id };
}

async function duplicateSingleMdxSlide(
  snapshot: ProjectSnapshot,
  original: SnapshotSlide,
  sourceRevision: string,
): Promise<{ project: Project; id: string }> {
  const id = randomUUID();
  const title = `Copy of ${original.manifestSlide.title}`;
  let content = editSource(() => replaceMarkdownText(original.sourceFile.text, 'markdown:0', title, 'mdx'));
  content = ensureSlideMarker(content, id, { ...manifestSlideSettings(original.manifestSlide), transition: 'magic-move' });
  const insertAt = original.sourceFile.container!.end;
  const project = await insertSingleMdxSection(snapshot, insertAt, content, id, sourceRevision, original.layoutBytes, original.projectSlide.id);
  return { project, id };
}

async function insertSingleMdxSection(
  snapshot: ProjectSnapshot,
  insertAt: number,
  content: string,
  id: string,
  sourceRevision?: string,
  layoutBytes?: Buffer,
  afterId?: string,
): Promise<Project> {
  const fullText = snapshot.singleFileText!;
  const lineEnding = fullText.includes('\r\n') ? '\r\n' : '\n';
  const prefix = fullText.slice(0, insertAt);
  const suffix = fullText.slice(insertAt);
  const needsPrefixBreak = Boolean(prefix) && !/(?:\r\n|\n){2}$/u.test(prefix);
  const paddedPrefix = prefix + (needsPrefixBreak ? (prefix.endsWith(lineEnding) ? lineEnding : lineEnding + lineEnding) : '');
  const trailingBreak = suffix ? lineEnding + lineEnding : lineEnding;
  const updated = `${paddedPrefix}${content.replace(/(?:\r\n|\r|\n)+$/u, '')}${trailingBreak}${suffix}`;
  const sourcePath = safeJoin(snapshot.root, 'presentation.mdx');
  const createdFiles: string[] = [];
  let sourceCommitted = false;
  try {
    if (layoutBytes) {
      await ensureSlidesDirectory(snapshot.root);
      const layoutRelative = `slides/${id}.layout.json`;
      const layoutPath = safeJoin(snapshot.root, layoutRelative);
      await assertSafeDestination(snapshot.root, layoutRelative, true);
      await atomicWriteNew(layoutPath, layoutBytes);
      createdFiles.push(layoutPath);
    }
    await assertSafeDestination(snapshot.root, 'presentation.mdx', false);
    await atomicWrite(sourcePath, encodeWholeSource(snapshot.manifestBytes, updated), async () => {
      const latest = await readProjectSnapshot(snapshot.root);
      if (latest.storageFormat !== 'single-mdx' || !latest.manifestBytes.equals(snapshot.manifestBytes) ||
          (sourceRevision && afterId && latest.slides.get(afterId)?.projectSlide.revision !== sourceRevision)) {
        throw new RevisionConflictError('The project changed on disk. Reload it before adding a slide.');
      }
      await assertSafeDestination(snapshot.root, 'presentation.mdx', false);
    });
    sourceCommitted = true;
    return readProject(snapshot.root);
  } catch (error) {
    if (!sourceCommitted) await Promise.all(createdFiles.map((created) => unlink(created).catch(() => undefined)));
    throw error;
  }
}

function ensureSlideMarker(source: string, id: string, settings: SlideSettings = {}): string {
  const marker = serializeSlideMarker(id, settings);
  const lineEnding = source.includes('\r\n') ? '\r\n' : '\n';
  const existing = /^\{\/\*\s*mekurist:slide(?=\s|\*\/)[\s\S]*?\*\/\}/u.exec(source);
  if (existing) {
    const previous = existing[0];
    let unchanged = false;
    try {
      const current = readSlideMarker({ type: 'mdxFlowExpression', value: previous.slice(1, -1) });
      unchanged = current?.id === id &&
        canonicalJson(normalizeSlideSettings(markerSlideSettings(current, id))) === canonicalJson(normalizeSlideSettings(settings));
    } catch {
      // An invalid marker is replaced with a valid one.
    }
    return unchanged ? source : marker + source.slice(previous.length);
  }
  return `${marker}${lineEnding}${lineEnding}${source}`;
}

/** Write the marker attributes in the documented order: id, transition, layout, section, background, hide, show, skip. */
function serializeSlideMarker(id: string, settings: SlideSettings = {}): string {
  const attributes: [string, string][] = [['id', id]];
  const normalized = normalizeSlideSettings(settings);
  for (const key of SLIDE_SETTING_KEYS) {
    const value = normalized[key];
    if (value === undefined) continue;
    attributes.push([key, Array.isArray(value) ? value.join(',') : String(value)]);
  }
  for (const [name, value] of attributes) {
    if (/["\r\n\u2028\u2029]|\*\//u.test(value)) {
      throw new ProjectStoreError(`The slide ${name} cannot contain ", */ or line breaks in presentation.mdx.`);
    }
  }
  return `{/* mekurist:slide ${attributes.map(([name, value]) => `${name}="${value}"`).join(' ')} */}`;
}

function encodeWholeSource(originalBytes: Buffer, text: string): Buffer {
  return Buffer.from(originalBytes.subarray(0, UTF8_BOM.length).equals(UTF8_BOM) ? `\uFEFF${text}` : text, 'utf8');
}

async function writeSlideSource(
  snapshot: ProjectSnapshot,
  slide: SnapshotSlide,
  text: string,
  bytes: Buffer,
  expectedRevision: string,
): Promise<void> {
  if (snapshot.storageFormat !== 'single-mdx') {
    const relative = slide.sourceFile.relativePath;
    await assertSafeDestination(snapshot.root, relative, false);
    await atomicWrite(safeJoin(snapshot.root, relative), bytes, async () => {
      const latest = await readProjectSnapshot(snapshot.root);
      if (latest.slides.get(slide.projectSlide.id)?.projectSlide.revision !== expectedRevision) throw new RevisionConflictError();
      await assertSafeDestination(snapshot.root, relative, false);
    });
    return;
  }

  const range = slide.sourceFile.container;
  const currentText = snapshot.singleFileText;
  if (!range || currentText === undefined) throw new ProjectStoreError('The single-file slide range is missing.');
  const updatedText = currentText.slice(0, range.start) + text + currentText.slice(range.end);
  const relative = 'presentation.mdx';
  await assertSafeDestination(snapshot.root, relative, false);
  await atomicWrite(safeJoin(snapshot.root, relative), encodeWholeSource(snapshot.manifestBytes, updatedText), async () => {
    const latest = await readProjectSnapshot(snapshot.root);
    if (latest.storageFormat !== 'single-mdx' || !latest.manifestBytes.equals(snapshot.manifestBytes) ||
        latest.slides.get(slide.projectSlide.id)?.projectSlide.revision !== expectedRevision) {
      throw new RevisionConflictError();
    }
    await assertSafeDestination(snapshot.root, relative, false);
  });
}

async function ensureSlidesDirectory(root: string): Promise<void> {
  const directory = safeJoin(root, 'slides');
  try {
    await mkdir(directory);
  } catch (error) {
    if (!isCode(error, 'EEXIST')) throw error;
  }
  await assertSafeDirectory(root, 'slides');
}

async function readProjectSnapshot(projectRoot: string): Promise<ProjectSnapshot> {
  let root: string;
  try {
    root = await realpath(path.resolve(projectRoot));
  } catch {
    throw new ProjectStoreError('Project root does not exist.', 404);
  }
  const rootStat = await lstat(root);
  if (!rootStat.isDirectory()) throw new ProjectStoreError('Project root must be a directory.');

  let manifestBytes: Buffer;
  try {
    manifestBytes = await readSafeFile(root, 'presentation.json');
  } catch (error) {
    if (!(error instanceof ProjectStoreError) || error.statusCode !== 404) throw error;
    return readSingleMdxSnapshot(root);
  }
  const manifest = parseManifest(decodeUtf8(manifestBytes, 'presentation.json'));
  const theme = manifest.theme == null ? {} : validateTheme(manifest.theme, 'presentation.json theme');
  const master = manifest.master == null ? {} : validateMaster(manifest.master, 'presentation.json master');
  const projectSlides: Slide[] = [];
  const slides = new Map<string, SnapshotSlide>();
  const ids = new Set<string>();

  if (manifest.slides.length > 0) await assertSafeDirectory(root, 'slides');

  for (const manifestSlide of manifest.slides) {
    if (!SAFE_SLIDE_ID.test(manifestSlide.id)) {
      throw new ProjectStoreError(`Invalid slide id "${manifestSlide.id}".`);
    }
    if (ids.has(manifestSlide.id)) {
      throw new ProjectStoreError(`Duplicate slide id "${manifestSlide.id}".`);
    }
    ids.add(manifestSlide.id);

    const mdRelative = `slides/${manifestSlide.id}.md`;
    const mdxRelative = `slides/${manifestSlide.id}.mdx`;
    const [hasMd, hasMdx] = await Promise.all([
      exists(path.join(root, mdRelative)),
      exists(path.join(root, mdxRelative)),
    ]);
    if (hasMd === hasMdx) {
      throw new ProjectStoreError(
        hasMd
          ? `Slide "${manifestSlide.id}" has both .md and .mdx source files.`
          : `Slide source "${manifestSlide.id}" is missing.`,
        422,
      );
    }
    const sourceRelative = hasMd ? mdRelative : mdxRelative;
    const sourceBytes = await readSafeFile(root, sourceRelative);
    const sourceFile: FileSource = {
      relativePath: sourceRelative,
      bytes: sourceBytes,
      text: decodeUtf8(sourceBytes, sourceRelative),
      format: hasMd ? 'md' : 'mdx',
      ...(hasMd ? {} : { editableMarkdown: true }),
    };

    const layoutRelative = `slides/${manifestSlide.id}.layout.json`;
    const layoutBytes = await readSafeFile(root, layoutRelative, true);
    const layout = layoutBytes
      ? parseLayout(decodeUtf8(layoutBytes, layoutRelative), layoutRelative)
      : cloneDefaultLayout();
    const projectSlide: Slide = {
      id: manifestSlide.id,
      title: manifestSlide.title,
      source: sourceFile.text,
      revision: calculateRevision(manifest, manifestSlide, sourceFile, layoutBytes),
      ...(manifestSlide.transition ? { transition: manifestSlide.transition } : {}),
      ...projectSlideSettings(manifestSlide),
      format: sourceFile.format,
      ...(sourceFile.editableMarkdown ? { editableMarkdown: true } : {}),
      layout,
    };
    const snapshotSlide: SnapshotSlide = {
      manifestSlide,
      sourceFile,
      layout,
      ...(layoutBytes ? { layoutBytes } : {}),
      projectSlide,
    };
    slides.set(manifestSlide.id, snapshotSlide);
    projectSlides.push(projectSlide);
  }

  return {
    root,
    manifestPath: path.join(root, 'presentation.json'),
    manifest,
    manifestBytes,
    storageFormat: 'split',
    project: {
      title: manifest.title,
      width: manifest.width,
      height: manifest.height,
      theme,
      master,
      settingsRevision: calculateSettingsRevision(manifest.title, manifest.width, manifest.height, theme, master),
      slides: projectSlides,
    },
    slides,
  };
}

async function readSingleMdxSnapshot(root: string): Promise<ProjectSnapshot> {
  const relativePath = 'presentation.mdx';
  const bytes = await readSafeFile(root, relativePath);
  const text = decodeUtf8(bytes, relativePath);
  let frontmatter: ReturnType<typeof matter>;
  try {
    frontmatter = matter(text);
  } catch (error) {
    throw new ProjectStoreError(error instanceof Error ? `presentation.mdx frontmatter is invalid: ${error.message}` : 'presentation.mdx frontmatter is invalid.');
  }
  const title = frontmatter.data.title === undefined ? path.basename(root) : frontmatter.data.title;
  const width = frontmatter.data.width === undefined ? 1920 : frontmatter.data.width;
  const height = frontmatter.data.height === undefined ? 1080 : frontmatter.data.height;
  if (typeof title !== 'string') throw new ProjectStoreError('presentation.mdx project title must be a string.');
  if (!isPositiveFinite(width) || !isPositiveFinite(height)) {
    throw new ProjectStoreError('presentation.mdx width and height must be positive finite numbers.');
  }
  const theme = frontmatter.data.theme == null ? {} : validateTheme(frontmatter.data.theme, 'presentation.mdx theme');
  const master = frontmatter.data.master == null ? {} : validateMaster(yamlDatesToText(frontmatter.data.master), 'presentation.mdx master');

  let tree: MdxNode;
  try {
    tree = singleMdxParser.parse(text) as MdxNode;
  } catch (error) {
    throw new ProjectStoreError(error instanceof Error ? `presentation.mdx could not be parsed: ${error.message}` : 'presentation.mdx could not be parsed.');
  }
  const children = tree.children ?? [];
  const headings = children.flatMap((node, index) => node.type === 'heading' && node.depth === 1
    ? [{ node, index }]
    : []);
  if (!headings.length && frontmatter.content.trim()) {
    throw new ProjectStoreError('presentation.mdx must use top-level # headings to define slides.');
  }

  const candidates = headings.map(({ node, index }, slideIndex) => {
    const headingStart = node.position?.start.offset;
    if (headingStart === undefined) throw new ProjectStoreError(`Slide ${slideIndex + 1} has no source position.`);
    const preamble = slideMetadataBeforeHeading(children, index, headingStart);
    const headingTitle = textFromMdxNode(node).trim() || `Untitled slide ${slideIndex + 1}`;
    return { node, marker: preamble.marker, start: preamble.start, headingStart, title: headingTitle, slideIndex };
  });
  const firstHeadingIndex = headings[0]?.index ?? children.length;
  if (children.slice(0, firstHeadingIndex).some((node) => node.type === 'mdxjsEsm')) {
    throw new ProjectStoreError('Shared ESM imports before the first slide are not supported. Register reusable components in mekurist.config.ts.');
  }
  const explicitIds = new Set(candidates.flatMap(({ marker }) => marker ? [marker.id] : []));
  const usedIds = new Set<string>();
  const slideInputs = candidates.map((candidate) => {
    let id = candidate.marker?.id;
    if (id && !SAFE_SLIDE_ID.test(id)) throw new ProjectStoreError(`Invalid slide id "${id}".`);
    if (id && usedIds.has(id)) throw new ProjectStoreError(`Duplicate slide id "${id}".`);
    if (!id) {
      const base = slugifySlideTitle(candidate.title);
      id = base;
      for (let suffix = 2; usedIds.has(id) || explicitIds.has(id); suffix++) {
        id = `${base.slice(0, 120)}-${suffix}`;
      }
    }
    usedIds.add(id);
    const settings = candidate.marker ? markerSlideSettings(candidate.marker, id) : {};
    return {
      id,
      title: candidate.title,
      settings,
      start: candidate.start,
      headingStart: candidate.headingStart,
      index: candidate.slideIndex,
    };
  });

  const manifest: Manifest = {
    version: 1,
    title,
    width,
    height,
    slides: slideInputs.map(({ id, title: slideTitle, settings }) => ({ id, title: slideTitle, ...settings })),
  };
  const projectSlides: Slide[] = [];
  const slides = new Map<string, SnapshotSlide>();
  if (await exists(path.join(root, 'slides'))) await assertSafeDirectory(root, 'slides');
  for (let index = 0; index < slideInputs.length; index++) {
    const input = slideInputs[index]!;
    const end = slideInputs[index + 1]?.start ?? text.length;
    if (end < input.start) throw new ProjectStoreError(`Slide "${input.id}" has an invalid source range.`);
    const sourceText = text.slice(input.start, end);
    const sourceFile: FileSource = {
      relativePath,
      bytes: Buffer.from(sourceText, 'utf8'),
      text: sourceText,
      format: 'mdx',
      editableMarkdown: true,
      container: { start: input.start, end },
    };
    const layoutRelative = `slides/${input.id}.layout.json`;
    const layoutBytes = await readSafeFile(root, layoutRelative, true);
    const layout = layoutBytes ? parseLayout(decodeUtf8(layoutBytes, layoutRelative), layoutRelative) : cloneDefaultLayout();
    const manifestSlide = manifest.slides[index]!;
    const projectSlide: Slide = {
      id: input.id,
      title: input.title,
      source: sourceText,
      revision: calculateRevision(manifest, manifestSlide, sourceFile, layoutBytes),
      ...(manifestSlide.transition ? { transition: manifestSlide.transition } : {}),
      ...projectSlideSettings(manifestSlide),
      format: 'mdx',
      editableMarkdown: true,
      assetRoot: 'project',
      layout,
    };
    slides.set(input.id, { manifestSlide, sourceFile, layout, ...(layoutBytes ? { layoutBytes } : {}), projectSlide });
    projectSlides.push(projectSlide);
  }

  return {
    root,
    manifestPath: path.join(root, relativePath),
    manifest,
    manifestBytes: bytes,
    storageFormat: 'single-mdx',
    singleFileText: text,
    project: {
      title,
      width,
      height,
      theme,
      master,
      settingsRevision: calculateSettingsRevision(title, width, height, theme, master),
      slides: projectSlides,
    },
    slides,
  };
}

interface SlideMarker {
  id: string;
  /** Raw attribute values other than id. */
  attributes: Record<string, string>;
}

/**
 * Read a `{/* mekurist:slide id="…" … *\/}` marker. A comment that starts with
 * `mekurist:slide` but is malformed is an error rather than ordinary MDX.
 */
function readSlideMarker(node: MdxNode | undefined): SlideMarker | undefined {
  if (node?.type !== 'mdxFlowExpression' || typeof node.value !== 'string') return undefined;
  const match = /^\/\*\s*mekurist:slide(?=\s|\*\/)([\s\S]*?)\*\/$/u.exec(node.value.trim());
  if (!match) return undefined;
  const body = match[1]!.trimEnd();
  if (!/^(?:\s+[A-Za-z]+="[^"\r\n\u2028\u2029]*")*$/u.test(body)) {
    throw new ProjectStoreError('A mekurist:slide marker is malformed. Use name="value" attributes without line breaks.');
  }
  const attributes: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [, name, value] of body.matchAll(/([A-Za-z]+)="([^"]*)"/gu)) {
    if (name !== 'id' && !(SLIDE_SETTING_KEYS as readonly string[]).includes(name!)) {
      throw new ProjectStoreError(`A mekurist:slide marker has an unknown attribute "${name}".`);
    }
    if (Object.hasOwn(attributes, name!)) throw new ProjectStoreError(`A mekurist:slide marker repeats the attribute "${name}".`);
    attributes[name!] = value!;
  }
  const id = attributes.id;
  if (!id) throw new ProjectStoreError('A mekurist:slide marker needs an id.');
  delete attributes.id;
  return { id, attributes };
}

/** Convert marker attributes to validated slide settings; hide and show are comma separated, skip is "true" or "false". */
function markerSlideSettings(marker: SlideMarker, id: string): SlideSettings {
  const raw: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(marker.attributes)) {
    if (name === 'hide' || name === 'show') raw[name] = value.split(',').map((item) => item.trim()).filter(Boolean);
    else if (name === 'skip') raw[name] = value === 'true' ? true : value === 'false' ? false : value;
    else raw[name] = value;
  }
  return validateSlideSettings(raw, `Slide "${id}"`);
}

function slideMetadataBeforeHeading(
  children: MdxNode[],
  headingIndex: number,
  headingStart: number,
): { marker?: SlideMarker; start: number } {
  let marker: SlideMarker | undefined;
  let start = headingStart;
  for (let index = headingIndex - 1; index >= 0; index--) {
    const node = children[index]!;
    const slideMarker = readSlideMarker(node);
    if (slideMarker) {
      if (marker) throw new ProjectStoreError('A slide cannot have more than one mekurist:slide marker.');
      marker = slideMarker;
      start = node.position?.start.offset ?? start;
      continue;
    }
    if (node.type === 'mdxFlowExpression' && /^\/\*\s*mekurist:object md-block-[a-f0-9]{24}\s*\*\/$/u.test(node.value ?? '')) {
      start = node.position?.start.offset ?? start;
      continue;
    }
    break;
  }
  return { ...(marker ? { marker } : {}), start };
}

function textFromMdxNode(node: MdxNode): string {
  if (node.type === 'text' || node.type === 'inlineCode') return node.value ?? '';
  return (node.children ?? []).map(textFromMdxNode).join('');
}

function slugifySlideTitle(title: string): string {
  const slug = title.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 120);
  return slug || `slide-${createHash('sha256').update(title).digest('hex').slice(0, 12)}`;
}

function parseManifest(text: string): Manifest {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ProjectStoreError('presentation.json is not valid JSON.');
  }
  if (!isRecord(value)) throw new ProjectStoreError('presentation.json must contain a JSON object.');
  if (value.version !== 1) throw new ProjectStoreError('presentation.json must use version 1.');
  if (typeof value.title !== 'string') throw new ProjectStoreError('Project title must be a string.');
  if (!isPositiveFinite(value.width) || !isPositiveFinite(value.height)) {
    throw new ProjectStoreError('Project width and height must be positive finite numbers.');
  }
  if (!Array.isArray(value.slides)) throw new ProjectStoreError('Project slides must be an array.');
  const slides = value.slides.map((slide, index): ManifestSlide => {
    if (!isRecord(slide)) throw new ProjectStoreError(`Slide ${index + 1} must be an object.`);
    if (typeof slide.id !== 'string' || slide.id.length === 0) {
      throw new ProjectStoreError(`Slide ${index + 1} must have an id.`);
    }
    if (typeof slide.title !== 'string') {
      throw new ProjectStoreError(`Slide "${slide.id}" must have a string title.`);
    }
    validateSlideSettings(slide, `Slide "${slide.id}"`);
    return slide as ManifestSlide;
  });
  return { ...value, slides } as unknown as Manifest;
}

function parseLayout(text: string, filename: string): SlideLayout {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ProjectStoreError(`${filename} is not valid JSON.`);
  }
  return validateLayout(value, filename);
}

function validateLayout(value: unknown, filename = 'layout'): SlideLayout {
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.objects)) {
    throw new ProjectStoreError(`${filename} must have version 1 and an objects map.`);
  }
  const layout: SlideLayout = { version: 1, objects: {} };
  for (const [id, raw] of Object.entries(value.objects)) {
    if (!id || id.length > 256 || id === '__proto__' || id === 'constructor' || id === 'prototype') {
      throw new ProjectStoreError(`${filename} contains an invalid object id.`);
    }
    if (!isRecord(raw)) throw new ProjectStoreError(`${filename} object "${id}" must be an object.`);
    const object: LayoutObject = {};
    if (raw.position !== undefined) {
      if (!isRecord(raw.position) || !isFiniteNumber(raw.position.x) || !isFiniteNumber(raw.position.y)) {
        throw new ProjectStoreError(`${filename} object "${id}" has an invalid position.`);
      }
      object.position = { x: raw.position.x, y: raw.position.y };
    }
    if (raw.size !== undefined) {
      if (!isRecord(raw.size) || !isPositiveFinite(raw.size.width) || !isPositiveFinite(raw.size.height)) {
        throw new ProjectStoreError(`${filename} object "${id}" has an invalid size.`);
      }
      object.size = { width: raw.size.width, height: raw.size.height };
    }
    if (raw.rotation !== undefined) {
      if (!isFiniteNumber(raw.rotation)) throw new ProjectStoreError(`${filename} object "${id}" has an invalid rotation.`);
      object.rotation = raw.rotation;
    }
    if (raw.zIndex !== undefined) {
      if (!isFiniteNumber(raw.zIndex)) throw new ProjectStoreError(`${filename} object "${id}" has an invalid zIndex.`);
      object.zIndex = raw.zIndex;
    }
    if (raw.crop !== undefined) {
      if (!isImageCrop(raw.crop)) {
        throw new ProjectStoreError(`${filename} object "${id}" has an invalid crop. Use x, y, width and height as fractions of the image, inside 0–1.`);
      }
      object.crop = { x: raw.crop.x, y: raw.crop.y, width: raw.crop.width, height: raw.crop.height };
    }
    if (raw.verticalAlign !== undefined) {
      if (!isVerticalAlign(raw.verticalAlign)) {
        throw new ProjectStoreError(`${filename} object "${id}" has an invalid verticalAlign. Use "top", "middle" or "bottom".`);
      }
      if (raw.verticalAlign !== 'top') object.verticalAlign = raw.verticalAlign;
    }
    if (raw.style !== undefined) {
      if (!isRecord(raw.style)) throw new ProjectStoreError(`${filename} object "${id}" has an invalid style.`);
      const style: Record<string, string | number> = Object.create(null) as Record<string, string | number>;
      for (const [key, styleValue] of Object.entries(raw.style)) {
        if (!key || (typeof styleValue !== 'string' && !isFiniteNumber(styleValue))) {
          throw new ProjectStoreError(`${filename} object "${id}" has an invalid style value.`);
        }
        style[key] = styleValue;
      }
      object.style = style;
    }
    if (raw.group !== undefined) {
      if (!isGroupId(raw.group)) {
        throw new ProjectStoreError(`${filename} object "${id}" has an invalid group. Use letters, digits and hyphens.`);
      }
      object.group = raw.group;
    }
    if (raw.locked !== undefined) {
      if (typeof raw.locked !== 'boolean') throw new ProjectStoreError(`${filename} object "${id}" has an invalid locked value.`);
      if (raw.locked) object.locked = true;
    }
    layout.objects[id] = object;
  }
  const serialized = serializeLayout(layout);
  if (Buffer.byteLength(serialized) > MAX_LAYOUT_BYTES) {
    throw new ProjectStoreError(`${filename} exceeds the 2 MiB layout limit.`);
  }
  return layout;
}

function calculateRevision(
  manifest: Manifest,
  slide: ManifestSlide,
  source: FileSource,
  layoutBytes?: Buffer,
): string {
  const hash = createHash('sha256');
  const add = (label: string, bytes: Buffer | string): void => {
    const content = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes, 'utf8');
    hash.update(label).update('\0').update(String(content.byteLength)).update('\0').update(content).update('\0');
  };
  add('id', slide.id);
  add('title', slide.title);
  add('transition', slide.transition ?? '');
  add('canvas', `${manifest.width}x${manifest.height}`);
  add('source-format', source.format);
  add('source', source.bytes);
  add('layout-presence', layoutBytes ? 'present' : 'absent');
  if (layoutBytes) add('layout', layoutBytes);
  // Added only when set, so a slide without settings keeps its earlier revision.
  const settings = normalizeSlideSettings(manifestSlideSettings(slide));
  delete settings.transition;
  if (Object.keys(settings).length) add('settings', canonicalJson(settings));
  return `sha256:${hash.digest('hex')}`;
}

function calculateSettingsRevision(
  title: string,
  width: number,
  height: number,
  theme: ThemeSettings,
  master: MasterSettings,
): string {
  const digest = createHash('sha256').update(canonicalJson({ title, width, height, theme, master })).digest('hex');
  return `sha256:${digest}`;
}

/** JSON with object keys sorted at every level. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value instanceof Date) return JSON.stringify(Number.isNaN(value.getTime()) ? null : value.toISOString());
  if (isRecord(value)) {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Validate the settings fields of a manifest entry or marker. Other keys are ignored; null means absent. */
function validateSlideSettings(raw: Record<string, unknown>, label: string): SlideSettings {
  const settings: SlideSettings = {};
  const { transition, layout, section, background, hide, show, skip } = raw;
  if (transition != null) {
    if (!isTransition(transition)) throw new ProjectStoreError(`${label} has an unsupported transition.`);
    settings.transition = transition;
  }
  if (layout != null) {
    if (typeof layout !== 'string' || !LAYOUT_NAME.test(layout)) {
      throw new ProjectStoreError(`${label} layout must use lowercase letters, digits and hyphens.`);
    }
    settings.layout = layout;
  }
  if (section != null) settings.section = validateText(section, `${label} section`);
  if (background != null) settings.background = validateCssValue(background, `${label} background`);
  for (const [key, value] of [['hide', hide], ['show', show]] as const) {
    if (value == null) continue;
    if (!Array.isArray(value) || !value.every((item) => (MASTER_ELEMENTS as readonly unknown[]).includes(item)) ||
        new Set(value).size !== value.length) {
      throw new ProjectStoreError(`${label} ${key} must list distinct master elements: ${MASTER_ELEMENTS.join(', ')}.`);
    }
    settings[key] = [...value] as MasterElement[];
  }
  if (skip != null) {
    if (typeof skip !== 'boolean') throw new ProjectStoreError(`${label} skip must be true or false.`);
    if (skip) settings.skip = true;
  }
  return settings;
}

/** Validate a slide settings change: each key is a value to set or `null` to remove. */
function validateSlideSettingsUpdate(value: unknown): SlideSettingsUpdate {
  if (!isRecord(value)) throw new ProjectStoreError('Slide settings must be an object.');
  const update: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if (!(SLIDE_SETTING_KEYS as readonly string[]).includes(key)) throw new ProjectStoreError(`Unknown slide setting "${key}".`);
    if (value[key] === undefined) continue;
    // `skip: false` removes the flag like `null` does.
    if (value[key] === null || (key === 'skip' && value[key] === false)) {
      update[key] = null;
      continue;
    }
    const validated = validateSlideSettings({ [key]: value[key] }, 'The slide');
    update[key] = validated[key as keyof SlideSettings];
  }
  return update as SlideSettingsUpdate;
}

/** Drop `transition: none`, empty lists and `skip: false`, and order the keys as they are written. */
function normalizeSlideSettings(settings: SlideSettings): SlideSettings {
  const normalized: SlideSettings = {};
  if (settings.transition && settings.transition !== 'none') normalized.transition = settings.transition;
  if (settings.layout !== undefined) normalized.layout = settings.layout;
  if (settings.section !== undefined) normalized.section = settings.section;
  if (settings.background !== undefined) normalized.background = settings.background;
  if (settings.hide?.length) normalized.hide = [...settings.hide];
  if (settings.show?.length) normalized.show = [...settings.show];
  if (settings.skip) normalized.skip = true;
  return normalized;
}

function manifestSlideSettings(slide: ManifestSlide): SlideSettings {
  return validateSlideSettings(slide, `Slide "${slide.id}"`);
}

/** The settings fields of a project slide, each only when set (transition is handled separately). */
function projectSlideSettings(slide: ManifestSlide): Pick<Slide, 'slideLayout' | 'section' | 'background' | 'hide' | 'show' | 'skip'> {
  const { layout, section, background, hide, show, skip } = normalizeSlideSettings(manifestSlideSettings(slide));
  return {
    ...(layout !== undefined ? { slideLayout: layout } : {}),
    ...(section !== undefined ? { section } : {}),
    ...(background !== undefined ? { background } : {}),
    ...(hide ? { hide } : {}),
    ...(show ? { show } : {}),
    ...(skip ? { skip: true as const } : {}),
  };
}

function validateTheme(value: unknown, label: string): ThemeSettings {
  if (!isRecord(value)) throw new ProjectStoreError(`${label} must be an object.`);
  for (const key of Object.keys(value)) {
    if (key !== 'preset' && key !== 'fontSize' && !(THEME_CSS_KEYS as readonly string[]).includes(key)) {
      throw new ProjectStoreError(`${label} has an unknown field "${key}".`);
    }
  }
  const theme: ThemeSettings = {};
  if (value.preset !== undefined) {
    if (typeof value.preset !== 'string' || !THEME_PRESETS.includes(value.preset)) {
      throw new ProjectStoreError(`${label} preset must be one of ${THEME_PRESETS.join(', ')}.`);
    }
    theme.preset = value.preset;
  }
  for (const key of THEME_CSS_KEYS) {
    if (value[key] !== undefined) theme[key] = validateCssValue(value[key], `${label} ${key}`);
  }
  if (value.fontSize !== undefined) {
    if (!isFiniteNumber(value.fontSize) || value.fontSize < 8 || value.fontSize > 200) {
      throw new ProjectStoreError(`${label} fontSize must be a number from 8 to 200.`);
    }
    theme.fontSize = value.fontSize;
  }
  return theme;
}

function validateMaster(value: unknown, label: string): MasterSettings {
  if (!isRecord(value)) throw new ProjectStoreError(`${label} must be an object.`);
  for (const key of Object.keys(value)) {
    if (key !== 'logo' && !(MASTER_TEXT_KEYS as readonly string[]).includes(key)) {
      throw new ProjectStoreError(`${label} has an unknown field "${key}".`);
    }
  }
  const master: MasterSettings = {};
  for (const key of MASTER_TEXT_KEYS) {
    if (value[key] !== undefined) master[key] = validateText(value[key], `${label} ${key}`);
  }
  if (value.logo !== undefined) {
    if (typeof value.logo !== 'string' || (value.logo !== '' && !ASSET_PATH.test(value.logo))) {
      throw new ProjectStoreError(`${label} logo must be an asset path under public/, such as assets/images/logo.svg.`);
    }
    master.logo = value.logo;
  }
  return master;
}

/** YAML turns an unquoted 2026-12-03 into a Date; read it back as the text that was written. */
function yamlDatesToText(value: unknown): unknown {
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, field]) => {
    if (!(field instanceof Date) || Number.isNaN(field.getTime())) return [key, field];
    const iso = field.toISOString();
    return [key, iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso];
  }));
}

/** One line of text of at most 300 characters. */
function validateText(value: unknown, label: string): string {
  if (typeof value !== 'string' || [...value].length > 300 || LINE_BREAK.test(value) || value.includes('\0')) {
    throw new ProjectStoreError(`${label} must be text of at most 300 characters without line breaks.`);
  }
  return value;
}

/** A CSS color or font list that is safe to place in a custom property. */
function validateCssValue(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 200 || /[;{}<>"\0-\x1f\x7f]|\/\*|\*\//u.test(value)) {
    throw new ProjectStoreError(`${label} must be at most 200 characters without ; { } < > " /* */ or line breaks.`);
  }
  return value;
}

/**
 * Replace `theme` and/or `master` in the presentation.mdx frontmatter. Other
 * keys keep their YAML text and everything after the frontmatter keeps its bytes.
 */
function replaceFrontmatterSettings(text: string, changes: Record<string, unknown>): string {
  const lineEnding = text.includes('\r\n') ? '\r\n' : '\n';
  // gray-matter's YAML engine (js-yaml) is not in its type declarations.
  const yamlEngine = (matter as unknown as { engines: { yaml: { parse(input: string): unknown; stringify(data: object): string } } }).engines.yaml;
  let yaml = '';
  let body = text;
  let hadBlock = false;
  if (text.startsWith('---') && text[3] !== '-') {
    const firstLineEnd = text.search(/\r?\n/u);
    const language = text.slice(3, firstLineEnd < 0 ? text.length : firstLineEnd).trim();
    if (language && language !== 'yaml') throw new ProjectStoreError('Only YAML frontmatter in presentation.mdx can be edited.');
    if (firstLineEnd < 0) throw new ProjectStoreError('presentation.mdx frontmatter is not closed.');
    const yamlStart = text.indexOf('\n', firstLineEnd) + 1;
    const close = text.indexOf('\n---', yamlStart - 1);
    if (close < 0) throw new ProjectStoreError('presentation.mdx frontmatter is not closed.');
    yaml = text.slice(yamlStart, close + 1).replace(/\r\n/gu, '\n');
    let end = close + 4;
    if (text[end] === '\r') end++;
    if (text[end] === '\n') end++;
    body = text.slice(end);
    hadBlock = true;
  }
  const parse = (source: string): Record<string, unknown> => {
    const data = source.trim() ? yamlEngine.parse(source) : {};
    if (data == null) return {};
    if (!isRecord(data)) throw new ProjectStoreError('presentation.mdx frontmatter must be a YAML mapping.');
    return data;
  };
  const original = parse(yaml);
  const expected: Record<string, unknown> = { ...original };
  let edited = yaml;
  // A key set to undefined is removed.
  for (const [key, value] of Object.entries(changes)) {
    const keep = value !== undefined;
    if (keep) expected[key] = value;
    else delete expected[key];
    edited = replaceTopLevelYamlKey(edited, key, keep ? yamlEngine.stringify({ [key]: value }) : '');
  }
  // The textual edit keeps comments and formatting; fall back to a full rewrite if it misread the YAML.
  let verified = false;
  try {
    verified = canonicalJson(parse(edited)) === canonicalJson(expected);
  } catch {
    verified = false;
  }
  if (!verified) edited = Object.keys(expected).length ? yamlEngine.stringify(expected) : '';
  if (!edited.trim() && !Object.keys(expected).length) {
    return hadBlock ? body : text;
  }
  const block = `---\n${edited.endsWith('\n') ? edited : `${edited}\n`}---\n`.replace(/\n/gu, lineEnding);
  return hadBlock ? block + body : block + lineEnding + text;
}

/** Replace the lines of one top-level key in block-style YAML, or append them. */
function replaceTopLevelYamlKey(yaml: string, key: string, replacement: string): string {
  const lines = yaml.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const keyLine = new RegExp(`^(?:${key}|"${key}"|'${key}')[ \\t]*:(?:[ \\t]|$)`, 'u');
  const start = lines.findIndex((line) => keyLine.test(line));
  const replacementLines = replacement ? replacement.replace(/\n$/u, '').split('\n') : [];
  if (start < 0) return [...lines, ...replacementLines].map((line) => `${line}\n`).join('');
  let end = start + 1;
  while (end < lines.length && (lines[end] === '' || /^[ \t#]/u.test(lines[end]!) || /^(?:-[ \t]|-$)/u.test(lines[end]!))) end++;
  // Trailing blank or comment lines belong to whatever follows.
  while (end > start + 1 && (lines[end - 1]!.trim() === '' || lines[end - 1]!.startsWith('#'))) end--;
  lines.splice(start, end - start, ...replacementLines);
  return lines.map((line) => `${line}\n`).join('');
}

function serializeLayout(layout: SlideLayout): Buffer {
  const objects: Record<string, LayoutObject> = Object.create(null) as Record<string, LayoutObject>;
  for (const id of Object.keys(layout.objects).sort()) {
    const value = layout.objects[id];
    const object: LayoutObject = {};
    if (value.position) object.position = { x: value.position.x, y: value.position.y };
    if (value.size) object.size = { width: value.size.width, height: value.size.height };
    if (value.rotation !== undefined) object.rotation = value.rotation;
    if (value.zIndex !== undefined) object.zIndex = value.zIndex;
    if (value.crop) object.crop = { x: value.crop.x, y: value.crop.y, width: value.crop.width, height: value.crop.height };
    if (value.verticalAlign) object.verticalAlign = value.verticalAlign;
    if (value.style) {
      object.style = Object.fromEntries(
        Object.entries(value.style).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0),
      );
    }
    if (value.group !== undefined) object.group = value.group;
    if (value.locked) object.locked = true;
    objects[id] = object;
  }
  return Buffer.from(`${JSON.stringify({ version: 1, objects }, null, 2)}\n`, 'utf8');
}

function serializeManifest(manifest: Manifest): Buffer {
  return Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

function cloneDefaultLayout(): SlideLayout {
  return { version: 1, objects: {} };
}

function decodeUtf8(bytes: Buffer, filename: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ProjectStoreError(`${filename} must be UTF-8 text.`);
  }
}

/** Decode UTF-8 and keep a byte order mark, so the text encodes back to the same bytes. */
function decodeExactUtf8(bytes: Buffer, filename: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new ProjectStoreError(`${filename} must be UTF-8 text.`);
  }
}

function readSafeFile(root: string, relativePath: string): Promise<Buffer>;
function readSafeFile(root: string, relativePath: string, optional: true): Promise<Buffer | undefined>;
async function readSafeFile(root: string, relativePath: string, optional = false): Promise<Buffer | undefined> {
  const target = safeJoin(root, relativePath);
  try {
    const info = await lstat(target);
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new ProjectStoreError(`${relativePath} must be a regular file; symlinks are not allowed.`);
    }
    const resolved = await realpath(target);
    assertInside(root, resolved, relativePath);
    const handle = await open(target, fsConstants.O_RDONLY | noFollowFlag());
    try {
      const handleInfo = await handle.stat();
      if (!handleInfo.isFile()) throw new ProjectStoreError(`${relativePath} must be a regular file.`);
      return await handle.readFile();
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (isCode(error, 'ENOENT') && optional) return undefined;
    if (isCode(error, 'ENOENT')) throw new ProjectStoreError(`${relativePath} was not found.`, 404);
    throw error;
  }
}

async function assertSafeDirectory(root: string, relativePath: string): Promise<void> {
  const directory = safeJoin(root, relativePath);
  try {
    const info = await lstat(directory);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new ProjectStoreError(`${relativePath} must be a directory; symlinks are not allowed.`);
    }
    assertInside(root, await realpath(directory), relativePath);
  } catch (error) {
    if (isCode(error, 'ENOENT')) throw new ProjectStoreError(`${relativePath} directory was not found.`, 404);
    throw error;
  }
}

async function assertSafeDestination(root: string, relativePath: string, allowMissing: boolean): Promise<void> {
  const target = safeJoin(root, relativePath);
  try {
    const info = await lstat(target);
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new ProjectStoreError(`${relativePath} must be a regular file; symlinks are not allowed.`);
    }
    assertInside(root, await realpath(target), relativePath);
  } catch (error) {
    if (isCode(error, 'ENOENT') && allowMissing) return;
    if (isCode(error, 'ENOENT')) throw new ProjectStoreError(`${relativePath} was not found.`, 404);
    throw error;
  }
}

async function atomicWrite(
  target: string,
  bytes: Buffer,
  beforeCommit?: () => Promise<void>,
): Promise<void> {
  await atomicWriteImpl(target, bytes, false, beforeCommit);
}

async function atomicWriteNew(target: string, bytes: Buffer): Promise<void> {
  await atomicWriteImpl(target, bytes, true);
}

async function atomicWriteImpl(
  target: string,
  bytes: Buffer,
  exclusive: boolean,
  beforeCommit?: () => Promise<void>,
): Promise<void> {
  const directory = path.dirname(target);
  const temporary = path.join(directory, `.${path.basename(target)}.${randomUUID()}.tmp`);
  const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | noFollowFlag();
  let handle;
  try {
    handle = await open(temporary, flags, 0o600);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await beforeCommit?.();
    if (exclusive) {
      // link() is an atomic no-replace operation on the same filesystem.
      await link(temporary, target);
    } else {
      await rename(temporary, target);
    }
    try {
      const dirHandle = await open(directory, fsConstants.O_RDONLY);
      try { await dirHandle.sync(); } finally { await dirHandle.close(); }
    } catch {
      // Some platforms do not support fsync on directory handles.
    }
  } finally {
    if (handle) await handle.close().catch(() => undefined);
    await unlink(temporary).catch(() => undefined);
  }
}

async function withProjectMutationLock<T>(projectRoot: string, operation: () => Promise<T>): Promise<T> {
  let key = path.resolve(projectRoot);
  try {
    key = await realpath(key);
  } catch {
    // The operation will produce the useful project-root error.
  }
  const previous = projectMutationLocks.get(key) ?? Promise.resolve();
  let unlock!: () => void;
  const current = new Promise<void>((resolve) => { unlock = resolve; });
  projectMutationLocks.set(key, current);
  await previous;
  try {
    return await operation();
  } finally {
    unlock();
    if (projectMutationLocks.get(key) === current) projectMutationLocks.delete(key);
  }
}

function safeJoin(root: string, relativePath: string): string {
  const target = path.resolve(root, relativePath);
  assertInside(root, target, relativePath);
  return target;
}

function assertInside(root: string, target: string, relativePath: string): void {
  const relative = path.relative(root, target);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new ProjectStoreError(`${relativePath} resolves outside the project root.`, 403);
  }
}

function noFollowFlag(): number {
  return 'O_NOFOLLOW' in fsConstants ? fsConstants.O_NOFOLLOW : 0;
}

function isCode(error: unknown, code: string): boolean {
  return isRecord(error) && error.code === code;
}

async function exists(target: string): Promise<boolean> {
  try {
    await lstat(target);
    return true;
  } catch (error) {
    if (isCode(error, 'ENOENT')) return false;
    throw error;
  }
}

function isTransition(value: unknown): value is Transition {
  return value === 'none' || value === 'fade' || value === 'magic-move' || value === 'text-only';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isPositiveFinite(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0;
}
