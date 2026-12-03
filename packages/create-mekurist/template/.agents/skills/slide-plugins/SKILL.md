---
name: slide-plugins
description: Add a custom React component, such as a callout or a chart, that slides can use in MDX, by registering a plugin in mekurist.config.ts. Use when the standard components and Markdown cannot express what a slide needs.
---

# Slide plugins

Components are registered in `mekurist.config.ts` and then used in MDX like `<Callout id="note" accent="#127861">Text</Callout>`. `import` statements inside `presentation.mdx` are not supported.

```ts
// plugins/callout.ts
import React from 'react';
import { defineComponent, definePlugin } from 'mekurist/sdk';

function Callout({ accent = '#2563eb', children, style, ...props }: React.HTMLAttributes<HTMLElement> & { accent?: string }) {
  return React.createElement('aside', {
    ...props,
    style: { borderLeft: `5px solid ${accent}`, padding: '18px 24px', ...style },
  }, children);
}

export const calloutPlugin = definePlugin({
  id: 'callout',
  name: 'Callout',
  version: '0.1.0',
  components: [
    defineComponent({
      name: 'Callout',
      renderer: 'react',
      editableText: true,
      component: Callout as React.ComponentType<Record<string, unknown>>,
      defaultSize: { width: 720, height: 140 },
    }),
  ],
});
```

```ts
// mekurist.config.ts
import { defineConfig } from 'mekurist/sdk';
import { calloutPlugin } from './plugins/callout.ts';

export default defineConfig({ plugins: [calloutPlugin] });
```

- Spread the remaining props onto the root element and merge `style`. The renderer passes the object ID, layout position and styles that way.
- `editableText: true` lets the editor edit the children in place; the component must render `children`.
- Components render to static HTML. Browser-side state and effects do not run in the presentation.
- Restart `pnpm dev` after changing plugin code.
- For type checking, add `@types/react` to `devDependencies`.
