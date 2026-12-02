import { describe, expect, test } from 'vitest';
import { matchText, type MatchAtom } from '../src/presenter/text-match';

/**
 * Builds atoms from a compact notation: blocks are separated by `|`, `$…$` is math
 * and `**` toggles bold. Whitespace collapses as it does in HTML.
 */
function atoms(source: string, owners: string[] = []): MatchAtom[] {
	const result: MatchAtom[] = [];
	let block = 0;
	let math: number | undefined;
	let expressions = 0;
	let bold = false;
	const owner = () => owners[block];
	for (let index = 0; index < source.length; index++) {
		const character = source[index]!;
		if (character === '|') {
			result.push({ kind: 'break', key: '', block });
			block++;
		} else if (source.startsWith('**', index)) {
			result.push({ kind: 'marker', key: bold ? 'k:</strong>' : 'k:<strong>', block, owner: owner() });
			bold = !bold;
			index++;
		} else if (character === '$') {
			result.push({ kind: 'marker', key: math === undefined ? 'k:$' : 'k:/$', block, owner: owner() });
			math = math === undefined ? expressions++ : undefined;
		} else if (/\s/.test(character)) {
			if (math === undefined && result.at(-1)?.kind !== 'space') result.push({ kind: 'space', key: ' ', block, owner: owner() });
		} else if (math !== undefined) {
			result.push({ kind: 'math', key: character, block, math, owner: owner() });
		} else {
			result.push({ kind: 'char', key: character, block, owner: owner() });
		}
	}
	return result;
}

/** The runs of earlier-slide text that move to the later slide, in earlier-slide order. */
function moves(earlierSource: string, laterSource: string, earlierOwners?: string[], laterOwners?: string[]) {
	const earlier = atoms(earlierSource, earlierOwners);
	const later = atoms(laterSource, laterOwners);
	const { forward } = matchText(earlier, later);
	const runs: string[] = [];
	let current = '';
	let previous = -2;
	const end = () => {
		if (current.trim()) runs.push(current.trim());
		current = '';
		previous = -2;
	};
	forward.forEach((partner, index) => {
		const atom = earlier[index]!;
		if (atom.kind === 'marker') return;
		if (partner === -1) return end();
		const adjacent = previous >= 0 && partner > previous && later.slice(previous + 1, partner).every((between) => between.kind === 'marker');
		if (!adjacent) end();
		current += atom.key;
		previous = partner;
	});
	end();
	return runs;
}

describe('text matching for Magic Move', () => {
	test('moves an expression out of a longer paragraph', () => {
		expect(moves(
			'Title|**Try it.** Select a photo, then save. $ab = 0$',
			'Title|$ab = 0$',
		)).toEqual(['Title', 'ab=0']);
	});

	test('moves an expression the other way when going back', () => {
		const earlier = atoms('Title|**Try it.** Select a photo. $ab = 0$');
		const later = atoms('Title|$ab = 0$');
		const result = matchText(earlier, later);
		result.forward.forEach((partner, index) => {
			if (partner !== -1) expect(result.backward[partner]).toBe(index);
		});
	});

	test('keeps shared words when words are inserted', () => {
		expect(moves('写真を選ぶ', '大きな写真を選ぶ')).toEqual(['写真を選ぶ']);
		expect(moves('Select a photo and save', 'Select a large photo and save')).toEqual(['Select a', 'photo and save']);
	});

	test('follows reordered list items and split paragraphs', () => {
		expect(moves('First item|Second item|Third item', 'Third item|First item|Second item'))
			.toEqual(['First item', 'Second item', 'Third item']);
		expect(moves('One sentence here. Another sentence there.', 'One sentence here.|Another sentence there.'))
			.toEqual(['One sentence here.', 'Another sentence there.']);
	});

	test('lifts a short keyword into a heading of its own', () => {
		expect(moves('再現性を担保するには手順を残す', 'タイトル|再現性')).toEqual(['再現性']);
	});

	test('does not link short fragments of unrelated sentences', () => {
		expect(moves('今日は晴れでした', '明日は雨でした')).toEqual([]);
		expect(moves('the cat sat', 'then a hat')).toEqual([]);
	});

	test('matches short fragments between blocks that are mostly the same text', () => {
		expect(moves('新しい写真をドラッグして保存', '新しい写真を選んで保存')).toEqual(['新しい写真を', '保存']);
	});

	test('cross-fades a rewritten text box instead of scattering fragments of words', () => {
		expect(moves(
			'Slides made from Markdown, components, and a little room to move.',
			'The photo keeps its ID as it moves from one slide to the next.',
			['summary'],
			['summary'],
		)).toEqual(['from']);
		expect(moves('Select a photo', 'Selected photos')).toEqual([]);
	});

	test('keeps text when only its formatting changes', () => {
		expect(moves('This is important', 'This is **important**')).toEqual(['This is', 'important']);
	});

	test('moves a term across the equals sign', () => {
		const earlier = atoms('$a + b = c$');
		const later = atoms('$a = c - b$');
		const { forward } = matchText(earlier, later);
		const index = (list: MatchAtom[], key: string) => list.findIndex((atom) => atom.key === key);
		expect(forward[index(earlier, 'b')]).toBe(index(later, 'b'));
		expect(forward[index(earlier, 'a')]).toBe(index(later, 'a'));
		expect(forward[index(earlier, '+')]).toBe(-1);
	});

	test('splits a symbol into its copies when an expression is expanded', () => {
		const earlier = atoms('$(a+b)^2$');
		const later = atoms('$a^2 + 2ab + b^2$');
		const { forward, backward, duplicates } = matchText(earlier, later);
		const laterA = later.flatMap((atom, index) => atom.key === 'a' ? [index] : []);
		const earlierA = earlier.findIndex((atom) => atom.key === 'a');
		expect(laterA).toHaveLength(2);
		expect(laterA.filter((index) => backward[index] === earlierA)).toHaveLength(1);
		const copy = laterA.find((index) => backward[index] === -1)!;
		expect(duplicates).toContainEqual({ side: 'later', index: copy, partner: earlierA });
		expect(forward[earlierA]).not.toBe(-1);
	});

	test('splits an equation into two equations', () => {
		const earlier = atoms('$ab = 0$');
		const later = atoms('$a = 0$|$b = 0$');
		const { forward, duplicates } = matchText(earlier, later);
		const b = earlier.findIndex((atom) => atom.key === 'b');
		const laterB = later.findIndex((atom) => atom.key === 'b');
		expect(forward[b]).toBe(laterB);
		expect(duplicates.filter((duplicate) => duplicate.side === 'later').map((duplicate) => later[duplicate.index]!.key).sort())
			.toEqual(['0', '=']);
	});

	test('matches single-character table cells by their order', () => {
		expect(moves('1|Alpha|2|Beta', '2|Beta|1|Alpha')).toEqual(['1', 'Alpha', '2', 'Beta']);
	});
});
