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
