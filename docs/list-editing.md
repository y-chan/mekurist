# List editing

Bulleted and numbered lists are ordinary Markdown lists in the slide source. The editor never stores a list anywhere else: every GUI action rewrites the list's own lines in the `.md`, `.mdx` or `presentation.mdx` source and leaves every other byte of the file unchanged, including comments, MDX expressions, line endings (LF or CRLF) and a byte order mark.

```md
- Plain bullets
  - Nested under the item above
- **Inline Markdown** works as in paragraphs

1. Numbered
2. Lists
```

## What can be edited

| Content | Behavior |
| --- | --- |
| A list that is a top-level block of the slide | Edited as a whole on the canvas; converted with the List buttons and the right-click menu. |
| A top-level paragraph | Can become a bulleted or numbered list item. |
| A list inside a blockquote or a component's children | Each paragraph inside it is edited on its own, as before. Change the list in the source file. |
| MDX `<Text>` and other inline text components | Hold inline text only. The List buttons are disabled and their tooltip says so; add a list with the List tool instead. |

## Editing a list on the canvas

Double-click a list, or select it and press Enter, to edit it in place. The field shows the list's Markdown lines with their markers and indentation, and saving writes the field back as one source range. The keys keep the text a valid list, so typing feels like a bulleted text box:

| Key | Effect |
| --- | --- |
| Enter | Adds an item after the cursor with the same marker. Numbered items continue the numbering and later items are renumbered. At the start of an item's text, an empty item is inserted above. |
| Enter on an empty item | Outdents a nested item. On a top-level item, removes it, ends the list and saves. |
| Shift+Enter | Continues the item on a new line (a soft line break). |
| Tab / Shift+Tab | Nests the item, with its own nested lines, under the item before it, or moves it out to its parent's level. A nested numbered list starts at 1; an item that joins an existing level takes that level's marker. |
| Backspace at the start of an item's text | Outdents a nested item, removes an empty item, or removes a top-level item's marker so its text continues the item above. |
| ⌘Enter, Ctrl+Enter, ⌘S or a click elsewhere | Saves. |
| Esc | Cancels. |

The field is the Markdown source rather than a rich-text view, for three reasons. Nesting and numbering stay visible and exact, so what the field shows is what the file and an AI agent read. One edit is one range replacement, which is easy to verify and to undo. And inline Markdown in items (`**bold**`, links, code, math) is edited the same way as in headings and paragraphs.

The save is refused, with the text kept in the field, when the new text would no longer be exactly one list: for example when the first marker is removed, when items switch to a different bullet character (Markdown starts a new list there), or when another block such as `---` is added after the list. Remove a whole list with Delete instead of emptying it.

## Changing the kind of list

The **List** buttons in the Inspector (Bulleted list, Numbered list, No list) and the same commands in the right-click menu convert the selected top-level block:

- **Paragraph → list**: the paragraph becomes one item. Its continuation lines are indented under the item text.
- **Bulleted ↔ numbered**: only the markers of the list's top-level items change. Numbered items are written `1.`, `2.`, `3.` from 1. Nested lists keep their own kind. When a marker changes width, the item's nested and continuation lines move with its text so they stay inside the item.
- **List → paragraphs**: each item becomes a paragraph, separated by a blank line. This is refused for task items and for items that contain nested lists or other blocks.

New markers follow the slide's style: the first bulleted list in the slide decides between `-`, `*` and `+`, and the first numbered list between `1.` and `1)`. Without one, `-` and `1.` are used. When that marker would join the converted block to the list before or after it (Markdown merges adjacent lists that use the same marker), another marker is chosen.

Every conversion is checked by parsing the result: the other blocks and the converted text must stay the same, or the change is refused and the file is left alone. When a list becomes several paragraphs, the blocks after it move down; layout entries of blocks without a `mekurist:object` anchor move to their new IDs in the same save.

## Undo

Adding a list, each saved edit and each conversion is one undo step. Undo and redo restore the slide's source and layout through `PUT /api/slide-content`, like other source edits.

## Development API

| Request | Effect |
| --- | --- |
| `POST /api/objects` `{ id, revision, kind: "list" }` | Appends `- Item` (in the slide's bullet style) after the slide content and returns the new block's `objectId`. A `.md` slide stays Markdown. |
| `GET` / `PUT /api/text` with `objectId: "markdown:<n>"` | Reads or replaces a list's Markdown lines. `<n>` is the `data-text-target` index of the rendered `<ul>` or `<ol>`. |
| `PUT /api/list` `{ id, revision, objectId, to }` | Converts the top-level block `objectId` (an `md-block-…` ID) to `"bulleted"`, `"numbered"` or `"paragraphs"` and returns `{ project, objectId }`. |

The source edits live in `packages/core/markdown-list.ts`, the list text target in `packages/core/markdown-text.ts`, and the keyboard commands, which the editor and the tests share, in `packages/core/list-lines.ts`.
