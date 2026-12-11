import { describe, expect, it } from 'vitest';
import {
	createPropertyExpression,
	featureFilter,
	latest,
	validateStyleMin,
} from '@maplibre/maplibre-gl-style-spec';
import type { StylePropertySpecification } from '@maplibre/maplibre-gl-style-spec';
import type { StyleSpecification } from 'maplibre-gl';
import { mergeStyleLayers } from './merge_layers';

type Layer = StyleSpecification['layers'][number];

const fill = (id: string, filter: unknown, color: string, extra: Record<string, unknown> = {}) =>
	({
		id,
		type: 'fill',
		source: 'osm',
		'source-layer': 'streets',
		filter,
		paint: { 'fill-color': color },
		...extra,
	}) as Layer;

const line = (id: string, filter: unknown, paint: Record<string, unknown> = {}) =>
	({
		id,
		type: 'line',
		source: 'osm',
		'source-layer': 'streets',
		filter,
		paint: { 'line-color': '#000', ...paint },
	}) as Layer;

const styleOf = (...layers: Layer[]) =>
	({ version: 8, sources: {}, layers }) as unknown as StyleSpecification;

const all = () => true;
const ids = (style: StyleSpecification) => style.layers.map((l) => l.id);

interface Merged {
	filter: unknown;
	layout: Record<string, unknown>;
	paint: Record<string, unknown>;
}
const first = (style: StyleSpecification) => style.layers[0] as unknown as Merged;

/** Parses a value as MapLibre does for the property, and fails the test when it rejects it. */
function expectValid(value: unknown, group: string, key: string) {
	const spec = (latest as unknown as Record<string, Record<string, StylePropertySpecification>>)[
		group
	][key];
	if (!spec) throw new Error(`no spec for ${group} ${key}`);
	const parsed = createPropertyExpression(value, `layers[0].${group.split('_')[0]}.${key}`, spec);
	if (parsed.result !== 'success') {
		throw new Error(`${key}: ${parsed.value.map((e) => e.message).join('; ')}`);
	}
	return parsed.value;
}

/** Validates every paint and sort key of the merged layer and the style as a whole. */
function expectValidStyle(style: StyleSpecification) {
	for (const layer of style.layers as unknown as (Merged & { type: string })[]) {
		for (const [k, v] of Object.entries(layer.paint ?? {}))
			expectValid(v, `paint_${layer.type}`, k);
		for (const [k, v] of Object.entries(layer.layout ?? {}))
			expectValid(v, `layout_${layer.type}`, k);
		expect(featureFilter(layer.filter as never, 'layers[0].filter')).toBeDefined();
	}
	const full = { ...style, sources: { osm: { type: 'vector', url: 'x' } } };
	expect(validateStyleMin(full as never)).toEqual([]);
}

describe('mergeStyleLayers', () => {
	it('merges adjacent fills with disjoint filters into one layer', () => {
		const result = mergeStyleLayers(
			styleOf(fill('a', ['==', 'kind', 'x'], '#111'), fill('b', ['==', 'kind', 'y'], '#222')),
			all
		);
		expect(ids(result.style)).toEqual(['a']);
		expect(result.runs).toEqual([{ id: 'a', members: ['a', 'b'] }]);
		expect(result.keptApart).toEqual([]);
		const merged = result.style.layers[0] as unknown as {
			paint: Record<string, unknown>;
			layout: Record<string, unknown>;
		};
		expect(merged.paint['fill-color']).toEqual([
			'case',
			['==', ['get', 'kind'], 'x'],
			'#111',
			'#222',
		]);
		expect(merged.layout['fill-sort-key']).toBeDefined();
	});

	it('records the members in the metadata and keeps the first member metadata', () => {
		const first = fill('a', ['==', 'kind', 'x'], '#111', { metadata: { note: 1 } });
		const result = mergeStyleLayers(
			styleOf(
				first,
				fill('b', ['==', 'kind', 'y'], '#222'),
				fill('c', ['==', 'kind', 'z'], '#333')
			),
			all
		);
		expect((result.style.layers[0] as { metadata?: unknown }).metadata).toEqual({
			note: 1,
			'seavektra:mergedFrom': ['a', 'b', 'c'],
		});
	});

	it('ends a run at a layer that is not eligible', () => {
		const result = mergeStyleLayers(
			styleOf(
				fill('a', ['==', 'kind', 'x'], '#111'),
				fill('mid', ['==', 'kind', 'm'], '#999'),
				fill('b', ['==', 'kind', 'y'], '#222')
			),
			(id) => id !== 'mid'
		);
		expect(ids(result.style)).toEqual(['a', 'mid', 'b']);
		expect(result.runs).toEqual([]);
		expect(result.keptApart.map((k) => k.id)).toEqual(['a', 'b']);
		expect(result.keptApart[0].reason).toBe('nothing next to it to merge with');
	});

	it('ends a run at a hidden layer', () => {
		const hidden = fill('mid', ['==', 'kind', 'm'], '#999', { layout: { visibility: 'none' } });
		const result = mergeStyleLayers(
			styleOf(
				fill('a', ['==', 'kind', 'x'], '#111'),
				hidden,
				fill('b', ['==', 'kind', 'y'], '#222')
			),
			all
		);
		expect(ids(result.style)).toEqual(['a', 'mid', 'b']);
		expect(result.keptApart).toEqual([
			{ id: 'a', kind: 'alone', reason: 'nothing next to it to merge with' },
			{ id: 'mid', kind: 'unmergeable', reason: 'hidden' },
			{ id: 'b', kind: 'alone', reason: 'nothing next to it to merge with' },
		]);
	});

	it('lists an eligible layer with its own sort key', () => {
		const sorted = line('a', ['==', 'kind', 'x']);
		(sorted as unknown as Merged).layout = { 'line-sort-key': 2 };
		const result = mergeStyleLayers(styleOf(sorted, line('b', ['==', 'kind', 'y'])), all);
		expect(result.keptApart).toEqual([
			{ id: 'a', kind: 'unmergeable', reason: 'has its own line-sort-key' },
			{ id: 'b', kind: 'alone', reason: 'nothing next to it to merge with' },
		]);
	});

	it('keeps a dashed line apart from a solid one', () => {
		const result = mergeStyleLayers(
			styleOf(
				line('solid', ['==', 'kind', 'x']),
				line('dashed', ['==', 'kind', 'y'], { 'line-dasharray': [2, 2] })
			),
			all
		);
		expect(result.runs).toEqual([]);
		expect(result.keptApart).toEqual([
			{ id: 'solid', kind: 'dashed', reason: 'dashed line' },
			{ id: 'dashed', kind: 'dashed', reason: 'dashed line' },
		]);
	});

	it('keeps layers apart whose layout differs', () => {
		const round = { ...line('a', ['==', 'kind', 'x']), layout: { 'line-cap': 'round' } } as Layer;
		const result = mergeStyleLayers(styleOf(round, line('b', ['==', 'kind', 'y'])), all);
		expect(result.keptApart[0]).toEqual({
			id: 'a',
			kind: 'layout',
			key: 'line-cap',
			reason: 'line-cap differs from b',
		});
	});

	it('keeps layers apart whose filters may overlap', () => {
		const result = mergeStyleLayers(
			styleOf(fill('a', ['==', 'kind', 'x'], '#111'), fill('b', ['has', 'name'], '#222')),
			all
		);
		expect(ids(result.style)).toEqual(['a', 'b']);
		expect(result.keptApart).toEqual([
			{ id: 'a', kind: 'overlap', reason: 'may draw the same features as b' },
			{ id: 'b', kind: 'overlap', reason: 'may draw the same features as a' },
		]);
	});

	it('keeps layers apart with a different key', () => {
		const result = mergeStyleLayers(
			styleOf(fill('a', ['==', 'kind', 'x'], '#111'), fill('b', ['==', 'kind', 'y'], '#222')),
			all,
			(l) => l.id
		);
		expect(result.keptApart[0]).toMatchObject({
			kind: 'role',
			reason: 'different source role or chart side from b',
		});
	});

	it('keeps layers apart on different tile layers', () => {
		const other = fill('b', ['==', 'kind', 'y'], '#222', { 'source-layer': 'bridges' });
		const result = mergeStyleLayers(styleOf(fill('a', ['==', 'kind', 'x'], '#111'), other), all);
		expect(result.keptApart.map((k) => k.reason)).toEqual([
			'nothing next to it to merge with',
			'nothing next to it to merge with',
		]);
		expect(result.keptApart.map((k) => k.kind)).toEqual(['alone', 'alone']);
	});

	it('starts a new run when a layer overlaps an earlier member but not the last', () => {
		const result = mergeStyleLayers(
			styleOf(
				fill('a', ['==', 'kind', 'x'], '#111'),
				fill('b', ['==', 'kind', 'y'], '#222'),
				fill('c', ['==', 'kind', 'x'], '#333')
			),
			all
		);
		expect(result.runs).toEqual([{ id: 'a', members: ['a', 'b'] }]);
		expect(result.keptApart).toEqual([
			{ id: 'c', kind: 'overlap', reason: 'may draw the same features as a' },
		]);
	});

	it('keeps every member apart when the run cannot be merged', () => {
		const result = mergeStyleLayers(
			styleOf(
				fill('a', ['==', 'kind', 'x'], '#111', { minzoom: 4, maxzoom: 10.5 }),
				fill('b', ['==', 'kind', 'y'], '#222', { minzoom: 5, maxzoom: 12 })
			),
			all
		);
		expect(ids(result.style)).toEqual(['a', 'b']);
		expect(result.keptApart).toHaveLength(2);
		expect(result.keptApart[0].kind).toBe('run');
		expect(result.keptApart[0].reason).toContain('fractional zoom');
		expect(result.keptApart[1].reason).toBe(result.keptApart[0].reason);
	});

	it('leaves layers that are not line or fill layers alone', () => {
		const symbol = { id: 's', type: 'symbol', source: 'osm', 'source-layer': 'streets' } as Layer;
		const result = mergeStyleLayers(styleOf(symbol), all);
		expect(ids(result.style)).toEqual(['s']);
		expect(result.keptApart).toEqual([
			{ id: 's', kind: 'unmergeable', reason: 'not a line or fill layer' },
		]);
	});

	it('names a line or fill layer without a tile layer', () => {
		const bare = { id: 'f', type: 'fill', source: 'osm' } as Layer;
		const result = mergeStyleLayers(styleOf(bare), all);
		expect(result.keptApart).toEqual([
			{ id: 'f', kind: 'unmergeable', reason: 'not on a tile layer' },
		]);
	});

	it('treats default and absent layout and paint values alike', () => {
		const visible = {
			...line('b', ['==', 'kind', 'y']),
			layout: { visibility: 'visible', 'line-cap': 'butt' },
		} as Layer;
		const result = mergeStyleLayers(styleOf(line('a', ['==', 'kind', 'x']), visible), all);
		expect(result.runs).toEqual([{ id: 'a', members: ['a', 'b'] }]);
	});

	it('never says there is nothing to merge with next to a neighbour', () => {
		const odd = line('b', ['==', 'kind', 'y']);
		(odd as unknown as Merged).paint = { 'line-color': '#000', 'line-translate': [1, 1] };
		const result = mergeStyleLayers(styleOf(line('a', ['==', 'kind', 'x']), odd), all);
		expect(result.keptApart[0].kind).toBe('paint');
		expect(result.keptApart[0].key).toBe('line-translate');
		expect(result.keptApart[0].reason).toBe(
			'line-translate differs and MapLibre Native iOS cannot vary it per feature'
		);
	});

	describe('merged output', () => {
		it('is valid style, paint and sort key expressions', () => {
			const result = mergeStyleLayers(
				styleOf(
					line('a', ['==', 'kind', 'x'], {
						'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1, 14, 4],
					}),
					line('b', ['==', 'kind', 'y'], { 'line-width': 2, 'line-color': '#f00' }),
					line('c', ['==', 'kind', 'z'], { 'line-width': 3 })
				),
				all
			);
			expect(result.runs).toHaveLength(1);
			expectValidStyle(result.style);
		});

		it('merges zoom curves, taking the stops of the other members', () => {
			const result = mergeStyleLayers(
				styleOf(
					line('a', ['==', 'kind', 'x'], {
						'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1, 14, 4],
					}),
					line('b', ['==', 'kind', 'y'], {
						'line-width': ['interpolate', ['linear'], ['zoom'], 12, 6, 16, 8],
					})
				),
				all
			);
			const width = first(result.style).paint['line-width'] as unknown[];
			expect(width.slice(0, 3)).toEqual(['interpolate', ['linear'], ['zoom']]);
			expect(width.filter((_, i) => i >= 3 && i % 2 === 1)).toEqual([10, 12, 14, 16]);
			const expression = expectValid(width, 'paint_line', 'line-width');
			const at = (kind: string, zoom: number) =>
				(expression as { evaluate: (g: unknown, f: unknown) => number }).evaluate(
					{ zoom },
					{ type: 1, properties: { kind } }
				);
			expect(at('x', 10)).toBe(1);
			expect(at('x', 14)).toBe(4);
			expect(at('x', 12)).toBe(2.5);
			expect(at('y', 12)).toBe(6);
			expect(at('y', 10)).toBe(6);
			expect(at('y', 14)).toBe(7);
			expectValidStyle(result.style);
		});

		it('merges step curves', () => {
			const result = mergeStyleLayers(
				styleOf(
					line('a', ['==', 'kind', 'x'], { 'line-width': ['step', ['zoom'], 1, 12, 3] }),
					line('b', ['==', 'kind', 'y'], { 'line-width': 5 })
				),
				all
			);
			expect(first(result.style).paint['line-width']).toEqual([
				'step',
				['zoom'],
				['case', ['==', ['get', 'kind'], 'x'], 1, 5],
				12,
				['case', ['==', ['get', 'kind'], 'x'], 3, 5],
			]);
			expectValidStyle(result.style);
		});

		it('puts the zoom range of a member in the merged filter', () => {
			const result = mergeStyleLayers(
				styleOf(
					fill('a', ['==', 'kind', 'x'], '#111', { minzoom: 4, maxzoom: 10 }),
					fill('b', ['==', 'kind', 'y'], '#222', { minzoom: 6, maxzoom: 12 })
				),
				all
			);
			const merged = result.style.layers[0] as unknown as Merged & {
				minzoom: number;
				maxzoom: number;
			};
			expect([merged.minzoom, merged.maxzoom]).toEqual([4, 12]);
			expect(merged.filter).toEqual([
				'any',
				['all', ['==', ['get', 'kind'], 'x'], ['<', ['zoom'], 10]],
				['all', ['==', ['get', 'kind'], 'y'], ['>=', ['zoom'], 6]],
			]);
			const matches = featureFilter(merged.filter as never, 'layers[0].filter').filter;
			const at = (zoom: number, kind: string) =>
				matches({ zoom }, { type: 3, properties: { kind } } as never);
			expect([at(5, 'x'), at(5, 'y'), at(9, 'x'), at(9, 'y')]).toEqual([true, false, true, true]);
			expect([at(10, 'x'), at(10, 'y'), at(11, 'y')]).toEqual([false, true, true]);
			expectValidStyle(result.style);
		});

		it('numbers the members in the sort key', () => {
			const result = mergeStyleLayers(
				styleOf(
					fill('a', ['==', 'kind', 'x'], '#111'),
					fill('b', ['==', 'kind', 'y'], '#222'),
					fill('c', ['==', 'kind', 'z'], '#333')
				),
				all
			);
			expect(first(result.style).layout['fill-sort-key']).toEqual([
				'case',
				['==', ['get', 'kind'], 'x'],
				0,
				['==', ['get', 'kind'], 'y'],
				1,
				2,
			]);
			expectValidStyle(result.style);
		});

		it('keeps zoom clauses of a member filter out of the case conditions', () => {
			const result = mergeStyleLayers(
				styleOf(
					fill('a', ['all', ['==', ['get', 'kind'], 'x'], ['>=', ['zoom'], 8]], '#111'),
					fill('b', ['==', 'kind', 'y'], '#222')
				),
				all
			);
			expect(result.runs).toHaveLength(1);
			const merged = first(result.style);
			expect(merged.paint['fill-color']).toEqual([
				'case',
				['==', ['get', 'kind'], 'x'],
				'#111',
				'#222',
			]);
			expect(JSON.stringify(merged.layout['fill-sort-key'])).not.toContain('zoom');
			expect(JSON.stringify(merged.filter)).toContain('"zoom"');
			expectValidStyle(result.style);
		});

		it('keeps layers apart when only some set an outline color', () => {
			const result = mergeStyleLayers(
				styleOf(
					fill('a', ['==', 'kind', 'x'], '#111', {
						paint: { 'fill-color': '#111', 'fill-outline-color': '#f00' },
					}),
					fill('b', ['==', 'kind', 'y'], '#222')
				),
				all
			);
			expect(result.runs).toEqual([]);
			expect(result.keptApart.map((k) => k.kind)).toEqual(['outline', 'outline']);
			expect(result.keptApart.map((k) => k.reason)).toEqual([
				'fill-outline-color is set on a but not on b',
				'fill-outline-color is set on a but not on b',
			]);
		});

		it('does not set an outline color when no member sets one', () => {
			const result = mergeStyleLayers(
				styleOf(fill('a', ['==', 'kind', 'x'], '#111'), fill('b', ['==', 'kind', 'y'], '#222')),
				all
			);
			expect(result.runs).toHaveLength(1);
			expect(first(result.style).paint).not.toHaveProperty('fill-outline-color');
		});

		it('merges outline colors that are all set, per feature', () => {
			const paint = (c: string) => ({ 'fill-color': c, 'fill-outline-color': c });
			const result = mergeStyleLayers(
				styleOf(
					fill('a', ['==', 'kind', 'x'], '#111', { paint: paint('#111') }),
					fill('b', ['==', 'kind', 'y'], '#222', { paint: paint('#222') })
				),
				all
			);
			expect(first(result.style).paint['fill-outline-color']).toEqual([
				'case',
				['==', ['get', 'kind'], 'x'],
				'#111',
				'#222',
			]);
			expectValidStyle(result.style);
		});

		it('ignores the outline color when fill-antialias is false', () => {
			const result = mergeStyleLayers(
				styleOf(
					fill('a', ['==', 'kind', 'x'], '#111', {
						paint: { 'fill-color': '#111', 'fill-antialias': false, 'fill-outline-color': '#f00' },
					}),
					fill('b', ['==', 'kind', 'y'], '#222', {
						paint: { 'fill-color': '#222', 'fill-antialias': false },
					})
				),
				all
			);
			expect(result.runs).toHaveLength(1);
			expect(first(result.style).paint).not.toHaveProperty('fill-outline-color');
			expectValidStyle(result.style);
		});

		it('does not read a comparison with a collator as equality', () => {
			const result = mergeStyleLayers(
				styleOf(
					fill(
						'a',
						['==', ['get', 'kind'], 'x', ['collator', { 'case-sensitive': false }]],
						'#111'
					),
					fill('b', ['==', ['get', 'kind'], 'X'], '#222')
				),
				all
			);
			expect(result.runs).toEqual([]);
			expect(result.keptApart[0].reason).toBe('may draw the same features as b');
		});

		it('keeps layers apart whose zoom curve reads feature data', () => {
			const result = mergeStyleLayers(
				styleOf(
					line('a', ['==', 'kind', 'x'], {
						'line-width': ['interpolate', ['linear'], ['zoom'], 10, ['get', 'w'], 14, 4],
					}),
					line('b', ['==', 'kind', 'y'], { 'line-width': 2 })
				),
				all
			);
			expect(result.runs).toEqual([]);
			expect(result.keptApart[0].reason).toBe(
				'line-width has a zoom curve whose values read feature data'
			);
		});

		it('keeps layers apart whose curve changes between whole zooms', () => {
			const result = mergeStyleLayers(
				styleOf(
					line('a', ['==', 'kind', 'x'], {
						'line-opacity': ['interpolate', ['linear'], ['zoom'], 9.999, 0, 10, 1],
					}),
					line('b', ['==', 'kind', 'y'], { 'line-opacity': 1 })
				),
				all
			);
			expect(result.runs).toEqual([]);
			expect(result.keptApart[0].reason).toBe('line-opacity changes between whole zooms (a fade)');
		});

		it('keeps an identical fractional curve as a zoom-only curve', () => {
			const curve = ['interpolate', ['linear'], ['zoom'], 9.999, 0, 10, 1];
			const result = mergeStyleLayers(
				styleOf(
					line('a', ['==', 'kind', 'x'], { 'line-opacity': curve }),
					line('b', ['==', 'kind', 'y'], { 'line-opacity': curve })
				),
				all
			);
			expect(first(result.style).paint['line-opacity']).toEqual(curve);
		});

		it('keeps a member whose filter reads the zoom apart when nothing else separates it', () => {
			const result = mergeStyleLayers(
				styleOf(fill('a', ['>=', ['zoom'], 8], '#111'), fill('b', ['==', 'kind', 'y'], '#222')),
				all
			);
			expect(result.runs).toEqual([]);
			expect(result.keptApart[0].reason).toBe('may draw the same features as b');
		});

		it('names a legacy function', () => {
			const result = mergeStyleLayers(
				styleOf(
					line('a', ['==', 'kind', 'x'], {
						'line-width': { property: 'w', stops: [[1, 2]] },
					}),
					line('b', ['==', 'kind', 'y'], { 'line-width': 2 })
				),
				all
			);
			expect(result.keptApart[0].reason).toBe('line-width is a legacy function');
		});
	});
});
