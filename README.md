# Mekurist

**Human-friendly GUI. AI-friendly source code.**

Mekurist is a Git-native, extensible presentation tool
for humans and AI, powered by Markdown, MDX,
and the open web.

Create visually. Edit programmatically.
Extend freely. Present anywhere.

## Quick start

Use Node.js 22.23.4 or later. Create a presentation project and open the editor:

```sh
pnpm create mekurist my-presentation
cd my-presentation
pnpm install
pnpm dev
```

`pnpm build` writes only the presentation to `dist/`; the editor and its write API exist only on the development server. A project contains `presentation.mdx`, `mekurist.config.ts`, `public/` and a `vite.config.ts` that adds the `mekurist()` plugin from `mekurist/vite`. For AI agents it adds `AGENTS.md`, which asks for short slide-style writing, and skills in `.agents/skills/` for slide settings, positioned objects and plugins. `AGENTS.md` lists each skill file, so agents that do not load `.agents/skills/` themselves, such as Claude Code, read the file when they need it.

To work on Mekurist itself, run `pnpm install` and `pnpm dev` in this repository with pnpm 12. It opens the included sample deck.

Open the localhost address printed by Vite. Select a text block or image, drag it on the canvas, and resize it with the selection handle. Layout changes are saved automatically after a short pause. Duplicate the slide to keep its object IDs while creating a new slide. Open **Present** and press the arrow keys to move between slides.

The editor has four areas. The **Edit** and **Slide** tabs sit under the project title in the app bar and switch the icon command bar below it, which always starts with undo and redo. Edit holds clipboard commands, the insert tools, group, ungroup, lock, and the **Arrange** and **Align** menus; Slide adds, duplicates, deletes and moves the current slide. Hover a command to see its name and shortcut; commands that do not apply to the current selection are disabled. The left rail switches between the slide thumbnails and the current slide's objects; selecting an object in the list selects it on the canvas and the other way round. The Inspector on the right shows the properties of the selection, or of the slide (layout, transition, background, skipping) and the presentation (theme, master, slide size) when nothing is selected. On narrow screens the command bar scrolls sideways.

Use **Add slide** in the Slides panel to insert a slide after the selected slide. The new slide opens with an editable heading in the project's source format; split-file projects create `slides/<id>.mdx`.

Use the insert tools in the Edit command bar, or press T, R, O, L, A, B or I, to add a text box, rectangle, ellipse, line, arrow, bulleted list or image to the current slide. The editor appends a standard component such as `<Text id="text">Text</Text>` to the slide source and writes its position and size to the layout file. A bulleted list is appended as Markdown (`- Item`) in document flow, so a `.md` slide stays Markdown. Images are copied into `public/assets/images/`; you can also drop or paste an image onto the canvas. Copy, cut, paste and duplicate objects with the usual shortcuts or the right-click menu, and press Delete to remove the selected objects and their layout entries. These commands act on the whole selection: the copies are appended in the order of the original source, keep their relative positions, and are selected after the paste, which is one undo step. On the slide they were copied from they move by 1/64 of the slide width, so repeated pastes cascade. A pasted object keeps its ID when the target slide does not use it yet, so it can take part in Magic Move; otherwise it gets a numbered ID such as `text-2`. Cut leaves locked objects in place and removes the rest in one undo step. The system clipboard receives the copied source, with a blank line between objects. See [Copy and paste](docs/layout-file.md#copy-and-paste) for how groups, locks and layouts are pasted. Adding an object to a `.md` slide converts the file to `.mdx` first, unless the Markdown contains raw HTML or would read differently as MDX.

The Inspector changes the selected object's font, size, weight, bold, italic, underline, strikethrough, alignment, color, line height and letter spacing, as well as its fill, border, corner radius, opacity, shadow and stacking order. These settings apply to the whole object and are stored as `style` and `zIndex` overrides in the slide's layout file; the source text stays unchanged. ⌘B, ⌘I and ⌘U toggle bold, italic and underline on a selected object. The vertical alignment buttons next to the text alignment place a text box's content at the top, middle or bottom of its box; this is stored as `verticalAlign` in the layout file (see [Layout file](docs/layout-file.md#vertical-alignment)).

A selected line or arrow shows a handle at each end. Drag one to change the length and angle while the other end stays put; hold Shift to snap the angle to 15° steps. The Inspector's **Line** section sets the stroke color, width, dash (solid, dashed or dotted) and arrowheads (none, start, end or both). The stroke settings are layout overrides (`color`, `--line-width`, `--line-style`); arrowheads are the component's `head` prop, which the editor changes in place in the MDX source. See [Standard components](docs/standard-components.md) for the geometry and props.

Shift-click or ⌘-click objects, drag a rectangle over empty canvas, or press ⌘A to select several objects. Dragging any of them, or pressing the arrow keys, moves the whole selection, and Inspector style changes and Delete apply to all of them. The Align buttons line up the selection's edges or centers, or align a single object to the slide; Distribute gives three or more objects equal gaps. Images keep their aspect ratio while resizing unless you hold Shift.

Double-click a selected image, or press Enter, to crop it: the whole image appears dimmed around its frame, dragging moves the image inside the frame and the **Zoom** slider scales it. Enter or **Done** applies the crop and Esc cancels it. The crop is stored as `crop` in the layout file, the visible region as fractions of the image's natural size, so resizing the image or the slide keeps the same region. **Reset crop** in the Inspector shows the whole image again. See [Layout file](docs/layout-file.md#crop).

Press ⌘G, or choose **Group** in the right-click menu or the Inspector, to group the selected objects; ⇧⌘G ungroups them. Clicking a member selects and moves the whole group; double-click or ⌥-click a member to select it alone, and double-click a text member again to edit it. ⌘L locks the selection and ⇧⌘L unlocks it. A click selects a locked object, which then shows a lock, but it cannot be dragged, resized, nudged or deleted, and range selection and ⌘A skip it; unlock it from the command bar, the Inspector or the right-click menu. The object list shows a lock next to it. Groups and locks are stored as `group` and `locked` in the slide's layout file and do not change the presentation; see [Layout file](docs/layout-file.md).

With nothing selected, the Inspector shows the current slide's layout (title, section, two columns, image, blank), section name, background, which master elements it shows and whether it is skipped in the presentation, followed by the presentation's theme (preset, colors, fonts and base size) and master (header, footer, page number, author, affiliation, date and logo). Header, footer and page number are templates such as `{page} / {total}`. These settings are stored in `presentation.json` (or the `presentation.mdx` frontmatter and slide comments); see [Theme, master and layout](docs/theme-master-layout.md) for the format and the order in which styles apply.

The Presentation section also sets the slide size: 16:9 (1920 × 1080), 4:3 (1440 × 1080), 16:10 (1920 × 1200) or a custom size. **Scale content** scales every positioned object, its pixel styles and the theme's base font size to fit the new size and centers them; **Keep positions** leaves the coordinates as they are. Content in document flow re-flows either way. See [Slide size](docs/slide-size.md) for the conversion rules.

Undo and redo with ⌘Z and ⇧⌘Z (Ctrl+Z and Ctrl+Y elsewhere) or the toolbar buttons. Moves, resizes and bursts of Inspector changes each count as one step, as do added, pasted and deleted objects, saved text edits and list conversions. Undo returns to the slide where the step happened and restores the source and layout files. When a slide changes on disk outside the editor, its undo steps are discarded so they cannot overwrite the external edit.

`pnpm dev` runs in the foreground; press Ctrl+C to stop the editor.

## Edit the source

| Location | Purpose |
| --- | --- |
| `presentation.mdx` | Preferred project format: frontmatter metadata and all slides in one file |
| `presentation.json` and `slides/<id>.md` or `.mdx` | Existing split-file project format |
| `slides/<id>.layout.json` | Optional geometry, crops, vertical alignment, styles, groups and locks keyed by object ID, used by either format; see [Layout file](docs/layout-file.md) |
| `public/assets/` | Assets copied into the static site |
| `mekurist.config.ts` | Renderer plugins: `export default defineConfig({ plugins: [...] })` with `defineConfig` from `mekurist/sdk` |
| `vite.config.ts` | Adds the `mekurist()` plugin from `mekurist/vite`; other Vite options such as `base` work as usual |

For a new project, create `presentation.mdx` with frontmatter and one top-level `#` heading per slide. Markdown and MDX content after a heading belongs to that slide until the next top-level `#` heading. Headings inside blockquotes and code blocks do not start slides. Projects with `presentation.json` continue to use their split-file layout.

```mdx
---
title: A small presentation
width: 1280
height: 720
---

# Introduction

Every heading starts a slide.

# Second slide

Use Markdown or registered MDX components here.
```

The editor derives slide IDs from heading text and writes an invisible MDX comment with the ID when it first saves slide text or layout. That keeps layout sidecars and slide links attached if the heading is renamed. Before that first save, renaming an H1 changes its derived ID; duplicate titles get numbered IDs. The same comment can set a transition, for example `{/* mekurist:slide id="second-slide" transition="fade" */}` immediately before a heading. Shared ESM imports before the first slide are not supported; register reusable components in `mekurist.config.ts`.

In the Slides panel, drag a thumbnail to reorder slides, or use **Move up** and **Move down** in its right-click menu or ⌥↑ and ⌥↓. Press Delete on a selected thumbnail, or choose **Delete slide**, to remove the slide with its source and layout files. Choose **Skip slide** in the right-click menu, or **Skip slide** under Visibility in the slide Inspector, to leave a slide out of the presentation while keeping it in the project: its thumbnail is dimmed and marked *Skipped*, the static presenter does not include it, and page numbers count only the presented slides. Adding, duplicating, moving, deleting and skipping slides can be undone.

In the split-file format, add a file and append its ID and title to the manifest to add a slide. Reorder the manifest entries to change slide order. Each slide has a distinct ID. Reuse an object ID across slides to match it during Magic Move and keep it unique within each slide.

Write inline LaTeX as `$E = mc^2$` in Markdown or MDX. For a display equation, place the LaTeX between two lines containing only `$$`. For a formula you can position on the canvas, use `<Math id="ratio" tex="\frac{1}{2}" />` in MDX. The editor and static presentation bundle KaTeX's styles and fonts.

For a move between neighboring slides, the later slide in manifest order supplies the transition, and going back plays it exactly in reverse. A jump over other slides, such as Home or End, changes the slide directly. In a single-file project, put the transition in that slide's `mekurist:slide` comment.

Magic Move and Shared text only also match text character by character, comparing it as written, with its formatting. Text that appears on both slides moves to its new place, even out of a longer sentence, into another paragraph or object, or onto a different line; a change of formatting such as bold or color cross-fades in place. Words in scripts written with spaces match whole. A run shorter than four characters matches only as a whole paragraph or cell, or between paragraphs that are mostly the same text. In math, symbols move one by one, so a term can cross an equals sign, and a symbol that appears more often on one slide splits off from, or merges into, its counterpart. Text without a match fades out or in. Objects with the same ID always match, however much their text changed: Magic Move moves every such object, while Shared text only moves only text boxes.

Markdown supports regular document flow and GitHub Flavored Markdown tables. Use MDX for positioned components such as `<Text id="caption">A caption</Text>` and `<Image id="photo" src="../assets/images/deck.webp" alt="Paper sculpture" />`. In `presentation.mdx`, asset references resolve from the project root, so use paths such as `./assets/images/deck.webp`; split slide files resolve paths from `slides/`. Coordinates and sizes refer to the project canvas dimensions in the MDX frontmatter or split manifest, with the origin at the top left. Explicit `position` makes an object free-positioned. `size`, `rotation` in degrees, `zIndex`, and camel-cased React CSS properties under `style` are optional. Geometry fields take precedence over overlapping CSS overrides.

The editor follows saved external changes. When the same slide changes on disk while you have a draft, the editor asks which layout to keep. The included `presentation.json` and `slides/` files show the split-file format retained for existing projects.

Double-click an MDX `Text` block with a literal `id`, or focus it and press Enter, to type directly on the canvas. New text inherits the preceding character's supported inline formatting, such as bold, italic, strikethrough, underline, and code. Press Shift+Enter for a line break, Enter to save, or Esc to cancel. Clicking another object or the canvas background saves the text and moves or clears the selection. Line breaks use `<br />`, and changed formatting runs use semantic inline tags in the `.mdx` body. Expressions, comments, and custom inline elements appear as protected tokens during editing. Edit the surrounding text on the canvas and use the source file to change those tokens. A revision check preserves external changes while text is being edited.

Double-click a Markdown heading, paragraph, or table cell to edit its Markdown in place. Table cells use a single line. Tab and Shift+Tab save the cell and open its neighbor. Use the source file to change the number or order of rows and columns. The sample Callout uses the same canvas text editor as MDX `Text`. Plugin components can opt in with `editableText: true` when they render their children and forward the renderer's data attributes.

Double-click a top-level list to edit its Markdown lines in place. Enter adds an item with the same marker and continues the numbering, Shift+Enter continues an item on a new line, Tab and Shift+Tab nest an item under the one above or move it out, and Backspace at the start of an item outdents it or removes an empty one. Enter on an empty last item, ⌘Enter or a click elsewhere saves the list. The **List** buttons in the Inspector and the right-click menu turn a top-level paragraph or list into a bulleted list, a numbered list or paragraphs, keeping the slide's marker style (`-`, `*`, `+`, `1.` or `1)`). Lists inside MDX `Text` are not supported, because `Text` holds inline text only. See [List editing](docs/list-editing.md).

Drag a top-level Markdown block to move it, or select a cell and drag its **Move table** handle to move the entire table. Markdown blocks keep their place in document flow. Their `position` values are offsets from that place. The first save adds an invisible `mekurist:object` comment above the moved block to link it to its layout. Keep the comment with the block when reorganizing the Markdown source.

The first milestone supports registered React components rendered to static HTML. The included [Callout plugin](plugins/callout.ts) shows how to add a component to `mekurist.config.ts` and use it in MDX. Restart the editor after editing plugin code. Browser hydration and export commands are planned for later phases.

## Publish

```sh
pnpm build
pnpm preview
```

The `dist/` directory can be served by a plain web server. Open `/present/#introduction` to start on a specific slide. Skipped slides are not part of the build; a link to one opens the first slide. For deployment under a subpath, build with `MEKURIST_BASE=/my-presentation pnpm build`.

MDX and registered plugins execute code during rendering. Open and build projects from sources you trust. The editing server binds to loopback by default and the static site omits the editing API. Any network-facing editor deployment requires an access-control layer.

## Development

```sh
pnpm check
pnpm lint
pnpm test
pnpm exec playwright install chromium
pnpm test:e2e
```

[Architecture and roadmap](docs/architecture.md) · [Standard components](docs/standard-components.md) · [Theme, master and layout](docs/theme-master-layout.md) · [Slide size](docs/slide-size.md) · [Layout file](docs/layout-file.md) · [List editing](docs/list-editing.md)
