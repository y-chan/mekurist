# Presentation project

This project is a slide deck made with Mekurist. `presentation.mdx` holds every slide: each top-level `#` heading starts one, followed by Markdown or MDX. Write slides, not documents.

- Use bullet points: one idea each, about three to five per slide, one line long. Split a crowded slide.
- Japanese: end bullets with nouns (体言止め) and drop です/ます, as in `表示速度が3倍に向上`.
- English: short plain phrases, not sentences, as in `3x faster rendering`.
- No trailing periods or filler. Put the takeaway in the heading.

`pnpm dev` opens the editor, which follows edits made on disk; when an agent starts it, run it in the background and stop it afterwards. `pnpm build` writes the presentation to `dist/`.

Before using these features, read the matching skill file:

| Skill | Covers |
| --- | --- |
| `.agents/skills/slide-settings/SKILL.md` | Transitions, Magic Move, slide layouts, sections, skipping slides, theme, header and footer |
| `.agents/skills/slide-objects/SKILL.md` | Positioned text, images, shapes, math, lines and arrows, and their position, size and style in `slides/<slide-id>.layout.json` |
| `.agents/skills/slide-plugins/SKILL.md` | Custom React components registered in `mekurist.config.ts` |
