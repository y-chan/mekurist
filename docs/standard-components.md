# Standard components

Mekurist registers these MDX components in every project. Each one takes a literal `id`, which links it to its entry in the slide's layout file (`slides/<id>.layout.json`). The MDX source holds content and props; the layout file holds `position`, `size`, `rotation`, `zIndex` and `style` overrides written by the editor, `crop` for images and `verticalAlign` for text ([Layout file](layout-file.md#vertical-alignment)).

| Component | Purpose | Props |
| --- | --- | --- |
| `Text` | A text block whose children are Markdown and MDX | `as` (HTML element, default `div`) |
| `Image` | An image from `public/assets/`, optionally cropped by the layout's `crop` ([Layout file](layout-file.md#crop)) | `src`, `alt` |
| `Shape` | A rectangle or ellipse | `shape` (`rectangle` or `ellipse`), `fill` |
| `Math` | A LaTeX formula rendered with KaTeX | `tex`, `displayMode` |
| `Line` | A straight line | `head` (default `none`) |
| `Arrow` | A straight line with an arrowhead | `head` (default `end`) |

## Line and Arrow

```mdx
<Line id="divider" />
<Arrow id="flow" head="both" />
```

`Line` and `Arrow` are the same drawing with a different default for `head`: `none`, `start`, `end` or `both`. An unknown value falls back to the default. Give a line an `aria-label` when it carries meaning; otherwise it is hidden from assistive technology.

### Geometry

A line's box spans its length and its stroke area. The line runs horizontally through the vertical center of the box, and `rotation` turns it, in degrees clockwise, around the box center.

```json
{
  "version": 1,
  "objects": {
    "flow": {
      "position": { "x": 400, "y": 348 },
      "size": { "width": 480, "height": 24 },
      "rotation": -30,
      "style": { "color": "#36597d", "--line-width": 4, "--line-style": "dashed" }
    }
  }
}
```

| Field | Meaning |
| --- | --- |
| `size.width` | Length of the line |
| `size.height` | Stroke area: the height of the box that holds the stroke and arrowheads, and the area you can click |
| `rotation` | Angle of the line. `0` points right, `90` down, `-90` up |
| `position` | Top left of the unrotated box |

With `x`, `y`, width `w`, height `h` and angle `θ`, the endpoints are at the box center `(x + w/2, y + h/2)` plus and minus `(w/2) · (cos θ, sin θ)`. The start point is on the minus side.

### Styles

| Style key | Value | Default |
| --- | --- | --- |
| `color` | Stroke and arrowhead color | The text color of the slide |
| `--line-width` | Stroke width in pixels, as a number or a string such as `"2.5px"` | `4` |
| `--line-style` | `solid`, `dashed` or `dotted` | `solid` |

Each arrowhead is a triangle `3 × width + 8` pixels long and wide, centered on the line at its end. Changing the slide size with **Scale content** scales `--line-width` with the other pixel styles.

### Editing

Press L or A, or use the toolbar, to add a horizontal line or arrow in the middle of the slide. Select it to show two endpoint handles: drag one to change the length and angle while the other endpoint stays where it is, and hold Shift to snap the angle to 15° steps. Each drag is one undo step. The **Line** section of the Inspector sets the stroke color, width, dash and arrowheads. A wider stroke grows the box to fit the arrowheads and keeps the line in place.

Color, width and dash are layout overrides like the other Inspector styles. Arrowheads change the rendered markup, so the Inspector writes them as the `head` prop in the MDX source, leaving it out when it matches the component's default. That edit replaces only the attribute's source range; it is refused when `head` is written as an expression or the element spreads props, so change those in the source file.

## Editing API (development server only)

| Request | Body | Result |
| --- | --- | --- |
| `POST /api/objects` | `{ id, revision, kind, layout? }` with `kind` one of `text`, `rectangle`, `ellipse`, `image`, `line`, `arrow` | `{ project, objectId }`. Status 400 for any other kind. |
| `PUT /api/object-attributes` | `{ id, revision, objectId, name, value }` | The project. Sets the literal attribute `name` on the MDX element with that object ID to the string `value`, or removes it when `value` is `null`. |

`PUT /api/object-attributes` changes literal string attributes only. It refuses the attributes `id`, `data-object-id`, `key`, `ref`, `style`, `children`, `dangerouslySetInnerHTML` and event handlers such as `onClick`, values that contain `"`, `&` or line breaks, attributes written as expressions, and elements that spread props. A request with an outdated revision fails with status 409.
