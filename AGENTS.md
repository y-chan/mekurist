## Development

When starting the dev server, use background mode:

```
astro dev --background
```

Manage the background server with `astro dev stop`, `astro dev status`, and `astro dev logs`.

## UI styles

Follow [docs/design-system.md](docs/design-system.md) when changing the editor or presenter UI. Use the `--ui-*` tokens from `src/styles/tokens.css` for colors, shadows, fonts, font sizes and radii; `pnpm test` fails on raw values. Slide styles (`src/styles/slides.css`) are a separate theme.

## Commits

Verify each implemented feature, then commit it separately before starting the next feature.

## Documentation

Full documentation: https://docs.astro.build

Consult these guides before working on related tasks:

- [Adding pages, dynamic routes, or middleware](https://docs.astro.build/en/guides/routing/)
- [Working with Astro components](https://docs.astro.build/en/basics/astro-components/)
- [Using React, Vue, Svelte, or other framework components](https://docs.astro.build/en/guides/framework-components/)
- [Adding or managing content](https://docs.astro.build/en/guides/content-collections/)
- [Adding styles or using Tailwind](https://docs.astro.build/en/guides/styling/)
- [Supporting multiple languages](https://docs.astro.build/en/guides/internationalization/)
