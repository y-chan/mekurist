# Theme, master and layout

A presentation's look has three layers. All of them live in text files, so the GUI, a text editor and an AI agent can change them the same way.

| Layer | Scope | Where it is stored |
| --- | --- | --- |
| Theme | Colors, fonts and base font size of every slide | `theme` in `presentation.json`, or in the `presentation.mdx` frontmatter |
| Master | Header, footer, page number and logo shared by every slide | `master` in `presentation.json`, or in the `presentation.mdx` frontmatter |
| Layout | The arrangement of one slide: title page, section divider, two columns… | `layout` on the slide's manifest entry, or on its `mekurist:slide` comment |

A slide can also set its own `section`, `background`, show or hide individual master elements, and be skipped in the presentation.

## Style precedence

From weakest to strongest:

1. **Theme** — CSS custom properties on `.slide-canvas` (`--slide-background`, `--slide-foreground`, `--slide-accent`, `--slide-muted`, `--slide-font-family`, `--slide-heading-font-family`, `--slide-font-size`). A slide's `background` replaces the theme background for that slide only.
2. **Master** — header, footer, page number and logo drawn on top of every slide. They use the theme variables and are not editable objects.
3. **Layout** — CSS for `.slide-content[data-layout="…"]`, which arranges the slide's Markdown and MDX content and decides which master elements are hidden by default.
4. **MDX props** — a `style` written on a component in the MDX source.
5. **Layout file overrides** — `position`, `size`, `rotation`, `zIndex` and `style` in `slides/<id>.layout.json`, written by the GUI. These always win.

## Theme

```json
{
  "theme": {
    "preset": "paper",
    "accent": "#b45309",
    "fontSize": 30
  }
}
```

`preset` selects a built-in theme (`default`, `dark`, `paper`); every other field overrides one value of it. All fields are optional. Without a `theme`, slides use the `default` preset, which matches the look of earlier versions.

| Field | Type | CSS variable |
| --- | --- | --- |
| `preset` | `default`, `dark` or `paper` | — |
| `background` | CSS color | `--slide-background` |
| `foreground` | CSS color | `--slide-foreground` |
| `accent` | CSS color, used for links, rules and section slides | `--slide-accent` |
| `muted` | CSS color, used for secondary text and master elements | `--slide-muted` |
| `fontFamily` | CSS font-family list | `--slide-font-family` |
| `headingFontFamily` | CSS font-family list | `--slide-heading-font-family` |
| `fontSize` | number of pixels, 8–200 | `--slide-font-size` |

Colors and font lists must not contain `;`, `{`, `}`, `<`, `>`, `"`, `/*` or `*/`, and are at most 200 characters. Write quoted font names with single quotes, as in `'Segoe UI'`.

## Master

```json
{
  "master": {
    "author": "Ada Lovelace",
    "affiliation": "Analytical Engines Ltd.",
    "date": "2026-12-03",
    "header": "{title} — {section}",
    "footer": "{author} · {affiliation}",
    "pageNumber": "{page} / {total}",
    "logo": "assets/images/logo.svg"
  }
}
```

`header`, `footer` and `pageNumber` are one-line templates. An element is drawn only when its template (or `logo`) is set and not empty, so an existing presentation shows no master elements until you add them. Templates can use these placeholders:

| Placeholder | Value |
| --- | --- |
| `{title}` | Presentation title |
| `{slide}` | Slide title |
| `{author}`, `{affiliation}`, `{date}` | The master fields of the same name |
| `{section}` | The `section` of this slide or the nearest earlier slide that has one |
| `{page}` | The slide's position among the presented slides, starting at 1. Empty on a skipped slide |
| `{total}` | Number of presented slides (skipped slides are not counted) |

Unknown placeholders are left as written. Text fields are at most 300 characters and cannot contain line breaks. `logo` is a project asset path under `public/`, such as `assets/images/logo.svg`.

## Layouts

| `layout` | Arrangement | Master elements hidden by default |
| --- | --- | --- |
| `default` | Document flow from the top left | none |
| `title` | Content centered vertically; the first heading is large and the following text reads as a subtitle | header, page number |
| `section` | A large centered heading on an accent rule, for section dividers | header |
| `two-column` | The first heading spans the slide; each following block fills the next column, left then right | none |
| `image` | Content centered, with images scaled to fit the slide | none |
| `blank` | No padding | header, footer, page number, logo |

A layout name is lowercase letters, digits and hyphens. An unknown name keeps the `default` arrangement but is still written to `data-layout`, so project CSS can style it later.

## Slide settings

| Field | Meaning |
| --- | --- |
| `layout` | One of the layouts above |
| `section` | Starts a section; later slides inherit it in `{section}` until the next one |
| `background` | CSS color that replaces the theme background on this slide |
| `hide` | Master elements to hide on this slide: `header`, `footer`, `pageNumber`, `logo` |
| `show` | Master elements to show even when the layout hides them |
| `skip` | `true` leaves the slide out of the presentation; absent (or `false`) presents it |

In `presentation.json` these are fields of the slide entry:

```json
{ "id": "intro", "title": "Introduction", "layout": "title", "section": "Opening", "hide": ["footer"] }
```

In `presentation.mdx` they are attributes of the slide comment. Lists are comma separated:

```mdx
{/* mekurist:slide id="intro" layout="title" section="Opening" hide="footer" */}

# Introduction
```

Attribute values cannot contain `"`, `*/` or line breaks. The editor writes the attributes in the order `id`, `transition`, `layout`, `section`, `background`, `hide`, `show`, `skip`. A skipped slide has `skip="true"`; `skip="false"` reads the same as no attribute, and the editor removes the attribute when a slide is presented again.

### Skipped slides

A skipped slide stays in the project and in the editor, which shows its canvas as usual and dims its thumbnail with a *Skipped* marker. It is not part of the presentation:

- The static build does not render it at all, so its content is not in the published HTML. A `/present/#<id>` link to it opens the first slide, and the editor's **Present** starts at the next presented slide.
- Keyboard and button navigation, Home and End, and the slide counter work on the presented slides only. A move between neighboring presented slides uses the `transition` of the later one; a jump over other slides, such as Home or End, changes the slide directly.
- `{page}` and `{total}` count presented slides only. A skipped slide shown in the editor has no page number; its header, footer and logo are drawn as usual.
- A `section` set on a skipped slide still starts a section: later slides inherit it in `{section}`, so skipping a section divider does not change the headers after it.
- A duplicate of a skipped slide is also skipped, like every other slide setting.

## Rendered HTML

The renderer adds the theme variables to the canvas style and the layout name to the canvas and content:

```html
<div class="slide-canvas" data-slide-id="intro" data-layout="title" style="…;--slide-accent:#b45309">
  <div class="slide-content" data-layout="title">…</div>
  <div class="slide-master">
    <header class="slide-master-header">The open web — Opening</header>
    <footer class="slide-master-footer">
      <span class="slide-master-footer-text">Ada Lovelace · Analytical Engines Ltd.</span>
      <span class="slide-master-page">1 / 5</span>
    </footer>
    <img class="slide-master-logo" src="/assets/images/logo.svg" alt="" />
  </div>
</div>
```

`.slide-master` is omitted when no master element is visible on the slide; each child is omitted when it is hidden or empty. Master elements carry no `data-object-id`, so the editor does not select or move them.

## Editing API (development server only)

| Request | Body | Result |
| --- | --- | --- |
| `PUT /api/slide-settings` | `{ id, revision, settings: { transition?, layout?, section?, background?, hide?, show?, skip? } }` | The project. A key set to `null` removes the setting; a missing key keeps it. `hide` and `show` are arrays. `skip` is a boolean; `false` removes it like `null`. |
| `PUT /api/presentation` | `{ settingsRevision, theme?, master? }` | The project. A given `theme` or `master` replaces the whole object; `null` removes it. |

`GET /api/project` returns `theme`, `master` and `settingsRevision` for the project, and `slideLayout`, `section`, `background`, `hide`, `show` and `skip` (only when `true`) for each slide. All slides are listed, skipped or not. Restoring a deleted slide (`POST /api/slides` with `{ restore: { index, slide } }`) accepts the same fields, including `skip`. A slide's `revision` covers its settings; `settingsRevision` covers the project title, canvas size, theme and master. A request with an outdated revision fails with status 409. `PUT /api/canvas` changes the slide size; see [Slide size](slide-size.md).
