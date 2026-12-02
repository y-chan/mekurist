# Slide size

Every slide of a presentation shares one logical canvas. Its size is `width` × `height` pixels, with the origin at the top left. Positions, sizes and pixel styles in `slides/<id>.layout.json` use these coordinates. The editor and the presenter scale the whole canvas to the screen, so the logical size sets the aspect ratio and the coordinate range, not the physical size.

| Format | Where the size is stored | Default |
| --- | --- | --- |
| `presentation.json` | `width` and `height` | required |
| `presentation.mdx` | `width` and `height` in the frontmatter | 1920 × 1080 |

## Changing the size in the editor

With nothing selected, the Inspector's **Presentation** section shows the current size and offers these presets:

| Preset | Size |
| --- | --- |
| 16:9 | 1920 × 1080 |
| 4:3 | 1440 × 1080 |
| 16:10 | 1920 × 1200 |
| Custom | Any whole numbers from 320 to 7680 |

Choose what happens to objects that are already placed, then choose **Apply size**. One undo step puts back the size, the theme and every layout file exactly as they were.

## Conversion policies

Markdown and MDX content without a `position` is laid out in document flow and re-flows in the new canvas by itself. Objects with a `position` have absolute coordinates, so a size change has to convert them. The policy decides how.

### Scale content (`scale`, the default)

Everything is scaled uniformly by `s = min(newWidth / oldWidth, newHeight / oldHeight)`, so nothing is stretched and the content fits in the new canvas.

| Value | Conversion |
| --- | --- |
| Free object `position` | `x' = x·s + (newWidth − oldWidth·s) / 2`, `y' = y·s + (newHeight − oldHeight·s) / 2`: the scaled content is centered |
| Markdown block `position` | `x' = x·s`, `y' = y·s`: an offset from the block's place in document flow, so it is scaled but not centered |
| `size` | `width·s`, `height·s` |
| `style` lengths | Scaled; see below |
| `rotation`, `zIndex`, `crop`, `group`, `locked` | Unchanged; `crop` is a fraction of the image, so the scaled box shows the same region |
| Theme `fontSize` | `fontSize·s`, kept within 8–200. When the theme does not set it, the preset's size (28 px for every built-in preset) is scaled and written to the theme. Flow text follows this size, so it keeps its proportion. |

Markdown blocks are the layout entries with `md-block-` IDs, which the editor creates when a top-level Markdown block is first moved. All other entries are treated as free objects.

Style values are scaled for these properties: `fontSize`, `letterSpacing`, `wordSpacing`, `textIndent`, `border`, `borderTop`, `borderRight`, `borderBottom`, `borderLeft`, the `border…Width` and `border…Radius` properties, `outline`, `outlineWidth`, `outlineOffset`, `padding…`, `margin…`, `gap`, `rowGap`, `columnGap`, `boxShadow`, `textShadow`, `minWidth`, `maxWidth`, `minHeight`, `maxHeight`, `textDecorationThickness`, `textUnderlineOffset`, `strokeWidth` and `--line-width` (the stroke of a Line or Arrow). A number is a pixel value and is multiplied by `s`. In a string, each `<number>px` is multiplied and everything else stays, so `-0.035em`, `5%`, colors and keywords are unchanged. `lineHeight` is scaled only when it is a `px` string, because a plain number is a multiple of the font size. Unitless values such as `fontWeight` and `opacity` are never changed.

Coordinates and sizes are rounded to whole pixels, halves upward, and sizes are at least 1. Style lengths and the theme font size are rounded to two decimal places. When `s` is 1, for example from 1920 × 1080 to 1920 × 1200, free objects are only moved to the center and the theme is not changed.

The slide padding of the built-in layouts (`src/styles/slides.css`) is a fixed pixel value and does not scale.

### Keep positions (`keep`)

Coordinates, sizes, styles and the theme stay as they are. Objects keep their distance from the top left corner, so they can end up outside a smaller canvas or leave empty space in a larger one. Layout files are not rewritten.

## Editing API (development server only)

| Request | Body | Result |
| --- | --- | --- |
| `PUT /api/canvas` | `{ settingsRevision, width, height, policy? }` | `{ project, before, after }`. `policy` is `scale` (default) or `keep`. |
| `PUT /api/canvas` | `{ expect, restore }` | `{ project, snapshot }`. Puts back the files of `restore` if the current files match the snapshot revision `expect`. |

`before`, `after` and `snapshot` are snapshots of every file a size change can touch:

```json
{
  "revision": "sha256:…",
  "format": "split",
  "settings": "{\n  \"version\": 1,\n  …",
  "layouts": { "intro": "{\n  \"version\": 1,\n  …", "plain": null }
}
```

`settings` is the whole `presentation.json`, or for `presentation.mdx` the frontmatter block with one line break after it (empty without frontmatter). The rest of `presentation.mdx` is not part of the snapshot, so slide text edited after a size change is kept by its undo. `layouts` holds the text of each slide's layout file, or `null` when the slide has none. The editor undoes a size change by sending `{ expect: after.revision, restore: before }` and redoes it with `{ expect: before.revision, restore: after }`. A restore may only change `width`, `height` and `theme` in the settings file, and the slides must be the same.

An outdated `settingsRevision` or `expect` fails with status 409 and nothing is written. A size outside 320–7680 or a fractional size fails with status 422. Each slide's `revision` covers the canvas size, so every slide revision changes with the size.

### Consistency

A size change writes several files. The project store holds its mutation lock for the whole change, so other edits through the store wait. The layout files are written first and the settings file last. Each file is replaced atomically, after checking that it and the settings file still have the bytes that were read. This is not one transaction: a reader can see new layouts with the old size for a moment. When a later write fails, the files already written are put back if they still hold what the change wrote.
