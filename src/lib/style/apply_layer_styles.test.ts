import { describe, it, expect } from 'vitest';
import type { LayerGroupMap, TileJSONSpecification } from '@versatiles/style';
import type { ExpressionSpecification, LayerSpecification, StyleSpecification } from 'maplibre-gl';
import { applyLayerStyles } from './apply_layer_styles';
import { ONLINE_SUFFIX, splitByZoom } from './online';
import { rolesByLayer } from './roles';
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
		).style;
		expect(paintOf(result, 'land-forest')['fill-opacity']).toEqual(linear(6, 0, 7, 1));
		expect(paintOf(result, 'land-forest')['fill-color']).toBe('#0f0');
		// Starting at z4, a min zoom of 6 moves its fade up by 2.
		expect(paintOf(result, 'water-ocean')['fill-opacity']).toEqual(linear(6, 0, 7, 1));
		// A layer with its own minzoom moves by the difference to it.
		const own = applyLayerStyles(
			{ ...fading, layers: [{ ...fading.layers[0], minzoom: 8 } as (typeof fading.layers)[0]] },
			migrateLayerStyles({ land: { min: 6 } }, {}),
			groups
		).style;
		expect(paintOf(own, 'land-forest')['fill-opacity']).toEqual(linear(5, 0, 6, 1));
	});

	it('sets a group range on all its layers, with a sub-group range over its parent', () => {
		const result = applyLayerStyles(
			style,
			migrateLayerStyles({ 'land.forest': { max: 12 }, land: { min: 6 } }, {}),
			groups
		).style;
		expect(zoomsOf(result)).toEqual({
			background: [undefined, undefined],
			'land-forest': [6, 12],
			'land-residential': [6, undefined],
			'land-park': [6, undefined],
			'water-ocean': [undefined, undefined],
		});
	});

	it('returns the style itself without styles', () => {
		expect(applyLayerStyles(style, emptyLayerStyles(), groups)).toEqual({ style, unfaded: [] });
		expect(applyLayerStyles(style, emptyLayerStyles(), groups).style).toBe(style);
	});

	it('moves every zoom curve with the min zoom, width as well as opacity', () => {
		const styles: LayerStyles = { groups: { roads: { minzoom: 4 } }, layers: {} };
		const result = applyLayerStyles(trunk, styles, groups).style;
		expect(result.layers[0].minzoom).toBe(4);
		expect(paintOf(result, 'street-trunk')['line-width']).toEqual(linear(4, 0, 8, 2));
	});

	it('moves step curves and colour outputs alike, and leaves values without a curve', () => {
		const styles: LayerStyles = { groups: {}, layers: { 'street-trunk': { minzoom: 9 } } };
		const result = applyLayerStyles(trunk, styles, groups).style;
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
		const result = applyLayerStyles(trunk, styles, groups).style;
		expect(result.layers[0].minzoom).toBe(4);
		expect(paintOf(result, 'street-trunk')).toEqual(paintOf(trunk, 'street-trunk'));
	});

	it('takes a layer’s ramp over its group’s', () => {
		const styles: LayerStyles = {
			groups: { roads: { minzoom: 4, ramp: 'keep' } },
			layers: { 'street-trunk': { ramp: 'shift' } },
		};
		const result = applyLayerStyles(trunk, styles, groups).style;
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
		).style;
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
		).style;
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

describe('applyLayerStyles fades', () => {
	/** A forest fill of constant opacity 0.8 from z5 to z12. */
	const forest = (
		paint: Record<string, unknown> = { 'fill-opacity': 0.8 }
	): StyleSpecification => ({
		...style,
		layers: [
			{
				id: 'land-forest',
				type: 'fill',
				source: 'osm',
				'source-layer': 'land',
				minzoom: 5,
				maxzoom: 12,
				paint,
			} as LayerSpecification,
		],
	});
	const opacityOf = (s: StyleSpecification, id = 'land-forest') => paintOf(s, id)['fill-opacity'];
	const withLayer = (layer: LayerStyles['layers'][string]): LayerStyles => ({
		groups: {},
		layers: { 'land-forest': layer },
	});

	it('fades in from 0 at the min zoom to the layer’s own opacity', () => {
		const { style: result, unfaded } = applyLayerStyles(
			forest(),
			withLayer({ fadeIn: { zooms: 2 } }),
			groups
		);
		expect(opacityOf(result)).toEqual(linear(5, 0, 7, 0.8));
		expect(unfaded).toEqual([]);
	});

	it('carries an exponential curve into the expression', () => {
		const { style: result } = applyLayerStyles(
			forest(),
			withLayer({ fadeIn: { zooms: 2, curve: 1.5 } }),
			groups
		);
		expect(opacityOf(result)).toEqual([
			'interpolate',
			['exponential', 1.5],
			['zoom'],
			5,
			0,
			7,
			0.8,
		]);
	});

	it('fades out to 0 at the max zoom', () => {
		const { style: result } = applyLayerStyles(
			forest(),
			withLayer({ fadeOut: { zooms: 1 } }),
			groups
		);
		expect(opacityOf(result)).toEqual(linear(11, 0.8, 12, 0));
	});

	it('fades in at the new min zoom, after the ramp shift', () => {
		const fading = forest({ 'fill-opacity': linear(5, 0, 6, 1) });
		const { style: result } = applyLayerStyles(
			fading,
			{ groups: { land: { minzoom: 8, fadeIn: { zooms: 2 } } }, layers: {} },
			groups
		);
		expect(result.layers[0].minzoom).toBe(8);
		expect(opacityOf(result)).toEqual(linear(8, 0, 10, 1));
	});

	it('cuts in and out with fades of 0 zooms, the constant opacity a plain number', () => {
		const { style: result, unfaded } = applyLayerStyles(
			forest(),
			withLayer({ fadeIn: { zooms: 0 }, fadeOut: { zooms: 0 } }),
			groups
		);
		expect(opacityOf(result)).toBe(0.8);
		expect(unfaded).toEqual([]);
	});

	it('replaces the theme’s own fade-in', () => {
		const theme = forest({ 'fill-opacity': linear(5, 0, 6, 1) });
		const fadeIn = (zooms: number) =>
			opacityOf(applyLayerStyles(theme, withLayer({ fadeIn: { zooms } }), groups).style);
		expect(fadeIn(0)).toBe(1);
		expect(fadeIn(0.5)).toEqual(linear(5, 0, 5.5, 1));
	});

	it('replaces the theme’s fade-in after the ramp shift', () => {
		const theme = forest({ 'fill-opacity': linear(5, 0, 6, 1) });
		const at = (zooms: number) =>
			applyLayerStyles(
				theme,
				{ groups: { land: { minzoom: 8, fadeIn: { zooms } } }, layers: {} },
				groups
			).style;
		expect(at(0).layers[0].minzoom).toBe(8);
		expect(opacityOf(at(0))).toBe(1);
		expect(opacityOf(at(0.5))).toEqual(linear(8, 0, 8.5, 1));
	});

	it('fades in from where the opacity fades in when the layer has no min zoom', () => {
		const theme = forest({ 'fill-opacity': linear(6, 0, 7, 1) });
		const layer = { ...theme.layers[0] } as Record<string, unknown>;
		delete layer.minzoom;
		const { style: result } = applyLayerStyles(
			{ ...theme, layers: [layer as LayerSpecification] },
			withLayer({ fadeIn: { zooms: 2 } }),
			groups
		);
		expect(opacityOf(result)).toEqual(linear(6, 0, 8, 1));
	});

	it('replaces the theme’s own fade-out of a label', () => {
		const label: StyleSpecification = {
			...style,
			layers: [
				{
					id: 'label-city',
					type: 'symbol',
					source: 'osm',
					'source-layer': 'place_labels',
					maxzoom: 14,
					paint: { 'text-opacity': linear(13, 1, 14, 0) },
				},
			],
		};
		const labelGroups = { labels: { cities: ['label-city'] } } as unknown as LayerGroupMap;
		const fadeOut = (zooms: number) =>
			paintOf(
				applyLayerStyles(
					label,
					{ groups: { labels: { fadeOut: { zooms } } }, layers: {} },
					labelGroups
				).style,
				'label-city'
			)['text-opacity'];
		expect(fadeOut(0)).toBe(1);
		expect(fadeOut(2)).toEqual(linear(12, 1, 14, 0));
	});

	describe('a theme opacity that fades in and out', () => {
		const theme = forest({ 'fill-opacity': linear(5, 0, 6, 0.8, 11, 0.8, 12, 0) });
		const opacityWith = (layer: LayerStyles['layers'][string]) =>
			opacityOf(applyLayerStyles(theme, withLayer(layer), groups).style);

		it('moves only the fade-in with the min zoom', () => {
			expect(opacityWith({ minzoom: 3, fadeOut: { zooms: 1 } })).toEqual(
				linear(3, 0, 4, 0.8, 11, 0.8, 12, 0)
			);
			expect(opacityWith({ minzoom: 7 })).toEqual(linear(7, 0, 8, 0.8, 11, 0.8, 12, 0));
		});

		it('moves the fade-out with the max zoom', () => {
			expect(opacityWith({ maxzoom: 14 })).toEqual(linear(5, 0, 6, 0.8, 13, 0.8, 14, 0));
			expect(opacityWith({ maxzoom: 10 })).toEqual(linear(5, 0, 6, 0.8, 9, 0.8, 10, 0));
		});

		it('replaces the moved fade-out with the user’s', () => {
			expect(opacityWith({ maxzoom: 14, fadeOut: { zooms: 2 } })).toEqual(
				linear(5, 0, 6, 0.8, 12, 0.8, 14, 0)
			);
		});
	});

	it('shortens both fades alike when together they are longer than the zoom range', () => {
		// From z5 to z12 there are 7 zooms for 6 + 8: the fade-in gets 3, the fade-out 4.
		const { style: result } = applyLayerStyles(
			forest(),
			withLayer({ fadeIn: { zooms: 6 }, fadeOut: { zooms: 8 } }),
			groups
		);
		expect(opacityOf(result)).toEqual(linear(5, 0, 8, 0.8, 12, 0));
	});

	it('never starts a fade-out below the min zoom', () => {
		const { style: result } = applyLayerStyles(
			forest(),
			withLayer({ fadeOut: { zooms: 10 } }),
			groups
		);
		expect(opacityOf(result)).toEqual(linear(5, 0.8, 12, 0));
	});

	it('leaves a layer whose opacity depends on feature data, and lists it', () => {
		const data = forest({ 'fill-opacity': ['get', 'opacity'] });
		const { style: result, unfaded } = applyLayerStyles(
			data,
			withLayer({ fadeIn: { zooms: 2 }, fadeOut: { zooms: 1 } }),
			groups
		);
		expect(result.layers[0]).toEqual(data.layers[0]);
		expect(unfaded).toEqual(['land-forest']);
	});

	const online = {
		tilejson: '3.0.0',
		tiles: ['https://tiles.example.org/{z}/{x}/{y}'],
		vector_layers: [],
		minzoom: 0,
		maxzoom: 14,
	} as unknown as TileJSONSpecification;

	it('gives the online copy of a switch layer the switch fade only', () => {
		const styles = withLayer({ fadeIn: { zooms: 2 }, role: 'switch' });
		const { style: zoomed } = applyLayerStyles(forest(), styles, groups);
		const split = splitByZoom(zoomed, online, 9, rolesByLayer(styles, groups));
		// The offline copy below the switch keeps the user's fade where the layer first appears.
		expect(opacityOf(split)).toEqual(linear(5, 0, 7, 0.8));
		expect(opacityOf(split, 'land-forest' + ONLINE_SUFFIX)).toEqual(linear(9, 0, 10, 0.8));
	});

	it('keeps the user fade of an online layer at its min zoom', () => {
		const styles = withLayer({ minzoom: 10, ramp: 'keep', fadeIn: { zooms: 2 }, role: 'online' });
		const { style: zoomed } = applyLayerStyles(forest(), styles, groups);
		const split = splitByZoom(zoomed, online, 9, rolesByLayer(styles, groups));
		expect(split.layers.map((l) => l.id)).toEqual(['land-forest' + ONLINE_SUFFIX]);
		expect(opacityOf(split, 'land-forest' + ONLINE_SUFFIX)).toEqual(linear(10, 0, 12, 0.8));
	});

	it('moves the body of an opacity that fades in with its start, but not its fade-out', () => {
		const curve: StyleSpecification = {
			...style,
			layers: [
				{
					id: 'land-forest',
					type: 'fill',
					source: 'osm',
					'source-layer': 'land',
					minzoom: 5,
					paint: { 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 5, 0, 6, 1, 10, 0.5] },
				},
			],
		};
		const { style: result } = applyLayerStyles(
			curve,
			migrateLayerStyles({ land: { min: 3 } }, {}),
			groups
		);
		expect(paintOf(result, 'land-forest')['fill-opacity']).toEqual([
			'interpolate',
			['linear'],
			['zoom'],
			3,
			0,
			4,
			1,
			8,
			0.5,
		]);
	});
});
