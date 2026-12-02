# Layout file

A slide's geometry and style overrides live in `slides/<id>.layout.json`, next to the slide source. The file is optional, applies to both project formats, and is keyed by object ID, so the Markdown or MDX source stays free of coordinates. The editor writes it; people and tools can edit it by hand.

```json
{
  "version": 1,
  "objects": {
    "caption": {
      "position": { "x": 120, "y": 880 },
      "size": { "width": 640, "height": 60 },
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
| `style` | object | Camel-cased CSS properties, for example `fontSize` or `borderRadius`. Numbers are pixels except for unitless properties such as `opacity` and `fontWeight`. |
| `group` | string | Group ID, made of 1–64 letters, digits and hyphens, for example `group-1`. Every object with the same value is a member of that group. |
| `locked` | `true` | The object cannot be moved, resized or deleted in the editor. `false` is accepted and dropped, so the file only ever contains `true`. |

Coordinates refer to the project canvas; see [Slide size](slide-size.md). Every field is optional. The project store reports an error for a file with another version, a field of the wrong type or a group ID with other characters, and it refuses to save such a layout.

The editor writes objects sorted by ID and each object's fields in the order of the table, with `style` keys sorted, so a change shows up as a small diff.

## Groups

A group is the set of objects on one slide that share a `group` value. Groups are flat: an object is in at most one group, and nested groups are not supported. A group needs at least two members; a lone object with a `group` value behaves like an ungrouped object.

In the editor:

- Select two or more objects and choose **Group** (⌘G) from the right-click menu or the Inspector. The members get the first free ID of the form `group-<n>`. Objects that were already in a group move to the new one, and a group left with a single member is dissolved.
- Clicking a member selects the whole group, shown with a dashed frame. Dragging, arrow keys, alignment, styles and Delete apply to every member. Shift-click, ⌘-click, a marquee and ⌘A add or remove whole groups.
- Double-click or ⌥-click a member to select it alone. This enters the group: further clicks select single members until you click outside the group or press Esc. A text member needs a second double-click to edit its text. Choosing an object in the object list also selects it alone.
- **Ungroup** (⇧⌘G) removes the `group` field from every member of each group that has a selected member. The members stay selected.
- Copy works on the primary selected object only. A pasted object does not join the copied object's group, and it is not locked. Deleting members removes their entries; when one member is left, its `group` field is removed as well.

## Locks

`"locked": true` protects an object's place and existence in the editor:

- Clicks and drags on the canvas pass through a locked object: they start a marquee instead of selecting it. Marquee selection and ⌘A skip it.
- It cannot be moved, resized, nudged, aligned, distributed, cut or deleted. When a group is moved, its locked members stay where they are; Delete removes only the unlocked objects of a selection.
- Select it from the object list, where it shows a lock icon, or right-click it on the canvas. The selection frame shows a lock, the position and size fields are read-only, and **Unlock** (⇧⌘L) is offered in the right-click menu and the Inspector. Its text and styles can still be edited.
- **Lock** (⌘L) locks every selected object.

## What groups and locks do not change

Both fields only affect editing. The renderer ignores them, so the presenter, the static build and Magic Move look and behave the same whether objects are grouped or locked. Grouping, ungrouping, locking and unlocking each count as one undo step, and changing the slide size or duplicating a slide keeps both fields.
