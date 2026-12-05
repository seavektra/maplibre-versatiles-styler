import { describe, it, expect, vi } from 'vitest';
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

vi.mock('./config', async (original) => ({
	...(await original<typeof import('./config')>()),
	buildVectorStyle: () => structuredClone(theme),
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
		message: 'fade not applied: opacity depends on feature data',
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
});
