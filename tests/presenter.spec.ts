import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './fixture';

test('plays Magic Move in both directions from the keyboard, controls, and history', async ({ page, workspace }) => {
  await workspace.buildAndServe(async (siteUrl) => {
    await page.addInitScript(() => {
      const startTransition = document.startViewTransition.bind(document);
      document.startViewTransition = (update) => {
        const transition = startTransition(update);
        void transition.ready.then(() => {
          const active = document.querySelector<HTMLElement>('.presenter-slide.is-active');
          document.documentElement.dataset.transitionedTo = active?.dataset.slideId;
        }, () => {
          document.documentElement.dataset.transitionedTo = 'skipped';
        });
        return transition;
      };
    });

    await page.goto(new URL('present/', siteUrl).href);
    const activeSlide = page.locator('.presenter-slide.is-active');
    const expectTransitionTo = async (slideId: string) => {
      await expect(activeSlide).toHaveAttribute('data-slide-id', slideId);
      await expect(page.locator('html')).toHaveAttribute('data-transitioned-to', slideId);
    };

    await expect(activeSlide).toHaveAttribute('data-slide-id', 'introduction');
    await page.keyboard.press('ArrowRight');
    await expectTransitionTo('turn-the-page');
    await page.keyboard.press('ArrowLeft');
    await expectTransitionTo('introduction');

    await page.getByRole('button', { name: 'Next slide' }).click();
    await expectTransitionTo('turn-the-page');
    await page.getByRole('button', { name: 'Previous slide' }).click();
    await expectTransitionTo('introduction');

    await page.reload();
    await page.goto(new URL('present/', siteUrl).href);
    await page.getByRole('button', { name: 'Next slide' }).click();
    await expectTransitionTo('turn-the-page');
    await page.goBack();
    await expect(page).toHaveURL(new URL('present/', siteUrl).href);
    await expectTransitionTo('introduction');
    await page.goForward();
    await expectTransitionTo('turn-the-page');
  });
});

test('moves shared text by characters and jumps without a transition', async ({ page, workspace }) => {
  const manifestPath = path.join(workspace.root, 'presentation.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { slides: Array<Record<string, string>> };
  manifest.slides.push(
    { id: 'equation-in-text', title: 'Equation in text', transition: 'fade' },
    { id: 'equation-alone', title: 'Equation alone', transition: 'text-only' },
  );
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  await writeFile(path.join(workspace.root, 'slides', 'equation-in-text.md'),
    '# Product rule\n\n**Try it.** Select a photo, drag it, then save. $ab = 0$\n');
  await writeFile(path.join(workspace.root, 'slides', 'equation-alone.md'), '# Product rule\n\n$ab = 0$\n');

  await workspace.buildAndServe(async (siteUrl) => {
    await page.addInitScript(() => {
      const startTransition = document.startViewTransition.bind(document);
      const calls: Array<Array<{ slide: string; text: string; name: string }>> = [];
      (window as unknown as { transitionCalls: typeof calls }).transitionCalls = calls;
      document.startViewTransition = (update) => {
        calls.push(Array.from(document.querySelectorAll<HTMLElement>('[data-mekurist-morph]'), (span) => ({
          slide: span.closest<HTMLElement>('.presenter-slide')!.dataset.slideId!,
          text: span.textContent ?? '',
          name: span.style.getPropertyValue('view-transition-name'),
        })));
        return startTransition(update);
      };
    });
    const calls = () => page.evaluate(() => (window as unknown as { transitionCalls: Array<Array<{ slide: string; text: string; name: string }>> }).transitionCalls);

    await page.goto(new URL('present/#equation-in-text', siteUrl).href);
    const activeSlide = page.locator('.presenter-slide.is-active');
    await expect(activeSlide).toHaveAttribute('data-slide-id', 'equation-in-text');
    const original = await activeSlide.evaluate((slide) => slide.innerHTML);
    await page.keyboard.press('ArrowRight');
    await expect(activeSlide).toHaveAttribute('data-slide-id', 'equation-alone');

    const [spans] = await calls();
    const nameOf = (slide: string, text: string) => spans!.find((span) => span.slide === slide && span.text === text)?.name;
    for (const text of ['Product rule', 'ab', '=', '0']) {
      expect(nameOf('equation-in-text', text)).toBeTruthy();
      expect(nameOf('equation-alone', text)).toBe(nameOf('equation-in-text', text));
    }
    // Text that only the earlier slide has fades out on its own.
    expect(spans!.some((span) => span.slide === 'equation-in-text' && span.text.startsWith('Select a photo'))).toBe(true);
    await expect(page.locator('[data-mekurist-morph]')).toHaveCount(0);
    await expect(page.locator('html')).not.toHaveAttribute('data-transition-direction');

    await page.keyboard.press('ArrowLeft');
    await expect(activeSlide).toHaveAttribute('data-slide-id', 'equation-in-text');
    await expect(page.locator('[data-mekurist-morph]')).toHaveCount(0);
    expect(await activeSlide.evaluate((slide) => slide.innerHTML)).toBe(original);

    const before = (await calls()).length;
    await page.keyboard.press('Home');
    await expect(activeSlide).toHaveAttribute('data-slide-id', 'introduction');
    await page.keyboard.press('End');
    await expect(activeSlide).toHaveAttribute('data-slide-id', 'equation-alone');
    expect((await calls()).length).toBe(before);
  });
});
