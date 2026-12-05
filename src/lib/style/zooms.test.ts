import { describe, it, expect } from 'vitest';
import type { LayerGroupMap } from '@versatiles/style';
import type { StyleSpecification } from 'maplibre-gl';
import {
	groupLayerSummaries,
	groupZoomDefaults,
	layerIdsOfGroup,
	parseLayerZooms,
	tileLayerZooms,
} from './zooms';

const groups = {
	land: { forest: ['land-forest'], urban: ['land-residential', 'land-park'] },
	water: { ocean: ['water-ocean'] },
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

describe('layerIdsOfGroup', () => {
	it('finds the layers under a group and its sub-groups', () => {
		expect(layerIdsOfGroup(groups, 'land')).toEqual([
			'land-forest',
			'land-residential',
			'land-park',
		]);
		expect(layerIdsOfGroup(groups, 'land.urban')).toEqual(['land-residential', 'land-park']);
		expect(layerIdsOfGroup(groups, 'land.nothing')).toEqual([]);
	});
});

describe('groupZoomDefaults', () => {
	it('gives each group the widest range of its layers', () => {
		expect(groupZoomDefaults(style, groups)).toEqual({
			land: { min: 7 },
			'land.forest': { min: 7 },
			'land.urban': { min: 10 },
			water: { min: 0 },
			'water.ocean': { min: 0 },
		});
	});
});

describe('parseLayerZooms', () => {
	it('keeps valid zooms and drops anything else', () => {
		expect(
			parseLayerZooms({
				land: { min: 6, max: 30 },
				water: { min: 'x' },
				roads: null,
				'roads.streets': { max: 14 },
			})
		).toEqual({ land: { min: 6 }, 'roads.streets': { max: 14 } });
		expect(parseLayerZooms(null)).toEqual({});
		expect(parseLayerZooms([1])).toEqual({});
	});
});

describe('tileLayerZooms', () => {
	it('gives each tile layer its zooms within the tileset', () => {
		expect(
			tileLayerZooms({
				minzoom: 1,
				maxzoom: 8,
				vector_layers: [
					{ id: 'land', minzoom: 7, maxzoom: 14 },
					{ id: 'ocean', minzoom: 0, maxzoom: 14 },
				],
			})
		).toEqual({ land: { min: 7, max: 8 }, ocean: { min: 1, max: 8 } });
	});

	it('leaves out a tile layer that starts above the tileset’s last zoom', () => {
		expect(
			tileLayerZooms({
				minzoom: 0,
				maxzoom: 8,
				vector_layers: [
					{ id: 'pier_lines', minzoom: 12, maxzoom: 14 },
					{ id: 'ocean', minzoom: 0, maxzoom: 14 },
				],
			})
		).toEqual({ ocean: { min: 0, max: 8 } });
		expect(tileLayerZooms({})).toEqual({});
	});
});

describe('groupLayerSummaries', () => {
	it('lists the copies of a group layer too, given what names the layer they were made from', () => {
		const layers = [
			{ id: 'land-forest', type: 'fill', source: 'osm', 'source-layer': 'land', maxzoom: 9 },
			{ id: 'land-forest-online', type: 'fill', source: 'online', 'source-layer': 'land' },
		] as StyleSpecification['layers'];
		const idOf = (id: string) => id.replace(/-online$/, '');
		expect(groupLayerSummaries({ layers }, groups, 'land').map((s) => s.id)).toEqual([
			'land-forest',
		]);
		expect(groupLayerSummaries({ layers }, groups, 'land', idOf).map((s) => s.id)).toEqual([
			'land-forest',
			'land-forest-online',
		]);
	});

	it('lists what each layer of a group draws, its zooms and its fade', () => {
		const summaries = groupLayerSummaries(
			{
				layers: [
					{
						id: 'land-forest',
						type: 'fill',
						source: 'osm',
						'source-layer': 'land',
						minzoom: 6,
						filter: ['in', ['get', 'kind'], ['literal', ['forest', 'wood']]],
						paint: { 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 6, 0, 7, 1] },
					},
					{
						id: 'land-residential',
						type: 'fill',
						source: 'osm',
						'source-layer': 'land',
						maxzoom: 14,
						filter: ['==', ['get', 'kind'], 'residential'],
					},
					{ id: 'water-ocean', type: 'fill', source: 'osm', 'source-layer': 'ocean' },
				],
			},
			groups,
			'land'
		);
		expect(summaries).toEqual([
			{ id: 'land-forest', sourceLayer: 'land', kinds: ['forest', 'wood'], min: 6, fade: [6, 7] },
			{ id: 'land-residential', sourceLayer: 'land', kinds: ['residential'], max: 14 },
		]);
	});
});
