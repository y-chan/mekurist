# Mekurist

**Human-friendly GUI. AI-friendly source code.**

Mekurist is a Git-native, extensible presentation tool
for humans and AI, powered by Markdown, MDX,
and the open web.

Create visually. Edit programmatically.
Extend freely. Present anywhere.

## Quick start

Use Node.js 22.23.4 or later and pnpm 12.

```sh
pnpm install
pnpm dev
```

Open the localhost address printed by Astro. Select a text block or image, drag it on the canvas, and resize it with the selection handle. Layout changes are saved automatically after a short pause. Duplicate the slide to keep its object IDs while creating a new slide. Open **Present** and press the arrow keys to move between slides.

Use **Add slide** in the Slides panel to insert a Markdown slide after the selected slide. The new slide opens with an editable heading.

Use `pnpm astro dev status`, `pnpm astro dev logs`, and `pnpm astro dev stop` to manage the background editor.

## Edit the source

| Location | Purpose |
| --- | --- |
| `presentation.json` | Project title, logical dimensions, slide order, and transitions |
| `slides/<id>.md` or `slides/<id>.mdx` | Slide content |
| `slides/<id>.layout.json` | Optional geometry and styles keyed by object ID |
| `public/assets/` | Assets copied into the static site |
| `mekurist.config.ts` | Local renderer plugin registrations |

Add a file and append its ID and title to the manifest to add a slide. Reorder the manifest entries to change slide order. Each slide has a distinct ID. Reuse an object ID across slides to match it during Magic Move and keep it unique within each slide.

Write inline LaTeX as `$E = mc^2$` in Markdown or MDX. For a display equation, place the LaTeX between two lines containing only `$$`. For a formula you can position on the canvas, use `<Math id="ratio" tex="\frac{1}{2}" />` in MDX. The editor and static presentation bundle KaTeX's styles and fonts.

For a move between two slides, the later slide in manifest order supplies the transition in both directions.

Markdown supports regular document flow and GitHub Flavored Markdown tables. Use MDX for positioned components such as `<Text id="caption">A caption</Text>` and `<Image id="photo" src="../assets/images/deck.webp" alt="Paper sculpture" />`. Coordinates and sizes refer to the canvas in the manifest, with its origin at the top left. Explicit `position` makes an object free-positioned. `size`, `rotation` in degrees, `zIndex`, and camel-cased React CSS properties under `style` are optional. Geometry fields take precedence over overlapping CSS overrides.

The editor follows saved external changes. When the same slide changes on disk while you have a draft, the editor asks which layout to keep. For a first example of the project format, see the included `presentation.json` and `slides/` files.

Double-click an MDX `Text` block with a literal `id`, or focus it and press Enter, to type directly on the canvas. New text inherits the preceding character's supported inline formatting, such as bold, italic, strikethrough, underline, and code. Press Shift+Enter for a line break, Enter to save, or Esc to cancel. Clicking another object or the canvas background saves the text and moves or clears the selection. Line breaks use `<br />`, and changed formatting runs use semantic inline tags in the `.mdx` body. Expressions, comments, and custom inline elements appear as protected tokens during editing. Edit the surrounding text on the canvas and use the source file to change those tokens. A revision check preserves external changes while text is being edited.

Double-click a Markdown heading, paragraph, or table cell to edit its Markdown in place. Table cells use a single line. Tab and Shift+Tab save the cell and open its neighbor. Use the source file to change the number or order of rows and columns. The sample Callout uses the same canvas text editor as MDX `Text`. Plugin components can opt in with `editableText: true` when they render their children and forward the renderer's data attributes.

Drag a top-level Markdown block to move it, or select a cell and drag its **Move table** handle to move the entire table. Markdown blocks keep their place in document flow. Their `position` values are offsets from that place. The first save adds an invisible `mekurist:object` comment above the moved block to link it to its layout. Keep the comment with the block when reorganizing the Markdown source.

The first milestone supports registered React components rendered to static HTML. The included [Callout plugin](plugins/callout.ts) shows how to add a component to `mekurist.config.ts` and use it in MDX. Restart the editor after editing plugin code. Slide-level imports of Astro components, browser hydration, and export commands are planned for later phases.

## Publish

```sh
pnpm build
pnpm preview
```

The `dist/` directory can be served by a plain web server. Open `/present/#introduction` to start on a specific slide. For deployment under a subpath, build with `MEKURIST_BASE=/my-presentation pnpm build`.

MDX and registered plugins execute code during rendering. Open and build projects from sources you trust. The editing server binds to loopback by default and the static site omits the editing API. Any network-facing editor deployment requires an access-control layer.

## Development

```sh
pnpm check
pnpm lint
pnpm test
pnpm exec playwright install chromium
pnpm test:e2e
```

[Architecture and roadmap](docs/architecture.md)
