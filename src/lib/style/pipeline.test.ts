import { afterEach, describe, it, expect, vi } from 'vitest';
import type { LayerGroupMap, Palette, TileJSONSpecification } from '@versatiles/style';
import type { StyleSpecification } from 'maplibre-gl';
import { buildStylerVectorStyle, type StylerSettings } from './pipeline';
import { vectorDefaults, type VectorState } from './config';

/** A theme of one fill whose opacity reads feature data, so that no fade can be applied to it. */
const theme: StyleSpecification = {
	version: 8,
	sources: {
		'versatiles-shortbread': { type: 'vector', tiles: ['https://example.org/{z}/{x}/{y}'] },
	},
	layers: [
		{
			id: 'land-forest',
			type: 'fill',
			source: 'versatiles-shortbread',
			'source-layer': 'land',
			minzoom: 5,
			paint: { 'fill-opacity': ['get', 'opacity'] },
		},
	],
};

/** The theme the mocked library builds; a test may swap it. */
let current = theme;

vi.mock('./config', async (original) => ({
	...(await original<typeof import('./config')>()),
	buildVectorStyle: () => structuredClone(current),
}));

const groups = { land: { forest: ['land-forest'] } } as unknown as LayerGroupMap;

const vector = {
	tilejson: '3.0.0',
	tiles: ['https://example.org/{z}/{x}/{y}'],
	vector_layers: [],
	minzoom: 0,
	maxzoom: 14,
} as unknown as TileJSONSpecification;

const settings: StylerSettings = {
	layerStyles: { groups: { land: { fadeIn: { zooms: 2 } } }, layers: {} },
	overChart: [],
	colorRelief: false,
	hillshadeZooms: {},
	layerPaint: {},
};

const build = (online?: { tileJSON: TileJSONSpecification; from: number }) =>
	buildStylerVectorStyle({
		styleKey: 'colorful' as Palette,
		state: vectorDefaults('colorful') as VectorState,
		assets: 'https://example.org',
		sources: { vector },
		groups,
		settings,
		...(online ? { online } : {}),
	});

describe('buildStylerVectorStyle', () => {
	const warning = {
		layerId: 'land-forest',
		group: 'land',
		kind: 'fade',
		message: 'Not faded: its opacity depends on feature data',
	};

	it('warns of a fade not applied without online tiles', () => {
		const { roles, warnings } = build();
		expect(roles).toBeUndefined();
		expect(warnings).toEqual([warning]);
	});

	it('warns of it apart from the source roles with online tiles', () => {
		const { roles, warnings } = build({ tileJSON: vector, from: 9 });
		expect(warnings).toEqual([warning]);
		expect(roles?.warnings).not.toContainEqual(warning);
	});

	it('returns the theme layers as built, before the layer styles and the switch to online tiles', () => {
		const { style, themeLayers } = buildStylerVectorStyle({
			styleKey: 'colorful' as Palette,
			state: vectorDefaults('colorful') as VectorState,
			assets: 'https://example.org',
			sources: { vector },
			groups,
			online: { tileJSON: vector, from: 9 },
			settings: {
				...settings,
				layerStyles: {
					groups: {},
					layers: { 'land-forest': { minzoom: 7, color: '#ff0000' } },
				},
			},
		});
		expect(themeLayers).toEqual(theme.layers);
		const drawn = style.layers.find((layer) => layer.id === 'land-forest');
		expect(drawn).toMatchObject({ minzoom: 7, paint: { 'fill-color': '#ff0000' } });
	});
});

describe('buildStylerVectorStyle merging layers', () => {
	const fill = (id: string, kind: string, color: string, minzoom: number) =>
		({
			id,
			type: 'fill',
			source: 'versatiles-shortbread',
			'source-layer': 'land',
			filter: ['==', ['get', 'kind'], kind],
			minzoom,
			paint: { 'fill-color': color },
		}) as StyleSpecification['layers'][number];
	const twoFills = (minzoom = 10): StyleSpecification => ({
		...theme,
		layers: [fill('land-a', 'a', '#f00', minzoom), fill('land-b', 'b', '#0f0', 10)],
	});
	const mergeGroups = { land: { all: ['land-a', 'land-b'] } } as unknown as LayerGroupMap;
	const mergeSettings = (layerStyles: StylerSettings['layerStyles']): StylerSettings => ({
		...settings,
		layerStyles,
	});
	const buildWith = (
		layerStyles: StylerSettings['layerStyles'],
		extra: Partial<Parameters<typeof buildStylerVectorStyle>[0]> = {}
	) =>
		buildStylerVectorStyle({
			styleKey: 'colorful' as Palette,
			state: vectorDefaults('colorful') as VectorState,
			assets: 'https://example.org',
			sources: { vector },
			groups: mergeGroups,
			settings: mergeSettings(layerStyles),
			...extra,
		});
	const ids = (style: StyleSpecification) => style.layers.map((layer) => layer.id);
	const mergeOn = { groups: { land: { merge: true } }, layers: {} };

	afterEach(() => {
		current = theme;
	});

	it('leaves the style as it is when no layer is set to merge', () => {
		current = twoFills();
		const plain = buildWith({ groups: {}, layers: {} });
		const off = buildWith({ groups: { land: { merge: false } }, layers: {} });
		expect(plain.merge).toBeUndefined();
		expect(off.merge).toBeUndefined();
		expect(ids(plain.style)).toEqual(['land-a', 'land-b', 'seavektra-chart']);
		expect(off.style).toEqual(plain.style);
	});

	it('merges the layers of a group set to merge and reports the run', () => {
		current = twoFills();
		const { style, merge } = buildWith(mergeOn);
		expect(ids(style)).toEqual(['land-a', 'seavektra-chart']);
		expect(merge?.runs).toEqual([{ id: 'land-a', members: ['land-a', 'land-b'] }]);
		expect(merge?.keptApart).toEqual([]);
	});

	it('keeps a layer apart that sets merge to false or is hidden', () => {
		current = twoFills();
		const own = buildWith({ ...mergeOn, layers: { 'land-b': { merge: false } } });
		expect(ids(own.style)).toEqual(['land-a', 'land-b', 'seavektra-chart']);
		const hidden = buildWith({ ...mergeOn, layers: { 'land-b': { hidden: true } } });
		expect(ids(hidden.style)).toContain('land-b');
		expect(hidden.merge?.runs).toEqual([]);
	});

	it('builds colour probes unmerged and without a report', () => {
		current = twoFills();
		const { style, merge } = buildWith(mergeOn, { probeColors: { 'land-a': '#123456' } });
		expect(ids(style)).toEqual(['land-a', 'land-b', 'seavektra-chart']);
		expect(merge).toBeUndefined();
	});

	it('gives a merged run the online copy of its first layer, with its role carried over', () => {
		current = twoFills(5);
		const layerStyles = {
			groups: { land: { merge: true, role: 'online' as const } },
			layers: {},
		};
		const { style, merge } = buildWith(layerStyles, { online: { tileJSON: vector, from: 9 } });
		expect(merge?.runs).toEqual([{ id: 'land-a', members: ['land-a', 'land-b'] }]);
		expect(ids(style)).toContain('land-a-online');
		expect(ids(style)).not.toContain('land-b-online');
		expect(ids(style)).not.toContain('land-b');
		expect(style.layers.find((layer) => layer.id === 'land-a-online')).toMatchObject({
			minzoom: 9,
		});
	});

	it('keeps auto layers apart that start on opposite sides of the switch zoom', () => {
		current = {
			...theme,
			layers: [fill('land-a', 'a', '#f00', 5), fill('land-b', 'b', '#0f0', 12)],
		};
		const { merge, style } = buildWith(
			{ groups: { land: { merge: true, role: 'auto' as const } }, layers: {} },
			{ online: { tileJSON: vector, from: 9 } }
		);
		expect(merge?.runs).toEqual([]);
		expect(merge?.keptApart).toContainEqual({
			id: 'land-b',
			kind: 'role',
			reason: expect.stringContaining('source role'),
		});
		expect(ids(style)).toEqual(expect.arrayContaining(['land-a', 'land-b-online']));
	});

	it('keeps an over-chart group apart from an under-chart one', () => {
		current = twoFills();
		const split = { land: { under: ['land-a'], over: ['land-b'] } } as unknown as LayerGroupMap;
		const { merge } = buildWith(mergeOn, {
			groups: split,
			settings: { ...mergeSettings(mergeOn), overChart: ['land.over'] },
		});
		expect(merge?.runs).toEqual([]);
		expect(merge?.keptApart).toContainEqual({
			id: 'land-b',
			kind: 'role',
			reason: expect.stringContaining('chart side'),
		});
	});

	it('still warns of an explicit role of a member that is not first after merging', () => {
		current = {
			...theme,
			layers: [
				fill('land-a', 'a', '#f00', 10),
				{ ...fill('land-b', 'b', '#0f0', 10), maxzoom: 9 } as StyleSpecification['layers'][number],
			],
		};
		const { merge, roles } = buildWith(
			{ groups: { land: { merge: true, role: 'online' as const } }, layers: {} },
			{ online: { tileJSON: vector, from: 9 } }
		);
		expect(merge?.runs).toEqual([{ id: 'land-a', members: ['land-a', 'land-b'] }]);
		expect(roles?.warnings).toContainEqual(
			expect.objectContaining({ layerId: 'land-b', kind: 'onlineBelowSwitch' })
		);
	});

	it('returns the layers before the merge for the warnings', () => {
		current = twoFills();
		const { style, unmergedLayers } = buildWith(mergeOn);
		expect(ids(style)).toEqual(['land-a', 'seavektra-chart']);
		expect(unmergedLayers.map((layer) => layer.id)).toEqual(['land-a', 'land-b']);
	});
});
