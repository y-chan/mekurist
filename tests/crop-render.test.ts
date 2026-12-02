import { describe, expect, it } from 'vitest';
import { renderSlide } from '../packages/renderer/index';

const project = { width: 1280, height: 720 };
const source = '<Image id="photo" src="../assets/images/deck.webp" alt="Paper" className="hero" />';
const crop = { x: 0.25, y: 0.1, width: 0.5, height: 0.4 };

function objectTag(html: string) {
  return /<[a-z]+ [^>]*data-object-id="photo"[^>]*>/.exec(html)?.[0] ?? '';
}

describe('cropped images', () => {
  it('renders a plain img without a crop', async () => {
    const html = await renderSlide(project, {
      id: 'plain', source, layout: { objects: { photo: { position: { x: 10, y: 20 }, size: { width: 300, height: 200 } } } },
    });
    expect(objectTag(html)).toMatch(/^<img /);
    expect(html).not.toContain('--mekurist-crop');
  });

  it('wraps a cropped image in a frame that carries the ID, the layout and the crop', async () => {
    const html = await renderSlide(project, {
      id: 'cropped',
      source,
      layout: {
        objects: {
          photo: {
            position: { x: 10, y: 20 }, size: { width: 300, height: 200 }, rotation: 5, crop,
            style: { borderRadius: 18, objectFit: 'cover', overflow: 'visible' },
          },
        },
      },
    }, '/deck/');
    const frame = objectTag(html);
    expect(frame).toMatch(/^<span class="hero" data-object-id="photo" /);
    expect(frame).toContain('data-mekurist-component="Image"');
    const style = /style="([^"]*)"/.exec(frame)![1];
    expect(style).toMatch(/^display:inline-block;/);
    expect(style).toContain('position:absolute;left:10px;top:20px;width:300px;height:200px;transform:rotate(5deg)');
    expect(style).toContain('border-radius:18px');
    expect(style).toContain('view-transition-name:mkobj-');
    // The frame clips the image even when the layout sets another overflow.
    expect(style).toContain('overflow:hidden');
    expect(style).not.toContain('overflow:visible');
    expect(style).toMatch(/--mekurist-crop-x:0\.25;--mekurist-crop-y:0\.1;--mekurist-crop-width:0\.5;--mekurist-crop-height:0\.4$/);
    // The img keeps its own attributes and is sized and shifted by the crop.
    const image = /<span [^>]*data-object-id="photo"[^>]*><img ([^>]*)\/><\/span>/.exec(html)?.[1] ?? '';
    expect(image).toContain('src="/deck/assets/images/deck.webp"');
    expect(image).toContain('alt="Paper"');
    expect(image).not.toContain('data-object-id');
    expect(image).toContain('width:calc(100% / var(--mekurist-crop-width))');
    expect(image).toContain('height:calc(100% / var(--mekurist-crop-height))');
    expect(image).toContain('transform:translate(calc(var(--mekurist-crop-x) * -100%), calc(var(--mekurist-crop-y) * -100%))');
    expect(image).toContain('object-fit:fill');
    expect(image).toContain('max-width:none');
  });

  it('ignores a crop without a size and a crop prop in the source', async () => {
    const withoutSize = await renderSlide(project, {
      id: 'no-size', source, layout: { objects: { photo: { position: { x: 0, y: 0 }, crop } } },
    });
    expect(objectTag(withoutSize)).toMatch(/^<img /);
    const fromSource = await renderSlide(project, {
      id: 'prop', source: '<Image id="photo" src="a.png" alt="" crop={{ x: 0, y: 0, width: 0.5, height: 0.5 }} />',
    });
    expect(objectTag(fromSource)).toMatch(/^<img /);
    expect(fromSource).not.toContain('crop');
  });
});
