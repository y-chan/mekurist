import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './fixture';

test('edits the fourth slide with a layout move still unsaved', async ({ page, workspace }) => {
  const manifest = JSON.parse(await readFile(path.join(workspace.root, 'presentation.json'), 'utf8'));
  const { id } = manifest.slides[3];
  const source = path.join(workspace.root, 'slides', `${id}.md`);
  const layout = path.join(workspace.root, 'slides', `${id}.layout.json`);
  const originalSource = await readFile(source, 'utf8');
  const originalHeading = /^# (.+)$/m.exec(originalSource)![1];
  const originalLayout = await readFile(layout, 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  await page.goto(workspace.editorUrl);
  const stage = page.locator('#slide-viewport');
  const heading = stage.getByRole('heading', { level: 1 });
  const field = stage.getByRole('textbox', { name: 'Text', exact: true });
  const selectFourthSlide = async () => {
    await page.locator(`#slide-list button[data-slide-id="${id}"]`).click();
    await expect(stage.locator('.slide-canvas')).toHaveAttribute('data-slide-id', id);
  };
  await selectFourthSlide();

  const box = (await heading.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 52, y - 23, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('#save-label')).toHaveText('Unsaved');
  const offset = await heading.evaluate((element) => element.style.left);
  expect(Number.parseFloat(offset)).toBeGreaterThan(0);

  await heading.dblclick();
  await expect(field).toHaveValue(originalHeading);
  await expect(page.locator('#save-label')).toHaveText('Unsaved');
  if (originalLayout === undefined) await expect(readFile(layout)).rejects.toMatchObject({ code: 'ENOENT' });
  else expect(await readFile(layout, 'utf8')).toBe(originalLayout);
  let releaseAutosave!: () => void;
  const holdAutosave = new Promise<void>((resolve) => { releaseAutosave = resolve; });
  await page.route('**/api/layout', async (route) => {
    await holdAutosave;
    await route.continue();
  });
  await field.fill('Changed on the fourth slide');
  await field.press('Enter');
  await expect(heading).toHaveText('Changed on the fourth slide');
  await expect(heading).toHaveCSS('left', offset);
  const savedSource = (await readFile(source, 'utf8')).replace(/<!-- mekurist:object md-block-[a-f0-9]+ -->\n\n/g, '');
  expect(savedSource).toBe(originalSource.replace(
    `# ${originalHeading}`, '# Changed on the fourth slide',
  ));

  const cell = stage.getByRole('columnheader', { name: 'File', exact: true });
  try {
    await expect(page.locator('#save-label')).toHaveText('Saving');
    await cell.dblclick();
  } finally {
    releaseAutosave();
  }
  await expect(field).toHaveValue('File');
  await field.fill('Filename');
  await field.press('Enter');
  await expect(cell).toHaveCount(0);
  await expect(stage.getByRole('columnheader', { name: 'Filename' })).toBeVisible();
  await expect(page.locator('#save-label')).toHaveText('Saved');
  await page.reload();
  await selectFourthSlide();
  await expect(heading).toHaveText('Changed on the fourth slide');
  await expect(heading).toHaveCSS('left', offset);
});

test('edits the Callout, Markdown text, and table cells on their own slides', async ({ page, workspace }) => {
  const manifestPath = path.join(workspace.root, 'presentation.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const fourthId = 'workflow-test-copy';
  const calloutPath = path.join(workspace.root, 'slides/turn-the-page.mdx');
  const calloutLayout = path.join(workspace.root, 'slides/turn-the-page.layout.json');
  const workflowPath = path.join(workspace.root, 'slides/workflow.md');
  const copyPath = path.join(workspace.root, `slides/${fourthId}.md`);
  const [originalCallout, originalLayout, originalWorkflow] = await Promise.all([
    readFile(calloutPath, 'utf8'), readFile(calloutLayout), readFile(workflowPath, 'utf8'),
  ]);
  const originalCopy = originalWorkflow;
  const originalHeading = /^# (.+)$/m.exec(originalWorkflow)![1];
  manifest.slides.splice(3, 0, { id: fourthId, title: 'Test copy' });
  await writeFile(copyPath, originalCopy);
  await writeFile(manifestPath, JSON.stringify(manifest));

  await page.goto(workspace.editorUrl);
  const stage = page.locator('#slide-viewport');
  const field = stage.getByRole('textbox', { name: 'Text', exact: true });
  const selectSlide = async (id: string) => {
    await page.locator(`#slide-list button[data-slide-id="${id}"]`).click();
    await expect(stage.locator('.slide-canvas')).toHaveAttribute('data-slide-id', id);
  };

  await selectSlide('turn-the-page');
  const note = stage.locator('[data-object-id="transition-note"]');
  await note.dblclick();
  await expect(field).toHaveValue('Stable IDs link objects across slides.');
  await field.fill('Transitions follow stable IDs.');
  await field.press('Enter');
  await expect(note).toHaveText('Transitions follow stable IDs.');
  expect(await readFile(calloutPath, 'utf8')).toBe(originalCallout.replace('Stable IDs link objects across slides.', 'Transitions follow stable IDs.'));
  expect(await readFile(calloutLayout)).toEqual(originalLayout);

  await selectSlide('workflow');
  await stage.getByRole('heading', { level: 1 }).dblclick();
  await expect(field).toHaveValue(originalHeading);
  await field.fill('Edit the original project');
  await field.press('Enter');
  await expect(stage.getByRole('heading', { level: 1 })).toHaveText('Edit the original project');

  await stage.getByRole('columnheader', { name: 'File', exact: true }).dblclick();
  await expect(field).toHaveValue('File');
  await field.fill('Filename');
  await field.press('Tab');
  await expect(field).toHaveValue('What to edit');
  await field.fill('Meaning | notes');
  await field.press('Shift+Tab');
  await expect(field).toHaveValue('Filename');
  await field.press('Escape');
  await expect(stage.getByRole('columnheader', { name: 'Meaning | notes' })).toBeVisible();
  const updatedWorkflow = originalWorkflow
    .replace(`# ${originalHeading}`, '# Edit the original project')
    .replace('| File | What to edit |', '| Filename | Meaning \\| notes |');
  expect(await readFile(workflowPath, 'utf8')).toBe(updatedWorkflow);
  expect(await readFile(copyPath, 'utf8')).toBe(originalCopy);

  await selectSlide(fourthId);
  await stage.getByText('A presentation is a folder you can open in Mekurist or in your favorite text editor.').dblclick();
  await expect(field).toHaveValue('A presentation is a folder you can open in Mekurist or in your favorite text editor.');
  await field.fill('This is a separate copy of the deck.');
  await field.press('Enter');
  await expect(stage.getByText('This is a separate copy of the deck.')).toBeVisible();
  expect(await readFile(copyPath, 'utf8')).toBe(originalCopy.replace('A presentation is a folder you can open in Mekurist or in your favorite text editor.', 'This is a separate copy of the deck.'));
  expect(await readFile(workflowPath, 'utf8')).toBe(updatedWorkflow);

  await selectSlide('workflow');
  const heading = stage.getByRole('heading', { level: 1 });
  const table = stage.getByRole('table');
  const paragraph = stage.getByText('A presentation is a folder you can open in Mekurist or in your favorite text editor.');
  const beforeHeading = (await heading.boundingBox())!;
  const beforeTable = (await table.boundingBox())!;
  const beforeParagraph = (await paragraph.boundingBox())!;
  const drag = async (box: { x: number; y: number; width: number; height: number }, dx: number, dy: number) => {
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 6 });
    await page.mouse.up();
  };

  await drag(beforeHeading, 38, -18);
  await expect.poll(async () => (await heading.boundingBox())!.x).toBeGreaterThan(beforeHeading.x + 30);
  await stage.getByRole('columnheader', { name: 'Filename' }).click();
  const tableHandle = stage.getByRole('button', { name: 'Move table' });
  await expect(tableHandle).toBeVisible();
  await drag((await tableHandle.boundingBox())!, 29, 20);
  await expect.poll(async () => (await table.boundingBox())!.x).toBeGreaterThan(beforeTable.x + 24);
  expect((await paragraph.boundingBox())!.y).toBeCloseTo(beforeParagraph.y, 0);

  await expect(page.locator('#save-label')).toHaveText('Saved');
  await expect(heading).toHaveAttribute('data-markdown-placement', 'anchored');
  await expect(table).toHaveAttribute('data-markdown-placement', 'anchored');
  const placed = await readFile(workflowPath, 'utf8');
  expect(placed.match(/<!-- mekurist:object md-block-[a-f0-9]+ -->/g)).toHaveLength(2);
  expect(placed.replace(/<!-- mekurist:object md-block-[a-f0-9]+ -->\n\n/g, '')).toBe(updatedWorkflow);

  await page.reload();
  await selectSlide('workflow');
  await expect.poll(async () => (await heading.boundingBox())!.x).toBeGreaterThan(beforeHeading.x + 30);
  await expect.poll(async () => (await table.boundingBox())!.x).toBeGreaterThan(beforeTable.x + 24);
  await heading.dblclick();
  await expect(field).toHaveValue('Edit the original project');
  await field.fill('Moved and still editable');
  await field.press('Enter');
  await expect(heading).toHaveText('Moved and still editable');
  expect(await readFile(workflowPath, 'utf8')).toBe(placed.replace('Edit the original project', 'Moved and still editable'));

  await workspace.buildAndServe(async (siteUrl) => {
    await page.goto(new URL('present/#workflow', siteUrl).href);
    const slide = page.locator('.presenter-slide.is-active');
    await expect(slide.getByRole('heading', { name: 'Moved and still editable' })).toHaveCSS('position', 'relative');
    await expect(slide.getByRole('table')).toHaveCSS('position', 'relative');
  });
});
