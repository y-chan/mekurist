## Development

Start the editor with `pnpm dev`, which runs the Vite dev server in the foreground. When an agent starts it, run it as a background process and stop it when the work is done.

## UI styles

Follow [docs/design-system.md](docs/design-system.md) when changing the editor or presenter UI. Use the `--ui-*` tokens from `src/styles/tokens.css` for colors, shadows, fonts, font sizes and radii; `pnpm test` fails on raw values. Slide styles (`src/styles/slides.css`) are a separate theme.

## Commits

Verify each implemented feature, then commit it separately before starting the next feature.

## Documentation

The editor and presenter are served and built by a Vite plugin (`src/plugin/index.ts`). Consult the Vite documentation before working on related tasks:

- [Vite guide](https://vite.dev/guide/)
- [Plugin API](https://vite.dev/guide/api-plugin)
- [Building for production](https://vite.dev/guide/build)
