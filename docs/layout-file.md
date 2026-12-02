# Layout file

A slide's geometry and style overrides live in `slides/<id>.layout.json`, next to the slide source. The file is optional, applies to both project formats, and is keyed by object ID, so the Markdown or MDX source stays free of coordinates. The editor writes it; people and tools can edit it by hand.

```json
{
  "version": 1,
  "objects": {
    "caption": {
      "position": { "x": 120, "y": 880 },
      "size": { "width": 640, "height": 60 },
      "verticalAlign": "middle",
      "style": { "color": "#536371", "fontSize": 28 },
      "group": "group-1"
    },
    "logo": {
      "position": { "x": 120, "y": 760 },
      "size": { "width": 96, "height": 96 },
      "zIndex": 2,
      "group": "group-1",
      "locked": true
    }
  }
}
```

## Fields

| Field | Value | Meaning |
| --- | --- | --- |
| `position` | `{ "x": number, "y": number }` | Top left corner in canvas pixels. For Markdown blocks (`md-block-…` IDs), an offset from the block's place in document flow. |
| `size` | `{ "width": number, "height": number }` | Positive width and height in canvas pixels. |
| `rotation` | number | Clockwise rotation in degrees. |
| `zIndex` | number | Stacking order. |
| `crop` | `{ "x": number, "y": number, "width": number, "height": number }` | Visible region of an `Image`, as fractions of the image's natural width and height. See [Crop](#crop). |
| `verticalAlign` | `"top"`, `"middle"` or `"bottom"` | Where the object's content sits inside its box. See [Vertical alignment](#vertical-alignment). |
| `style` | object | Camel-cased CSS properties, for example `fontSize` or `borderRadius`. Numbers are pixels except for unitless properties such as `opacity` and `fontWeight`. |
| `group` | string | Group ID, made of 1–64 letters, digits and hyphens, for example `group-1`. Every object with the same value is a member of that group. |
| `locked` | `true` | The object cannot be moved, resized or deleted in the editor. `false` is accepted and dropped, so the file only ever contains `true`. |

Coordinates refer to the project canvas; see [Slide size](slide-size.md). Every field is optional. The project store reports an error for a file with another version, a field of the wrong type or a group ID with other characters, and it refuses to save such a layout.

The editor writes objects sorted by ID and each object's fields in the order of the table, with `crop` keys in the order `x`, `y`, `width`, `height` and `style` keys sorted, so a change shows up as a small diff.

## Crop

`crop` hides part of a standard `Image` component. It is the rectangle of the image that stays visible, measured in fractions of the image's natural size: `x` and `y` are its top left corner, `width` and `height` its size. The values must satisfy `0 ≤ x`, `0 ≤ y`, `0 < width`, `0 < height`, `x + width ≤ 1` and `y + height ≤ 1`. The editor writes four decimal places.

```json
"paper": {
  "position": { "x": 730, "y": 58 },
  "size": { "width": 477, "height": 632 },
  "crop": { "x": 0.25, "y": 0.2792, "width": 0.5, "height": 0.4416 }
}
```

The region is scaled to fill the object's box (`size`) exactly:

- A crop needs a `size`. Without one, the renderer ignores it and shows the whole image.
- Resizing the box shows the same region at the new size. When the box and the region have different aspect ratios, for example after a Shift-resize, the region is stretched like an uncropped image would be; `objectFit` does not apply to a cropped image.
- Fractions do not depend on the slide's pixel size, so changing the slide size scales the box and leaves `crop` unchanged.
- `{ "x": 0, "y": 0, "width": 1, "height": 1 }` is valid and shows the whole image stretched to the box. The editor removes `crop` instead of writing it.

Fractions were chosen over a zoom factor and a focal point because they name the visible pixels directly, need no natural image size to render, and stay correct when the box or the slide is resized.

### Rendering

Without a crop, `Image` renders an `<img>` as before. With one, it renders a frame element that carries the object ID, the layout geometry and styles, and `view-transition-name`, and clips the `<img>` inside it. The crop is passed as CSS custom properties, so the same markup works in the editor, thumbnails and the static presenter in every browser:

```html
<span data-object-id="paper" data-mekurist-component="Image"
  style="display:inline-block;…layout styles…;overflow:hidden;--mekurist-crop-x:0.25;--mekurist-crop-y:0.2792;--mekurist-crop-width:0.5;--mekurist-crop-height:0.4416">
  <img src="…" alt="…" style="display:block;max-width:none;max-height:none;width:calc(100% / var(--mekurist-crop-width));height:calc(100% / var(--mekurist-crop-height));transform:translate(calc(var(--mekurist-crop-x) * -100%), calc(var(--mekurist-crop-y) * -100%));object-fit:fill">
</span>
```

The image is `1 / width` times as wide as the frame and `1 / height` times as tall, and is shifted by `x` and `y` of its own size. `alt`, `src` and the other image attributes stay on the `<img>`; `className` and other attributes move to the frame. Magic Move animates the frame like any other object. A plugin component can receive the crop too: register it with `crop: true` and it gets the layout's region as a `crop` prop (see `packages/sdk/crop.ts`).

### Editing

Double-click a selected image, press Enter, or choose **Crop** in the Inspector or the right-click menu. The frame stays where it is and the whole image appears dimmed around it. Drag the image or press the arrow keys (Shift for 10 px) to move it inside the frame, and use the **Zoom** slider below the slide to scale it from 100 % (the image just covers the frame) to 800 %. The image always covers the frame and is never distorted while cropping. Press Enter, choose **Done**, double-click the image or click outside it to apply; press Esc or choose **Cancel** to leave the layout unchanged. Applying a crop is one undo step and adds a `size` when the object has none.

**Reset crop** removes the `crop` field and grows the box around the whole image, so the image stays where it was on the slide. Locked images cannot be cropped or reset.

## Vertical alignment

`verticalAlign` places the content of a text box at the top, middle or bottom of its box, like the vertical anchor of a text box in a slide app. It pairs with the horizontal `textAlign` style.

```json
"summary": {
  "position": { "x": 73, "y": 445 },
  "size": { "width": 488, "height": 240 },
  "verticalAlign": "bottom",
  "style": { "fontSize": 30, "textAlign": "center" }
}
```

- `top` is the default. It is accepted and dropped, so the file only contains `middle` or `bottom`; any other value is an error.
- The box needs a height larger than its text, normally from `size`. Text that is taller than the box starts at the top, as with `top`, so it is never pushed above the box.
- The editor offers it for `Text`, plugin components with editable text and placed Markdown blocks. The renderer applies it to any object, where it only has a visible effect on block content. Changing the slide size keeps it.

### Rendering

The renderer turns the field into the CSS property `align-content` (`center` for `middle`, `end` for `bottom`) on the element that carries the object ID, after the layout styles, so it wins over an `alignContent` style. Nothing else changes: the element has no wrapper, its children (text, `<strong>`, `<em>`, `<br />` and MDX expressions) keep flowing inline, and the element keeps its geometry and `view-transition-name`, so Magic Move works as before. Objects without the field render exactly as before.

```html
<div data-object-id="summary" data-mekurist-component="Text"
  style="font-size:30px;text-align:center;position:absolute;…;align-content:end;view-transition-name:…">
  Slides made from <strong>Markdown</strong>, components, and a little room to move.
</div>
```

A flex or grid container would make each inline child its own item and break the text into pieces. `align-content` on a block container aligns the content as a whole and is supported by Chromium 123, Firefox 125 and Safari 17.4 or later; older browsers show the text at the top. The editor, thumbnails and the static presenter use the same markup.

### Editing

Select a text object and choose **Align to top**, **Align to middle** or **Align to bottom** next to the text alignment buttons in the Inspector. With several objects selected, the change applies to every selected text object and is one undo step. While a text is edited in place, the editing field covers the box and keeps the text at the same height: a rich-text field uses `align-content` as well, and a plain-text field (a `<textarea>`, which ignores `align-content`) puts the free space above the text as padding. When the edited text grows taller than the box, the field grows downwards.

## Groups

A group is the set of objects on one slide that share a `group` value. Groups are flat: an object is in at most one group, and nested groups are not supported. A group needs at least two members; a lone object with a `group` value behaves like an ungrouped object.

In the editor:

- Select two or more objects and choose **Group** (⌘G) from the right-click menu or the Inspector. The members get the first free ID of the form `group-<n>`. Objects that were already in a group move to the new one, and a group left with a single member is dissolved.
- Clicking a member selects the whole group, shown with a dashed frame. Dragging, arrow keys, alignment, styles and Delete apply to every member. Shift-click, ⌘-click, a marquee and ⌘A add or remove whole groups.
- Double-click or ⌥-click a member to select it alone. This enters the group: further clicks select single members until you click outside the group or press Esc. A text member needs a second double-click to edit its text. Choosing an object in the object list also selects it alone.
- **Ungroup** (⇧⌘G) removes the `group` field from every member of each group that has a selected member. The members stay selected.
- Copy, cut, paste and duplicate act on the whole selection; see [Copy and paste](#copy-and-paste) for how groups are pasted. Deleting members removes their entries; when one member is left, its `group` field is removed as well.

## Locks

`"locked": true` protects an object's place and existence in the editor:

- Clicks and drags on the canvas pass through a locked object: they start a marquee instead of selecting it. Marquee selection and ⌘A skip it.
- It cannot be moved, resized, nudged, aligned, distributed, cut or deleted. When a group is moved, its locked members stay where they are; Delete removes only the unlocked objects of a selection.
- Select it from the object list, where it shows a lock icon, or right-click it on the canvas. The selection frame shows a lock, the position and size fields are read-only, and **Unlock** (⇧⌘L) is offered in the right-click menu and the Inspector. Its text and styles can still be edited.
- **Lock** (⌘L) locks every selected object.

## Copy and paste

Copy (⌘C), cut (⌘X), paste (⌘V) and **Duplicate** in the right-click menu act on every selected object. A paste writes the slide source and the layout file once, so it is one undo step, and the pasted objects are selected afterwards.

- **Source.** Each copied JSX object or Markdown block is appended after the slide's content, in the order the originals have in their source, separated by blank lines. An object inside another selected object is copied as part of the outer one. A Markdown block is pasted in document flow and gets no layout entry. Pasting into a `.md` slide converts it to `.mdx`, as adding an object does.
- **IDs.** A pasted object keeps its ID when the target slide does not use it yet; otherwise it gets the first free numbered ID, such as `summary-2`. IDs are also unique within one paste.
- **Layout.** Each pasted object gets the copied object's `position`, `size`, `rotation`, `zIndex`, `crop` and `style`. On the slide the objects were copied from, every copy moves by 1/64 of the slide width right and down, so the copies keep their relative positions; the next paste moves them again.
- **Groups.** When the copied objects include every member of a group, the copies form a new group with the first free ID of the form `group-<n>` on the target slide. Members of a group that was copied only in part, for example one member selected inside an entered group, paste ungrouped.
- **Locks.** `locked` is not pasted: copies can be moved and deleted. Cut copies and removes only the unlocked objects of the selection; locked objects stay where they are.
- **Cut** is a copy followed by a delete. Copying does not change the slide, so a cut is one undo step.

The system clipboard receives the copied source with a blank line between objects, for use in a text editor. Pasting text copied outside the editor does not create objects; pasting an image file adds an image. One copy or paste handles at most 200 objects and 1,000,000 characters of source.

The development server exposes the same operations:

| Request | Result |
| --- | --- |
| `GET /api/objects?id=<slide>&objectIds=<a>&objectIds=<b>…` | `{ objects: [{ objectId, snippet, layout? }] }` in source order. `layout` has no `group` when the group was copied only in part. |
| `POST /api/objects` with `{ id, revision, objects: [{ snippet, layout? }] }` | `{ project, objectIds }`, the new IDs in source order. Each snippet is Markdown without object IDs or one JSX element with a literal ID. A paste with an invalid object writes nothing. |

## What groups and locks do not change

Both fields only affect editing. The renderer ignores them, so the presenter, the static build and Magic Move look and behave the same whether objects are grouped or locked. Grouping, ungrouping, locking and unlocking each count as one undo step, and changing the slide size or duplicating a slide keeps both fields.
