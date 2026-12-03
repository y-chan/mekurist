---
name: slide-settings
description: Set slide transitions (fade, Magic Move), slide layouts (title, section, two columns), sections, backgrounds and skipped slides, and the deck's theme, header, footer and page numbers in presentation.mdx. Use when changing how slides look or move rather than what they say.
---

# Slide settings

## Per slide

An MDX comment immediately before a slide's `#` heading holds its settings. The editor adds `id` when it first saves a slide; keep the comment with its heading when moving slides.

```mdx
{/* mekurist:slide id="results" transition="magic-move" layout="two-column" section="Results" */}

# Results
```

| Attribute | Values |
| --- | --- |
| `transition` | `none` (default), `fade`, `magic-move`, `text-only` |
| `layout` | `default`, `title`, `section`, `two-column`, `image`, `blank` |
| `section` | Section name; later slides inherit it |
| `background` | CSS color for this slide |
| `hide` / `show` | Comma-separated master elements: `header`, `footer`, `pageNumber`, `logo` |
| `skip` | `"true"` leaves the slide out of the presentation |

Values cannot contain `"`, `*/` or line breaks.

- The later slide of a pair sets the transition; going back plays it in reverse. Jumps such as Home and End do not animate.
- `magic-move` moves objects whose `id` appears on both slides, and also text that appears on both. Reuse an object ID on the next slide to animate it; keep IDs unique within a slide. `text-only` moves shared text only.
- `title` centers the content with a large first heading. `section` is a divider. `two-column` puts the heading across the top and the following blocks in two columns. `image` scales images to fit. `blank` removes padding.

## Whole deck

The frontmatter of `presentation.mdx` sets the size, theme and master elements. Quote values that start with `{` or `#`.

```yaml
---
title: My presentation
width: 1280
height: 720
theme:
  preset: paper          # default, dark or paper
  accent: "#b45309"
  fontSize: 30
master:
  author: Your Name
  footer: "{author}"
  pageNumber: "{page} / {total}"
---
```

- `theme` fields: `preset`, `background`, `foreground`, `accent`, `muted`, `fontFamily`, `headingFontFamily`, `fontSize` (pixels). Each overrides one value of the preset.
- `master` fields: `author`, `affiliation`, `date`, `header`, `footer`, `pageNumber`, `logo` (a path under `public/`, such as `assets/images/logo.svg`). An element shows only when its value is set.
- Templates in `header`, `footer` and `pageNumber` can use `{title}`, `{slide}`, `{author}`, `{affiliation}`, `{date}`, `{section}`, `{page}` and `{total}`. Skipped slides are not counted.
- Changing `width` and `height` by hand does not move objects. Use the editor's slide size setting with **Scale content** to rescale them.
