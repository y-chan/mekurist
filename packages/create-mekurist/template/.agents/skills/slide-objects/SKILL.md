---
name: slide-objects
description: Place text boxes, images, shapes, math, lines and arrows freely on a slide, and set their position, size, rotation, stacking and CSS style in slides/<slide-id>.layout.json. Use when a slide needs something outside the normal Markdown flow, or when moving, resizing or styling objects.
---

# Slide objects

## Components

Write these in a slide's MDX. Each needs a literal `id`, unique on its slide, that links it to its layout entry.

```mdx
<Text id="caption">Short caption</Text>
<Image id="photo" src="./assets/images/photo.webp" alt="What the photo shows" />
<Shape id="box" shape="ellipse" fill="#dce8f5" />
<Math id="ratio" tex="\frac{1}{2}" />
<Line id="divider" />
<Arrow id="flow" head="both" />
```

| Component | Props |
| --- | --- |
| `Text` | Children are inline Markdown; `<br />` for line breaks. No lists inside. |
| `Image` | `src` (a file under `public/`, written as `./assets/...`), `alt` |
| `Shape` | `shape`: `rectangle` (default) or `ellipse`; `fill` |
| `Math` | `tex`, `displayMode` |
| `Line`, `Arrow` | `head`: `none`, `start`, `end` or `both` (Line defaults to `none`, Arrow to `end`) |

Inline math also works in Markdown as `$...$`, and display math between two `$$` lines.

## Layout file

Position and style live in `slides/<slide-id>.layout.json`, keyed by object ID, so the MDX holds no coordinates. `<slide-id>` is the `id` in the slide's `mekurist:slide` comment; a slide without one uses an ID made from its heading, such as `my-presentation`. Add the comment with an `id` before creating a layout file by hand. Coordinates are canvas pixels from the top left of a slide `width` × `height` from the frontmatter.

```json
{
  "version": 1,
  "objects": {
    "caption": {
      "position": { "x": 120, "y": 600 },
      "size": { "width": 640, "height": 60 },
      "rotation": 0,
      "zIndex": 2,
      "style": { "color": "#536371", "fontSize": 28 }
    }
  }
}
```

- Every field is optional. An object without `position` stays in document flow.
- `style` takes camel-cased CSS properties. Numbers are pixels, except unitless properties such as `opacity` and `fontWeight`.
- A `style={{ ... }}` prop in MDX also works, but the layout file wins where both set the same property.
- Lines: `size.width` is the length, `rotation` the angle in degrees (`0` points right, `90` down), and `style` takes `color`, `--line-width` and `--line-style` (`solid`, `dashed`, `dotted`).
- Images: `crop` is the visible region as fractions of the image, `{ "x": 0.25, "y": 0.2, "width": 0.5, "height": 0.5 }`, and needs a `size`.
- `group` (shared ID such as `group-1`) and `locked: true` affect editing only.
- Markdown blocks can have a layout entry too; their `position` is an offset from their place in the flow. Keep the `mekurist:object` comment the editor puts above such a block.
