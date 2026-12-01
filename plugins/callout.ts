import React from 'react';
import { defineComponent, definePlugin } from '../packages/sdk/index.js';

interface CalloutProps extends React.HTMLAttributes<HTMLDivElement> {
	children?: React.ReactNode;
	accent?: string;
	id?: string;
}

function Callout({ accent = '#2563eb', children, style, ...props }: CalloutProps) {
	return React.createElement('aside', {
		...props,
		style: {
			borderLeft: `5px solid ${accent}`,
			background: 'rgba(37, 99, 235, 0.08)',
			padding: '18px 24px',
			borderRadius: 8,
			fontSize: '1.15em',
			...style,
		},
	}, children);
}

/** A local-only example showing that a small plugin can register a normal React component. */
export const calloutPlugin = definePlugin({
	id: 'mekurist-callout',
	name: 'Mekurist Callout',
	version: '0.1.0',
	components: [
		defineComponent({
			name: 'Callout',
			renderer: 'react',
			editableText: true,
			component: Callout as React.ComponentType<Record<string, unknown>>,
			defaultSize: { width: 720, height: 140 },
			props: {
				accent: { type: 'color', default: '#2563eb' },
			},
		}),
	],
});
