/**
 * Matches the text of two slides character by character for Magic Move.
 *
 * Each slide is read as a sequence of atoms that stays close to the source: visible
 * characters, collapsed spaces, math glyphs, formatting markers such as `<strong>` and
 * block breaks. Markers never move on screen, but they take part in matching, so a run
 * stops where the formatting differs. Breaks never match, so a run never crosses a block.
 */

export type AtomKind = 'char' | 'space' | 'math' | 'marker' | 'break';

export interface MatchAtom {
	kind: AtomKind;
	/** Atoms match when their kinds and keys are equal. */
	key: string;
	/** The block (paragraph, cell, heading, object) that holds the atom. */
	block: number;
	/** The math expression that holds a math atom. */
	math?: number;
	/** ID of the nearest enclosing object, if any. */
	owner?: string;
}

export interface TextDuplicate {
	/** The slide whose atom has no partner of its own. */
	side: 'earlier' | 'later';
	index: number;
	/** The atom on the other slide that the duplicate splits from or merges into. */
	partner: number;
}

export interface TextMatch {
	/** For each atom of the earlier slide, the index of its partner on the later slide, or -1. */
	forward: number[];
	/** For each atom of the later slide, the index of its partner on the earlier slide, or -1. */
	backward: number[];
	/** Math glyphs that split from one glyph into several, or merge from several into one. */
	duplicates: TextDuplicate[];
}

/** Runs shorter than this only match as a whole block, or between blocks that are mostly the same text. */
const minimumFreeRun = 4;
/** Share of the shorter block that longer runs must cover before shorter runs may match between two blocks. */
const relatedBlockCoverage = 0.5;
/** Larger slide pairs skip character matching to keep slide changes responsive. */
const maximumCells = 4_000_000;
const letterOrNumber = /[\p{L}\p{N}]/u;
/** Scripts written without spaces match character by character; others match whole words. */
const unspacedScript = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const isWordCharacter = (atom: MatchAtom | undefined) =>
	atom?.kind === 'char' && letterOrNumber.test(atom.key) && !unspacedScript.test(atom.key);
const isWordBoundary = (atoms: MatchAtom[], position: number) =>
	!(isWordCharacter(atoms[position - 1]) && isWordCharacter(atoms[position]));

const isVisible = (atom: MatchAtom) => atom.kind === 'char' || atom.kind === 'math';

function visibleCounts(atoms: MatchAtom[]) {
	const counts = new Map<number, number>();
	for (const atom of atoms) if (isVisible(atom)) counts.set(atom.block, (counts.get(atom.block) ?? 0) + 1);
	return counts;
}

/**
 * Pairs the atoms of an earlier and a later slide. The result depends only on the order
 * of the two slides, so going back plays exactly the reverse of going forward.
 */
export function matchText(earlier: MatchAtom[], later: MatchAtom[]): TextMatch {
	const forward = new Array<number>(earlier.length).fill(-1);
	const backward = new Array<number>(later.length).fill(-1);
	const duplicates: TextDuplicate[] = [];
	const earlierBlocks = visibleCounts(earlier);
	const laterBlocks = visibleCounts(later);
	// Visible characters matched between two blocks; mostly shared blocks also match shorter runs.
	const blockPairs = new Map<string, number>();
	// Math expressions that share a run, in the order they were found.
	const mathPairs: Array<[number, number]> = [];
	const mathPairKeys = new Set<string>();

	const addMathPair = (left: number, right: number) => {
		const key = `${left}:${right}`;
		if (mathPairKeys.has(key)) return;
		mathPairKeys.add(key);
		mathPairs.push([left, right]);
	};

	const link = (left: number, right: number) => {
		forward[left] = right;
		backward[right] = left;
	};

	const available = (left: number, right: number) => {
		const a = earlier[left];
		const b = later[right];
		return a !== undefined && b !== undefined && forward[left] === -1 && backward[right] === -1 &&
			a.kind !== 'break' && a.kind === b.kind && a.key === b.key;
	};

	if (earlier.length * later.length <= maximumCells) {
		for (let pass = 0; pass < 500; pass++) {
			const candidates = findRuns(earlier.length, later.length, available)
				.map((run) => describeRun(run))
				.filter((run): run is DescribedRun => run !== undefined)
				.sort(compareRuns);
			let accepted = 0;
			for (const run of candidates) {
				if (!run.anchored()) continue;
				let free = true;
				for (let offset = 0; offset < run.length && free; offset++) free = available(run.left + offset, run.right + offset);
				if (!free) continue;
				for (let offset = 0; offset < run.length; offset++) {
					link(run.left + offset, run.right + offset);
					const a = earlier[run.left + offset]!;
					const b = later[run.right + offset]!;
					if (a.math !== undefined && b.math !== undefined) addMathPair(a.math, b.math);
				}
				const pair = `${run.leftBlock}:${run.rightBlock}`;
				blockPairs.set(pair, (blockPairs.get(pair) ?? 0) + run.visible);
				accepted++;
			}
			if (!accepted) break;
		}
	}

	matchSingleCharacterBlocks();
	pairRemainingMath();
	for (const [left, right] of mathPairs) matchMathSymbols(left, right);
	for (const [left, right] of mathPairs) findMathDuplicates(left, right);
	return { forward, backward, duplicates };

	interface DescribedRun {
		left: number;
		right: number;
		length: number;
		visible: number;
		leftBlock: number;
		rightBlock: number;
		sameOwner: boolean;
		distance: number;
		anchored(): boolean;
	}

	function describeRun({ left, right, length }: Run): DescribedRun | undefined {
		// Spaces and markers at either end do not show, so they do not count towards a run.
		const trimmable = (atom: MatchAtom) => atom.kind === 'space' || atom.kind === 'marker';
		const trim = () => {
			while (length > 0 && trimmable(earlier[left]!)) { left++; right++; length--; }
			while (length > 0 && trimmable(earlier[left + length - 1]!)) length--;
		};
		trim();
		// A run that starts or ends inside a word on either slide is cut back to whole words.
		while (length > 0 && !(isWordBoundary(earlier, left) && isWordBoundary(later, right))) { left++; right++; length--; }
		while (length > 0 && !(isWordBoundary(earlier, left + length) && isWordBoundary(later, right + length))) length--;
		trim();
		if (length <= 0) return undefined;
		let visible = 0;
		let hasMath = false;
		let hasWord = false;
		for (let offset = 0; offset < length; offset++) {
			const atom = earlier[left + offset]!;
			if (!isVisible(atom)) continue;
			visible++;
			if (atom.kind === 'math') hasMath = true;
			else if (letterOrNumber.test(atom.key)) hasWord = true;
		}
		// A lone character or a run of punctuation is too common to mean the same text.
		if (visible < 2 || (!hasMath && !hasWord)) return undefined;
		const first = earlier[left]!;
		const partner = later[right]!;
		const sameOwner = first.owner !== undefined && first.owner === partner.owner;
		const middle = (index: number, total: number) => total ? index / total : 0;
		return {
			left,
			right,
			length,
			visible,
			leftBlock: first.block,
			rightBlock: partner.block,
			sameOwner,
			distance: Math.abs(middle(left + length / 2, earlier.length) - middle(right + length / 2, later.length)),
			anchored: () => {
				const leftVisible = earlierBlocks.get(first.block) ?? 0;
				const rightVisible = laterBlocks.get(partner.block) ?? 0;
				const shared = blockPairs.get(`${first.block}:${partner.block}`) ?? 0;
				return hasMath || visible >= minimumFreeRun || visible === leftVisible || visible === rightVisible ||
					shared >= relatedBlockCoverage * Math.min(leftVisible, rightVisible);
			},
		};
	}

	function compareRuns(a: DescribedRun, b: DescribedRun) {
		return b.visible - a.visible ||
			Number(b.sameOwner) - Number(a.sameOwner) ||
			a.distance - b.distance ||
			a.left - b.left ||
			a.right - b.right;
	}

	/** Blocks that hold a single character, such as numbered table cells, match by order. */
	function matchSingleCharacterBlocks() {
		const singles = (atoms: MatchAtom[], counts: Map<number, number>, partners: number[]) => {
			const byKey = new Map<string, number[]>();
			atoms.forEach((atom, index) => {
				if (atom.kind !== 'char' || partners[index] !== -1 || counts.get(atom.block) !== 1) return;
				byKey.set(atom.key, [...(byKey.get(atom.key) ?? []), index]);
			});
			return byKey;
		};
		const left = singles(earlier, earlierBlocks, forward);
		const right = singles(later, laterBlocks, backward);
		for (const [key, indexes] of left) {
			const others = right.get(key) ?? [];
			for (let position = 0; position < Math.min(indexes.length, others.length); position++) {
				link(indexes[position]!, others[position]!);
			}
		}
	}

	function mathExpressions(atoms: MatchAtom[]) {
		const expressions = new Map<number, number[]>();
		atoms.forEach((atom, index) => {
			if (atom.kind === 'math' && atom.math !== undefined) {
				expressions.set(atom.math, [...(expressions.get(atom.math) ?? []), index]);
			}
		});
		return expressions;
	}

	/** Pairs each expression that shares no run with the expression on the other slide that shares most symbols. */
	function pairRemainingMath() {
		const left = mathExpressions(earlier);
		const right = mathExpressions(later);
		const keysOf = (atoms: MatchAtom[], indexes: number[]) => new Set(indexes.map((index) => atoms[index]!.key));
		const pairedLeft = new Set(mathPairs.map(([expression]) => expression));
		const pairedRight = new Set(mathPairs.map(([, expression]) => expression));
		const bestPartner = (keys: Set<string>, others: Map<number, number[]>, otherAtoms: MatchAtom[]) => {
			let best: number | undefined;
			let bestShared = 0;
			for (const [expression, indexes] of others) {
				const shared = [...keysOf(otherAtoms, indexes)].filter((key) => keys.has(key)).length;
				if (shared > bestShared) {
					best = expression;
					bestShared = shared;
				}
			}
			return best;
		};
		for (const [expression, indexes] of left) {
			if (pairedLeft.has(expression)) continue;
			const partner = bestPartner(keysOf(earlier, indexes), right, later);
			if (partner !== undefined) addMathPair(expression, partner);
		}
		for (const [expression, indexes] of right) {
			if (pairedRight.has(expression)) continue;
			const partner = bestPartner(keysOf(later, indexes), left, earlier);
			if (partner !== undefined) addMathPair(partner, expression);
		}
	}

	function atomsOf(atoms: MatchAtom[], expression: number) {
		const indexes: number[] = [];
		atoms.forEach((atom, index) => {
			if (atom.kind === 'math' && atom.math === expression) indexes.push(index);
		});
		return indexes;
	}

	/** Pairs the remaining symbols of two related expressions, so a term can move across an equals sign. */
	function matchMathSymbols(left: number, right: number) {
		const group = (atoms: MatchAtom[], indexes: number[], partners: number[]) => {
			const byKey = new Map<string, number[]>();
			for (const index of indexes) {
				if (partners[index] !== -1 || isDuplicate(atoms === earlier ? 'earlier' : 'later', index)) continue;
				const key = atoms[index]!.key;
				byKey.set(key, [...(byKey.get(key) ?? []), index]);
			}
			return byKey;
		};
		const leftSymbols = group(earlier, atomsOf(earlier, left), forward);
		const rightSymbols = group(later, atomsOf(later, right), backward);
		for (const [key, indexes] of leftSymbols) {
			const others = rightSymbols.get(key) ?? [];
			for (let position = 0; position < Math.min(indexes.length, others.length); position++) {
				link(indexes[position]!, others[position]!);
			}
		}
	}

	function isDuplicate(side: TextDuplicate['side'], index: number) {
		return duplicates.some((duplicate) => duplicate.side === side && duplicate.index === index);
	}

	/** Symbols left over on one side split from, or merge into, the same symbol of the related expression. */
	function findMathDuplicates(left: number, right: number) {
		const leftAtoms = atomsOf(earlier, left);
		const rightAtoms = atomsOf(later, right);
		const nearest = (index: number, ownIndexes: number[], otherIndexes: number[], ownAtoms: MatchAtom[], otherAtoms: MatchAtom[], otherPartners: number[]) => {
			const key = ownAtoms[index]!.key;
			const candidates = otherIndexes.filter((other) => otherAtoms[other]!.key === key);
			if (!candidates.length) return undefined;
			const position = ownIndexes.indexOf(index) / Math.max(1, ownIndexes.length - 1);
			// Prefer a symbol that also stays, so the duplicate visibly splits off a moving glyph.
			return candidates
				.map((candidate) => ({
					candidate,
					stays: otherPartners[candidate] !== -1,
					distance: Math.abs(otherIndexes.indexOf(candidate) / Math.max(1, otherIndexes.length - 1) - position),
				}))
				.sort((a, b) => Number(b.stays) - Number(a.stays) || a.distance - b.distance)[0]!.candidate;
		};
		for (const index of rightAtoms) {
			if (backward[index] !== -1 || isDuplicate('later', index)) continue;
			const partner = nearest(index, rightAtoms, leftAtoms, later, earlier, forward);
			if (partner !== undefined) duplicates.push({ side: 'later', index, partner });
		}
		for (const index of leftAtoms) {
			if (forward[index] !== -1 || isDuplicate('earlier', index)) continue;
			const partner = nearest(index, leftAtoms, rightAtoms, earlier, later, backward);
			if (partner !== undefined) duplicates.push({ side: 'earlier', index, partner });
		}
	}
}

interface Run {
	left: number;
	right: number;
	length: number;
}

/** Every maximal run of at least two equal, still unmatched atoms. */
function findRuns(leftLength: number, rightLength: number, available: (left: number, right: number) => boolean): Run[] {
	const runs: Run[] = [];
	let previous = new Uint32Array(rightLength + 1);
	let current = new Uint32Array(rightLength + 1);
	for (let left = 0; left < leftLength; left++) {
		for (let right = 0; right < rightLength; right++) {
			if (!available(left, right)) {
				current[right + 1] = 0;
				continue;
			}
			const length = previous[right]! + 1;
			current[right + 1] = length;
			if (length >= 2 && !available(left + 1, right + 1)) {
				runs.push({ left: left - length + 1, right: right - length + 1, length });
			}
		}
		[previous, current] = [current, previous];
	}
	return runs;
}
