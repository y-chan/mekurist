# Mekurist UI design system

This document defines how the Mekurist editor and presenter UI is styled. It covers the application chrome only. Slides have their own theme (`--slide-*` variables in `src/styles/slides.css`) and must look the same whatever the UI theme is.

## Files

| File | Role |
| --- | --- |
| `src/styles/tokens.css` | The single source of UI tokens. The only UI file that contains raw colors, shadows, font stacks, font sizes and radii. |
| `src/styles/editor.css` | Editor components. Uses tokens only. |
| `src/presenter/presenter.css` | Presenter controls. Uses tokens only and always runs in the dark theme. |
| `tests/design-tokens.test.ts` | Fails `pnpm test` when the rules below are broken. |

## Rules

1. Write colors as `var(--ui-*)`. Hex values, `rgb()`, `hsl()` and named colors such as `white` are not allowed outside `tokens.css`. `transparent`, `currentColor` and `color-mix()` over tokens are allowed.
2. Write shadows as `--ui-shadow-*`, or build a ring from a color token, for example `0 0 0 2px var(--ui-focus-ring)`.
3. Set `font-family` to `--ui-font-sans`, `--ui-font-display` or `--ui-font-mono`. Do not use the `font` shorthand except `font: inherit`.
4. Set `font-size` to a `--ui-font-size-*` token. `em` and `%` are allowed only inside a component that scales its own content, such as a slide thumbnail.
5. Set `border-radius` to `--ui-radius-*`, `0` or `50%`.
6. Every token must be defined in `tokens.css`, and every themed token must have both a light and a dark value.
7. Choose tokens by role, not by how the value looks. If no role fits, add a token (see below) rather than reusing an unrelated one.

## Themes

The theme is set by `data-editor-theme` on `<html>`. The editor reads it from `localStorage` (`mekurist-editor-theme`) and defaults to `light`; the presenter page is fixed to `dark`. Components never write theme-specific selectors: the dark theme only redefines tokens in `tokens.css`.

Elements drawn on top of the slide (selection, snap guides, slide backdrop, thumbnail placeholders) sit on light slide content in both themes, so their tokens are theme-independent.

## Tokens

### Color roles

| Group | Tokens | Use for |
| --- | --- | --- |
| Surface | `--ui-canvas` | The stage behind the slide and the page background. |
| | `--ui-surface` | Bars, panels, menus, toasts. |
| | `--ui-surface-subtle` | Secondary areas on a surface: bottom bar, info cards, notes, selected cards. |
| | `--ui-surface-hover` | Hover background of neutral controls. |
| | `--ui-field` | Inputs, selects, small buttons and key caps. |
| Border | `--ui-border` | Default dividers and control borders. |
| | `--ui-border-subtle` | Separators inside a panel. |
| | `--ui-border-strong` | Dashed outlines, separators in the bottom bar, scrollbars, spinner tracks. |
| | `--ui-canvas-dot` | The dot grid on the stage. |
| Text | `--ui-text` | Primary text. |
| | `--ui-text-secondary` | Labels and values in lists and controls. |
| | `--ui-text-muted` | Supporting text and property labels. |
| | `--ui-text-faint` | Metadata, hints, counts and disabled text. |
| Accent | `--ui-accent` | Focus outlines, active tab indicators, brand mark and accent icons. |
| | `--ui-accent-text` | Text on accent backgrounds and selected items. |
| | `--ui-accent-subtle` / `--ui-accent-soft` | Hover / selected backgrounds with an accent tint. |
| | `--ui-accent-border-soft` / `--ui-accent-border` | Borders of accent-tinted controls / hovered, focused or active ones. |
| | `--ui-focus-ring` | Translucent rings around focused fields. |
| Primary action | `--ui-primary`, `--ui-primary-hover`, `--ui-on-primary` | The one main action in a region, such as Present or Keep local. |
| Status | `--ui-status-ok`, `--ui-status-warn`, `--ui-status-danger` and their `-soft` halos | Save and sync indicators. |
| Danger | `--ui-danger-surface`, `--ui-danger-border`, `--ui-danger-soft`, `--ui-danger-text` | Conflict banners and error messages. |
| On the slide | `--ui-selection`, `--ui-selection-hover`, `--ui-on-selection`, `--ui-snap-guide`, `--ui-slide-backdrop`, `--ui-slide-frame-outline`, `--ui-thumbnail-*` | Editing overlays and slide previews. |
| | `--ui-slide-scrim` | Dims the slide while the next one takes long to load. |

### Typography

| Token | Use for |
| --- | --- |
| `--ui-font-sans` | All UI text by default. |
| `--ui-font-display` | The wordmark, panel headings and thumbnail titles. |
| `--ui-font-mono` | Numbers, units, shortcuts, counts and IDs. |

Font sizes use the scale `--ui-font-size-2xs` (8px) to `--ui-font-size-3xl` (18px). Most labels use `md` (11px) or `sm` (10px); headings use `2xl` (14px). The fonts are not bundled yet, so each stack falls back to the system font when DM Sans, Manrope or DM Mono is not installed.

### Shape and elevation

| Token | Use for |
| --- | --- |
| `--ui-radius-xs` | Handles and tiny marks. |
| `--ui-radius-sm` | Inputs, list items, key caps, menu items. |
| `--ui-radius-md` | Buttons, icon tiles, cards inside panels. |
| `--ui-radius-lg` | Slide cards, menus, banners. |
| `--ui-shadow-sm` | Small illustrations. |
| `--ui-shadow-popover` | Menus, toasts, banners and floating panels. |
| `--ui-shadow-stage` | The slide on the stage and in the presenter. |

## Adding or changing a token

1. Look for an existing role in the tables above first.
2. Add the token to `tokens.css`. A themed token goes in both the light and the dark block with the same name. A token that sits on the slide goes in the theme-independent block.
3. Add it to the table in this document.
4. Run `pnpm test` and check the editor in both themes.

## Not covered yet

Spacing, z-index layers and motion durations are still written as literal values. Follow the values used by neighboring components until they are tokenized.
