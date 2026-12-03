# Presentation project

This project is a slide deck made with [Mekurist](https://www.npmjs.com/package/mekurist). The Markdown and MDX here are slides, not documents: every edit should make a slide that reads at a glance on a screen.

## Commands

- `pnpm dev` starts the editor on the Vite development server. It runs in the foreground; when an agent starts it, run it as a background process and stop it when the work is done.
- `pnpm build` writes only the presentation to `dist/`; `pnpm preview` serves it for a check.

The editor follows changes made to the files on disk, so you can edit the source while it is open.

## Files

| File | Contents |
| --- | --- |
| `presentation.mdx` | Frontmatter (title, size, theme, master) and every slide |
| `slides/<slide-id>.layout.json` | Position, size, rotation, stacking and style of objects on one slide |
| `public/assets/` | Images and other assets; refer to them as `./assets/...` |
| `mekurist.config.ts` | React components registered as plugins for use in MDX |

## Writing slides

Each top-level `#` heading starts a slide; everything up to the next `#` belongs to it. Use `##` and lower headings inside a slide. Write content as Markdown (lists, tables, emphasis, code, `$inline$` and `$$` display math) or as MDX components.

Write like a slide, not like prose:

- Lead with bullet points; one idea per bullet.
- Keep a slide to about three to five bullets. Split a crowded slide into two.
- Keep bullets short enough to fit on one line.
- In Japanese, end bullets with nouns (体言止め) and drop です/ます: `表示速度が3倍に向上`, not `表示速度が3倍に向上しました。`
- In English, use short, plain phrases instead of full sentences: `3x faster rendering`, not `The rendering has become three times faster.`
- Leave out trailing periods in bullets, filler words and repeated context. The speaker supplies the detail.
- Put the takeaway in the heading so the slide still makes sense without the speaker.

## Slide settings and transitions

An MDX comment immediately before a slide's heading holds its settings. The editor adds `id` the first time it saves a slide; keep the comment with its heading when you move slides.

```mdx
{/* mekurist:slide id="results" transition="magic-move" layout="two-column" section="Results" */}

# Results
```

| Attribute | Values |
| --- | --- |
| `transition` | `none` (default), `fade`, `magic-move`, `text-only`. The later slide of a pair sets the transition; going back plays it in reverse. |
| `layout` | `default`, `title`, `section`, `two-column`, `image`, `blank` |
| `section` | Section name, inherited by later slides |
| `background` | CSS color for this slide |
| `hide` / `show` | Master elements, comma separated: `header`, `footer`, `pageNumber`, `logo` |
| `skip` | `"true"` leaves the slide out of the presentation |

Magic Move matches objects with the same `id` on neighboring slides, and also text that appears on both slides. Reuse an object ID on the next slide to animate it; keep IDs unique within a slide.

The frontmatter sets the theme and master for every slide:

```yaml
---
title: My presentation
width: 1280
height: 720
theme:
  preset: paper        # default, dark or paper
  accent: "#b45309"
master:
  footer: "{author}"
  pageNumber: "{page} / {total}"
  author: Your Name
---
```

## Components and layout

Use these MDX components for objects you place freely on the slide. Each needs a literal `id` that is unique on its slide:

```mdx
<Text id="caption">Short caption</Text>
<Image id="photo" src="./assets/images/photo.webp" alt="What the photo shows" />
<Shape id="box" shape="ellipse" fill="#dce8f5" />
<Math id="ratio" tex="\frac{1}{2}" />
<Line id="divider" />
<Arrow id="flow" head="both" />
```

Positions live in the slide's layout file, keyed by object ID, so the MDX stays free of coordinates. Coordinates are canvas pixels from the top left, using the `width` and `height` in the frontmatter:

```json
{
  "version": 1,
  "objects": {
    "caption": {
      "position": { "x": 120, "y": 600 },
      "size": { "width": 640, "height": 60 },
      "style": { "color": "#536371", "fontSize": 28 }
    }
  }
}
```

`style` takes camel-cased CSS properties; numbers are pixels except for unitless properties such as `opacity` and `fontWeight`. A `style={{ ... }}` prop on a component also works, but the layout file wins where both set the same property. Markdown blocks stay in document flow; their layout `position` is an offset from that place.

Keep the `mekurist:object` comments the editor adds above moved Markdown blocks; they link the block to its layout entry.

## Plugins

Register React components in `mekurist.config.ts` with `defineConfig({ plugins: [...] })` from `mekurist/sdk`, then use them in MDX. Restart `pnpm dev` after changing plugin code. Shared `import` statements before the first slide are not supported, so register reusable components there instead.
