import { describe, it, expect } from 'vitest';
import type { LayerGroupMap } from '@versatiles/style';
import type { ExpressionSpecification, LayerSpecification, StyleSpecification } from 'maplibre-gl';
import { applyLayerStyles } from './apply_layer_styles';
import { emptyLayerStyles, migrateLayerStyles, type LayerStyles } from './layer_styles';

const groups = {
	land: { forest: ['land-forest'], urban: ['land-residential', 'land-park'] },
	water: { ocean: ['water-ocean'] },
	roads: { streets: { trunk: ['street-trunk'] } },
} as unknown as LayerGroupMap;

const style: StyleSpecification = {
	version: 8,
	sources: { osm: { type: 'vector', tiles: ['https://example.org/{z}/{x}/{y}'] } },
	layers: [
		{ id: 'background', type: 'background' },
		{ id: 'land-forest', type: 'fill', source: 'osm', 'source-layer': 'land', minzoom: 7 },
		{ id: 'land-residential', type: 'fill', source: 'osm', 'source-layer': 'land', minzoom: 10 },
		{ id: 'land-park', type: 'fill', source: 'osm', 'source-layer': 'land', minzoom: 11 },
		{ id: 'water-ocean', type: 'fill', source: 'osm', 'source-layer': 'ocean' },
	],
};

const zoomsOf = (s: StyleSpecification) =>
	Object.fromEntries(s.layers.map((l) => [l.id, [l.minzoom, l.maxzoom]]));

const paintOf = (s: StyleSpecification, id: string) =>
	(s.layers.find((l) => l.id === id) as { paint: Record<string, unknown> }).paint;

const linear = (...stops: unknown[]) =>
	['interpolate', ['linear'], ['zoom'], ...stops] as ExpressionSpecification;

/** A trunk street from z6 whose width grows from 0 at z6 to 2 at z10. */
const trunk: StyleSpecification = {
	...style,
	layers: [
		{
			id: 'street-trunk',
			type: 'line',
			source: 'osm',
			'source-layer': 'streets',
			minzoom: 6,
			paint: {
				'line-width': linear(6, 0, 10, 2),
				'line-color': ['step', ['zoom'], '#fff', 8, '#ff0'],
			},
			layout: { 'line-cap': 'round' },
		} as LayerSpecification,
	],
};

describe('applyLayerStyles', () => {
	it('moves a fade-in by as much as the min zoom moved', () => {
		const fading: StyleSpecification = {
			...style,
			layers: [
				{
					id: 'land-forest',
					type: 'fill',
					source: 'osm',
					'source-layer': 'land',
					paint: { 'fill-color': '#0f0', 'fill-opacity': linear(7, 0, 8, 1) },
				},
				{
					id: 'water-ocean',
					type: 'fill',
					source: 'osm',
					'source-layer': 'ocean',
					paint: { 'fill-opacity': linear(4, 0, 5, 1) },
				},
			],
		};
		const result = applyLayerStyles(
			fading,
			migrateLayerStyles({ land: { min: 6 }, water: { min: 6 } }, {}),
			groups
		);
		expect(paintOf(result, 'land-forest')['fill-opacity']).toEqual(linear(6, 0, 7, 1));
		expect(paintOf(result, 'land-forest')['fill-color']).toBe('#0f0');
		// Starting at z4, a min zoom of 6 moves its fade up by 2.
		expect(paintOf(result, 'water-ocean')['fill-opacity']).toEqual(linear(6, 0, 7, 1));
		// A layer with its own minzoom moves by the difference to it.
		const own = applyLayerStyles(
			{ ...fading, layers: [{ ...fading.layers[0], minzoom: 8 } as (typeof fading.layers)[0]] },
			migrateLayerStyles({ land: { min: 6 } }, {}),
			groups
		);
		expect(paintOf(own, 'land-forest')['fill-opacity']).toEqual(linear(5, 0, 6, 1));
	});

	it('sets a group range on all its layers, with a sub-group range over its parent', () => {
		const result = applyLayerStyles(
			style,
			migrateLayerStyles({ 'land.forest': { max: 12 }, land: { min: 6 } }, {}),
			groups
		);
		expect(zoomsOf(result)).toEqual({
			background: [undefined, undefined],
			'land-forest': [6, 12],
			'land-residential': [6, undefined],
			'land-park': [6, undefined],
			'water-ocean': [undefined, undefined],
		});
	});

	it('returns the style itself without styles', () => {
		expect(applyLayerStyles(style, emptyLayerStyles(), groups)).toBe(style);
	});

	it('moves every zoom curve with the min zoom, width as well as opacity', () => {
		const styles: LayerStyles = { groups: { roads: { minzoom: 4 } }, layers: {} };
		const result = applyLayerStyles(trunk, styles, groups);
		expect(result.layers[0].minzoom).toBe(4);
		expect(paintOf(result, 'street-trunk')['line-width']).toEqual(linear(4, 0, 8, 2));
	});

	it('moves step curves and colour outputs alike, and leaves values without a curve', () => {
		const styles: LayerStyles = { groups: {}, layers: { 'street-trunk': { minzoom: 9 } } };
		const result = applyLayerStyles(trunk, styles, groups);
		expect(paintOf(result, 'street-trunk')['line-color']).toEqual([
			'step',
			['zoom'],
			'#fff',
			11,
			'#ff0',
		]);
		expect(paintOf(result, 'street-trunk')['line-width']).toEqual(linear(9, 0, 13, 2));
		expect((result.layers[0] as { layout: unknown }).layout).toEqual({ 'line-cap': 'round' });
	});

	it('keeps the theme’s curves with the Keep ramp', () => {
		const styles: LayerStyles = { groups: { roads: { minzoom: 4, ramp: 'keep' } }, layers: {} };
		const result = applyLayerStyles(trunk, styles, groups);
		expect(result.layers[0].minzoom).toBe(4);
		expect(paintOf(result, 'street-trunk')).toEqual(paintOf(trunk, 'street-trunk'));
	});

	it('takes a layer’s ramp over its group’s', () => {
		const styles: LayerStyles = {
			groups: { roads: { minzoom: 4, ramp: 'keep' } },
			layers: { 'street-trunk': { ramp: 'shift' } },
		};
		const result = applyLayerStyles(trunk, styles, groups);
		expect(paintOf(result, 'street-trunk')['line-width']).toEqual(linear(4, 0, 8, 2));
	});

	it('leaves a fade-out tied to the max zoom where it is', () => {
		const label: StyleSpecification = {
			...style,
			layers: [
				{
					id: 'label-city',
					type: 'symbol',
					source: 'osm',
					'source-layer': 'place_labels',
					minzoom: 6,
					maxzoom: 14,
					paint: {
						'text-opacity': ['interpolate', ['linear'], ['zoom'], 13, 1, 14, 0],
						'text-halo-width': ['interpolate', ['linear'], ['zoom'], 6, 1, 10, 2],
					},
				},
			],
		};
		const labelGroups = { labels: { cities: ['label-city'] } } as unknown as LayerGroupMap;
		const result = applyLayerStyles(
			label,
			migrateLayerStyles({ labels: { min: 3 } }, {}),
			labelGroups
		);
		const paint = paintOf(result, 'label-city');
		expect(paint['text-opacity']).toEqual(['interpolate', ['linear'], ['zoom'], 13, 1, 14, 0]);
		expect(paint['text-halo-width']).toEqual(['interpolate', ['linear'], ['zoom'], 3, 1, 7, 2]);
	});

	it('keeps the curves of a layer with no start of its own', () => {
		const added: StyleSpecification = {
			...style,
			layers: [
				{
					id: 'new-line',
					type: 'line',
					source: 'osm',
					'source-layer': 'streets',
					paint: { 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.5, 18, 10] },
				},
			],
		};
		const addedGroups = { extra: ['new-line'] } as unknown as LayerGroupMap;
		const result = applyLayerStyles(
			added,
			migrateLayerStyles({ extra: { min: 8 } }, {}),
			addedGroups
		);
		expect(result.layers[0].minzoom).toBe(8);
		expect(paintOf(result, 'new-line')['line-width']).toEqual([
			'interpolate',
			['linear'],
			['zoom'],
			5,
			0.5,
			18,
			10,
		]);
	});
});
