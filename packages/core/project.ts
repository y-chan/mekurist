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
import { anchorMarkdownObjects, readMarkdownText, replaceMarkdownText } from './markdown-text.js';

export type Transition = 'none' | 'fade' | 'magic-move' | 'text-only';

export interface LayoutObject {
  position?: { x: number; y: number };
  size?: { width: number; height: number };
  rotation?: number;
  zIndex?: number;
  style?: Record<string, string | number>;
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
  /** Source format inferred from slides/<id>.md or slides/<id>.mdx. */
  format?: 'md' | 'mdx';
  /** True when ordinary Markdown blocks in a shared MDX project file are editable. */
  editableMarkdown?: boolean;
  /** Asset paths in presentation.mdx resolve from the project root. */
  assetRoot?: 'project' | 'slides';
  layout: SlideLayout;
}

export interface Project {
  title: string;
  width: number;
  height: number;
  slides: Slide[];
}

interface ManifestSlide {
  id: string;
  title: string;
  transition?: Transition;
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
      source = ensureSlideMarker(source, input.id, current.manifestSlide.transition);
      source = editSource(() => anchorMarkdownObjects(source, input.id, positioned, 'mdx'));
    } else if (original.format === 'md') {
      source = editSource(() => anchorMarkdownObjects(original.text, input.id, positioned));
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
  return withProjectMutationLock(projectRoot, async () => {
    const snapshot = await readProjectSnapshot(projectRoot);
    const slide = snapshot.slides.get(input.id);
    if (!slide || slide.projectSlide.revision !== input.revision) throw new RevisionConflictError();
    if ((slide.projectSlide.transition ?? 'none') === input.transition) return snapshot.project;

    if (snapshot.storageFormat === 'single-mdx') {
      const updated = ensureSlideMarker(slide.sourceFile.text, input.id, input.transition);
      const bytes = encodeSource(slide.sourceFile, updated);
      await writeSlideSource(snapshot, slide, updated, bytes, input.revision);
    } else {
      const slides = snapshot.manifest.slides.map((candidate) => {
        if (candidate.id !== input.id) return candidate;
        const next = { ...candidate };
        if (input.transition === 'none') delete next.transition;
        else next.transition = input.transition;
        return next;
      });
      const updatedManifest = { ...snapshot.manifest, slides };
      await atomicWrite(snapshot.manifestPath, serializeManifest(updatedManifest), async () => {
        const latest = await readProjectSnapshot(snapshot.root);
        if (!latest.manifestBytes.equals(snapshot.manifestBytes) ||
            latest.slides.get(input.id)?.projectSlide.revision !== input.revision) {
          throw new RevisionConflictError();
        }
        await assertSafeDestination(snapshot.root, 'presentation.json', false);
      });
    }
    return readProject(snapshot.root);
  });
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
      updated = ensureSlideMarker(updated, slide.projectSlide.id, slide.manifestSlide.transition);
    }
    if (updated === sourceFile.text) return snapshot.project;

    const bytes = encodeSource(sourceFile, updated);
    await writeSlideSource(snapshot, slide, updated, bytes, input.revision);
    return readProject(snapshot.root);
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
      format: 'md',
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
): Promise<{ project: Project; id: string }> {
  await assertSafeDirectory(snapshot.root, 'slides');
  let id: string;
  do {
    id = randomUUID();
  } while (snapshot.slides.has(id) || await exists(safeJoin(snapshot.root, `slides/${id}.md`)) ||
    await exists(safeJoin(snapshot.root, `slides/${id}.mdx`)) ||
    await exists(safeJoin(snapshot.root, `slides/${id}.layout.json`)));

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
    const index = afterId ? slides.findIndex((slide) => slide.id === afterId) + 1 : slides.length;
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
  content = ensureSlideMarker(content, id, 'magic-move');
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

function ensureSlideMarker(source: string, id: string, transition?: Transition): string {
  const marker = serializeSlideMarker(id, transition);
  const lineEnding = source.includes('\r\n') ? '\r\n' : '\n';
  const existing = /^\{\/\*\s*mekurist:slide\s+id="[^"]+"(?:\s+transition="[^"]+")?\s*\*\/\}/u.exec(source);
  if (existing) {
    const previous = existing[0];
    const normalized = readSlideMarker({ type: 'mdxFlowExpression', value: previous.slice(3, -3).trim() });
    if (normalized?.id === id && normalized.transition === transition) return source;
    return marker + source.slice(previous.length);
  }
  return `${marker}${lineEnding}${lineEnding}${source}`;
}

function serializeSlideMarker(id: string, transition?: Transition): string {
  return `{/* mekurist:slide id="${id}"${transition && transition !== 'none' ? ` transition="${transition}"` : ''} */}`;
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
      format: sourceFile.format,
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
    const transition = candidate.marker?.transition;
    if (transition !== undefined && !isTransition(transition)) {
      throw new ProjectStoreError(`Slide "${id}" has an unsupported transition.`);
    }
    return {
      id,
      title: candidate.title,
      ...(transition ? { transition } : {}),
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
    slides: slideInputs.map(({ id, title: slideTitle, transition }) => ({ id, title: slideTitle, ...(transition ? { transition } : {}) })),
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
    project: { title, width, height, slides: projectSlides },
    slides,
  };
}

function readSlideMarker(node: MdxNode | undefined): { id: string; transition?: string } | undefined {
  if (node?.type !== 'mdxFlowExpression' || typeof node.value !== 'string') return undefined;
  const match = /^\/\*\s*mekurist:slide\s+id="([^"]+)"(?:\s+transition="([^"]+)")?\s*\*\/$/u.exec(node.value.trim());
  return match ? { id: match[1]!, ...(match[2] ? { transition: match[2] } : {}) } : undefined;
}

function slideMetadataBeforeHeading(
  children: MdxNode[],
  headingIndex: number,
  headingStart: number,
): { marker?: { id: string; transition?: string }; start: number } {
  let marker: { id: string; transition?: string } | undefined;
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
    if (slide.transition !== undefined && !isTransition(slide.transition)) {
      throw new ProjectStoreError(`Slide "${slide.id}" has an unsupported transition.`);
    }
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
  return `sha256:${hash.digest('hex')}`;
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
    if (value.style) {
      object.style = Object.fromEntries(
        Object.entries(value.style).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0),
      );
    }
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
