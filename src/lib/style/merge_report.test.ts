import { describe, expect, it } from 'vitest';
import type { MergeReport } from './merge_layers';
import type { StyleSpecification } from 'maplibre-gl';
import {
	changeableNote,
	groupRowSummaries,
	mapLayerId,
	mergeIndex,
	mergeOfGroup,
} from './merge_report';

const report: MergeReport = {
	runs: [{ id: 'a', members: ['a', 'b', 'c'] }],
	keptApart: [
		{ id: 'd', kind: 'dashed', reason: 'dashed line' },
		{ id: 'e', kind: 'layout', key: 'line-cap', reason: 'line-cap differs from f' },
		{ id: 'f', kind: 'layout', key: 'line-cap', reason: 'line-cap differs from e' },
		{ id: 'g', kind: 'alone', reason: 'nothing next to it to merge with' },
	],
};

describe('mapLayerId', () => {
	const index = mergeIndex(report);

	it('names the run of a merged layer, with the suffix of its copy', () => {
		expect(mapLayerId(index, 'b')).toBe('a');
		expect(mapLayerId(index, 'c-online')).toBe('a-online');
		expect(mapLayerId(index, 'c-fallback')).toBe('a-fallback');
	});

	it('leaves any other layer as it is', () => {
		expect(mapLayerId(index, 'd')).toBe('d');
		expect(mapLayerId(mergeIndex(undefined), 'b')).toBe('b');
	});
});

describe('changeableNote', () => {
	it('names the key of a layout or paint difference', () => {
		expect(changeableNote(report.keptApart[1])).toBe('line-cap differs');
	});

	it('has none for a reason a person cannot change', () => {
		expect(changeableNote(report.keptApart[3])).toBeUndefined();
	});
});

describe('mergeOfGroup', () => {
	const index = mergeIndex(report);

	it('counts the layers, the map layers they come to and the notes', () => {
		const result = mergeOfGroup(index, ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'x']);
		expect(result).toMatchObject({ layers: 7, drawn: 5, kept: 4, merging: true });
		expect(result.notes).toEqual([
			["dashed line (a dash pattern can't change per feature on iOS)", ['d']],
			['line-cap differs', ['e', 'f']],
		]);
	});

	it('counts a layer given twice once', () => {
		expect(mergeOfGroup(index, ['a', 'a', 'b', 'd', 'd'])).toMatchObject({ layers: 3, drawn: 2 });
	});

	it('says no layer merges when every one was kept apart', () => {
		expect(mergeOfGroup(index, ['d', 'g'])).toMatchObject({ merging: false, kept: 2 });
	});
});

describe('groupRowSummaries', () => {
	type L = StyleSpecification['layers'][number];
	const line = (id: string, extra: object = {}) =>
		({ id, type: 'line', source: 's', 'source-layer': 'streets', ...extra }) as L;
	const index = mergeIndex({
		runs: [{ id: 'a', members: ['a', 'b'] }],
		keptApart: [],
	});
	const unmerged = [
		line('a', { minzoom: 5, maxzoom: 12 }),
		line('b', { minzoom: 8 }),
		line('z', { minzoom: 3 }),
	];
	const ids = new Set(['a', 'b', 'z']);

	it('lists each merged layer under its own id and zooms', () => {
		const map = [line('a', { minzoom: 5 }), line('z', { minzoom: 3 })];
		expect(groupRowSummaries(map, unmerged, ids, index)).toEqual([
			{ id: 'a', sourceLayer: 'streets', min: 5, max: 12 },
			{ id: 'b', sourceLayer: 'streets', min: 8 },
			{ id: 'z', sourceLayer: 'streets', min: 3 },
		]);
	});

	it('keeps the rows of the online and fallback copies, narrowed to their zooms', () => {
		const map = [
			line('a-fallback', { minzoom: 5, maxzoom: 9 }),
			line('a-online', { minzoom: 9 }),
			line('z', { minzoom: 3 }),
			line('z-online', { minzoom: 10 }),
		];
		const rows = groupRowSummaries(map, unmerged, ids, index);
		expect(rows.map((r) => [r.id, r.min, r.max])).toEqual([
			['a-fallback', 5, 9],
			['b-fallback', 8, 9],
			['a-online', 9, 12],
			['b-online', 9, undefined],
			['z', 3, undefined],
			['z-online', 10, undefined],
		]);
	});

	it('leaves out the run members of another group', () => {
		const rows = groupRowSummaries([line('a')], unmerged, new Set(['b']), index);
		expect(rows.map((r) => r.id)).toEqual(['b']);
	});
});
