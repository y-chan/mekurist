# Mekurist architecture

## First milestone

The editor and presenter use the same project manifest, content files and logical canvas. The milestone is complete when a user can move and resize an MDX object, persist the change, reload, see an external edit, duplicate the slide, and follow a Magic Move transition in a static export.

The initial architecture has three boundaries.

| Boundary | Responsibility |
| --- | --- |
| `packages/core` | Read and validate the project, persist layouts, duplicate source files, and provide the dev-only HTTP API. |
| `packages/sdk` and `packages/renderer` | Register slide components and render Markdown or MDX and its layout as HTML. |
| `src` | Provide the Vite plugin that serves the editor and builds the presenter, scale the same canvas to the viewport, and handle browser interactions. |
| `packages/create-mekurist` | Create a project (`pnpm create mekurist`) from a template that depends on the `mekurist` package. |

## Technical decisions

- **Render on demand in development, prerender at build time.** A Vite plugin (`src/plugin/index.ts`) serves the editor page and the presenter in development and emits only the presenter during `vite build`. In development a Vite middleware reads slides from disk and invokes the same renderer that `/present/` invokes during the static build. The manifest provides explicit ordering and each slide retains a revision covering its source and layout. This path can expose file additions and duplication without restarting the server.
- **Compile Markdown and trusted MDX on the server.** The MDX compiler handles current source text and the React runtime renders the result to HTML. Registered React slide components need no browser hydration for the first milestone. The built page includes lightweight presenter controls and individual slide bodies. Evaluating the current text directly lets the editor and static build share a single rendering path.
- **Keep file edits narrow.** Dragging and resizing changes only the corresponding layout JSON. Duplicating a slide preserves the content bytes and object IDs, gives the slide its own ID, and inserts it in the manifest. Editing a plain MDX `Text` finds its body by literal ID and replaces the parser's source range. This preserves bytes elsewhere in the file, including comments, imports and expressions. The editor presents the replacement as plain text and the file store uses the existing revision check and atomic write.
- **Treat external changes as concurrent edits.** The editor checks the project's current revisions while open. The server checks the submitted revision before replacing a layout. Draft layout state is held separately in the browser, so a conflict can be shown without overwriting the external edit. The development API is scoped to the local project and static output has no write routes.
- **Use the browser's compositor for Magic Move.** The presenter gives objects transition names derived from their persistent IDs. It also matches the text of the two slides character by character and wraps each shared run in a named span while the transition plays. Duplicating a slide keeps its correspondence. Reduced-motion preferences and browsers without View Transitions can use direct slide changes.
- **Serve the same assets in both environments.** Files in `public/assets/` are available under the Vite base path and copied to the static output. Source paths such as `../assets/images/deck.webp` refer to that asset namespace. The included deck uses a 1280 × 720 canvas, while the manifest supplies the dimensions.

The renderer uses the MIT-licensed [MDX compiler](https://mdxjs.com/packages/mdx/), [React](https://github.com/facebook/react) and [remark-gfm](https://github.com/remarkjs/remark-gfm). Vite is also MIT-licensed. Mekurist itself is released under the MIT License (`LICENSE`). The repository root is the `mekurist` package. It exports `mekurist/vite` and `mekurist/sdk`, which `pnpm build:package` compiles to `lib/` because Node does not strip TypeScript types inside `node_modules`; the editor and presenter sources ship as they are and the project's Vite server compiles them. Publishing to npm is still open.

## Verification plan

1. Render Markdown and MDX through the development API, including registered React components and a bundled image.
2. Compare development HTML with the presentation's prerendered canvas at a non-root base path.
3. Use Playwright to drag and resize an object, save, reload, and inspect the layout file. Change source and layout externally and verify that the editor reflects those changes and preserves stale drafts on conflict.
4. Duplicate the slide, verify the stable object ID and new slide ID, move the object, and check that the presenter invokes a native view transition.
5. Serve the static directory with a plain HTTP server. Verify that keyboard navigation and assets work from the deployment base path and API routes are absent.
6. Edit plain MDX text directly on the canvas, add a line break, and compare the surrounding source bytes and layout file. Verify that a stale draft cannot overwrite an external change and that the static presenter uses the saved text.

The Playwright test exercises this sequence in an isolated copy under `/deck/`. It also checks that Vite hot-updates the editor stylesheet without a page reload and that Chromium's native `ViewTransition.ready` resolves after navigating to the duplicated slide. Vitest covers 4:3 Markdown output, 16:9 MDX output, the local React plugin, and revision and file-access checks. The editor page and the presenter page come from the same Vite plugin in development and build. Hydrated plugins require a separate integration path in a later phase.

The sample deck image at `public/assets/images/deck.webp` was generated with the built-in ImageGen tool and resized to WebP. The generation prompt was:

> Use case: photorealistic-natural. Asset type: sample slide photograph for an editorial presentation about the open web. Sculptural folded sheets of warm ivory paper, fanned in a smooth ascending arc like pages mid-turn, on a dark petrol-blue tabletop with a matching studio backdrop. Close three-quarter view, centered composition, strong side light brings out paper texture and shadows, subtle grain, clear graphic silhouette, tall portrait crop with the entire paper sculpture visible. No text, people, logos, or watermark.

## Later phases

- **Practical editor** expands slide management, insertion, styling, snapping, undo and redo, and theme, master and layout authoring.
- **Extensibility** adds typed component props, local and package plugin configuration, hydration for interactive plugins and plugin authoring examples. The initial implementation focuses on the React registration path.
- **Developer tools** add a full validation and render CLI. Project creation (`pnpm create mekurist`) and generated agent instructions (`AGENTS.md` and skills) are done. Future GUI content operations can build on the source-range editing path.
- **Project lint** checks that the sources of a deck agree with each other, so mistakes made by hand or by an AI agent show up before someone notices them on a slide. Today only the shape of each layout file is validated. The lint adds cross-file checks:
  - layout entries whose object ID no longer exists in the slide source, and layout files for slides that do not exist;
  - object IDs used twice on one slide, or written as expressions instead of literals;
  - MDX components that are neither standard nor registered in `mekurist.config.ts`;
  - `Image` sources and the master logo pointing to files missing from `public/`;
  - slide settings with unknown values, such as a misspelled `transition` or `layout`;
  - layout fields that have no effect, such as `crop` without `size` or on an object that is not an image.

  Objects partly or fully outside the slide are not reported, because people place them there on purpose. One check function in `packages/core` should report the findings with file and line in three places: the editor, as warnings next to the slide; `vite build`, as warnings that a project can turn into errors; and a command that people and agents can run without starting the editor. How that command is named and shipped is still open.
- **Presentation and export** add presenter notes and views, timing, media, PDF and PNG export, and deployment examples.
- **Polish** covers keyboard and assistive-technology workflows, visual regression coverage and larger decks.
