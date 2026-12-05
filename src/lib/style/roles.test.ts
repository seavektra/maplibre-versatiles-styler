import { describe, it, expect } from 'vitest';
import type { LayerGroupMap } from '@versatiles/style';
import type { StyleSpecification } from 'maplibre-gl';
import {
	effectiveRole,
	fadeWarnings,
	parseLayerRoles,
	roleWarnings,
	rolesByLayer,
	unfadedWarnings,
	type LayerRoles,
} from './roles';
import { migrateLayerStyles } from './layer_styles';

/** The layer styles of the roles set for groups, as older links hold them. */
const styled = (roles: LayerRoles) => migrateLayerStyles({}, roles);

const groups = {
	water: { rivers: ['water-river'], ocean: ['water-ocean'] },
	roads: { motorways: ['road-motorway', 'road-motorway-casing'], streets: ['road-street'] },
	buildings: ['building'],
} as unknown as LayerGroupMap;

const style: StyleSpecification = {
	version: 8,
	sources: {
		osm: { type: 'vector', tiles: ['https://example.org/{z}/{x}/{y}'] },
		other: { type: 'vector', tiles: ['https://example.org/other/{z}/{x}/{y}'] },
	},
	layers: [
		{ id: 'background', type: 'background' },
		{ id: 'water-ocean', type: 'fill', source: 'osm', 'source-layer': 'ocean' },
		{ id: 'water-river', type: 'line', source: 'osm', 'source-layer': 'water', minzoom: 5 },
		{ id: 'road-motorway', type: 'line', source: 'osm', 'source-layer': 'streets', minzoom: 10 },
		{
			id: 'road-motorway-casing',
			type: 'line',
			source: 'osm',
			'source-layer': 'streets',
			minzoom: 12,
		},
		{ id: 'road-street', type: 'line', source: 'osm', 'source-layer': 'streets', minzoom: 14 },
		{ id: 'building', type: 'fill', source: 'osm', 'source-layer': 'buildings', minzoom: 15 },
		{ id: 'foreign', type: 'fill', source: 'other', 'source-layer': 'land' },
	],
};

describe('parseLayerRoles', () => {
	it('keeps set roles', () => {
		expect(parseLayerRoles({ 'water.rivers': 'switch', buildings: 'online' })).toEqual({
			'water.rivers': 'switch',
			buildings: 'online',
		});
	});

	it('drops auto, unknown values and anything that is not an object', () => {
		expect(parseLayerRoles({ a: 'auto', b: 'sideways', c: 3, d: null, e: 'offline' })).toEqual({
			e: 'offline',
		});
		expect(parseLayerRoles(null)).toEqual({});
		expect(parseLayerRoles('switch')).toEqual({});
		expect(parseLayerRoles(['switch'])).toEqual({});
	});
});

describe('rolesByLayer', () => {
	it('applies a group role to every layer under it', () => {
		const byLayer = rolesByLayer(styled({ roads: 'online' }), groups);
		expect(byLayer.get('road-motorway')).toBe('online');
		expect(byLayer.get('road-street')).toBe('online');
		expect(byLayer.has('water-river')).toBe(false);
	});

	it('lets a sub-group set to auto inherit its parent', () => {
		const byLayer = rolesByLayer(styled({ roads: 'online', 'roads.motorways': 'auto' }), groups);
		expect(byLayer.get('road-motorway')).toBe('online');
	});

	it('lets a layer’s own role override its groups', () => {
		const styles = styled({ roads: 'offline' });
		styles.layers['road-street'] = { role: 'online' };
		const byLayer = rolesByLayer(styles, groups);
		expect(byLayer.get('road-street')).toBe('online');
		expect(byLayer.get('road-motorway')).toBe('offline');
		// A layer with no group role is found by its own entry.
		expect(rolesByLayer({ groups: {}, layers: { building: { role: 'switch' } } }, groups)).toEqual(
			new Map([['building', 'switch']])
		);
	});

	it('lets a sub-group override its parent, whatever the key order', () => {
		const byLayer = rolesByLayer(styled({ 'roads.motorways': 'switch', roads: 'offline' }), groups);
		expect(byLayer.get('road-motorway')).toBe('switch');
		expect(byLayer.get('road-motorway-casing')).toBe('switch');
		expect(byLayer.get('road-street')).toBe('offline');
	});
});

describe('effectiveRole', () => {
	it('is offline below the switch zoom and online from it when auto', () => {
		expect(effectiveRole({ minzoom: 8 }, undefined, 9)).toBe('offline');
		expect(effectiveRole({ minzoom: 9 }, 'auto', 9)).toBe('online');
		expect(effectiveRole({ minzoom: 12 }, undefined, 9)).toBe('online');
		expect(effectiveRole({}, undefined, 9)).toBe('offline');
	});

	it('lets an explicit role win', () => {
		expect(effectiveRole({ minzoom: 3 }, 'online', 9)).toBe('online');
		expect(effectiveRole({ minzoom: 12 }, 'offline', 9)).toBe('offline');
		expect(effectiveRole({ minzoom: 3 }, 'switch', 9)).toBe('switch');
	});
});

describe('roleWarnings', () => {
	it('has none when every layer follows the rule', () => {
		expect(roleWarnings(style, styled({}), groups, 10, 14)).toEqual([]);
		expect(
			roleWarnings(style, styled({ roads: 'online', 'water.ocean': 'offline' }), groups, 10, 14)
		).toEqual([]);
	});

	it('warns about a switch layer', () => {
		expect(roleWarnings(style, styled({ 'water.rivers': 'switch' }), groups, 9, 14)).toEqual([
			{
				layerId: 'water-river',
				group: 'water.rivers',
				kind: 'switch',
				message: 'Draws twice between z9 and z10',
			},
		]);
	});

	it('warns about an online layer that starts below the switch zoom', () => {
		const warnings = roleWarnings(style, styled({ 'water.rivers': 'online' }), groups, 9, 14);
		expect(warnings).toEqual([
			{
				layerId: 'water-river',
				group: 'water.rivers',
				kind: 'onlineBelowSwitch',
				message: 'Shows nothing below z9',
			},
		]);
	});

	it('warns about an offline layer that starts at the switch zoom or later', () => {
		const warnings = roleWarnings(style, styled({ buildings: 'offline' }), groups, 9, 14);
		expect(warnings).toEqual([
			{
				layerId: 'building',
				group: 'buildings',
				kind: 'offlineAboveSwitch',
				message: 'The offline archive holds no tiles above z14',
			},
		]);
	});

	it('names the sub-group when a sub-group overrides its parent', () => {
		const warnings = roleWarnings(
			style,
			styled({ roads: 'offline', 'roads.motorways': 'switch' }),
			groups,
			11,
			14
		);
		expect(warnings.map((w) => [w.layerId, w.group, w.kind])).toEqual([
			['road-motorway', 'roads.motorways', 'switch'],
			['road-street', 'roads', 'offlineAboveSwitch'],
		]);
	});

	it('gives no switch warning to a layer that starts past the overlap', () => {
		// The motorways start at z10 and z12: past the overlap from z9 to z10.
		expect(roleWarnings(style, styled({ 'roads.motorways': 'switch' }), groups, 9, 14)).toEqual([]);
	});

	it('says a switch label switches source rather than draws twice', () => {
		const labelled: StyleSpecification = {
			...style,
			layers: style.layers.map((l) =>
				l.id === 'water-river' ? ({ ...l, type: 'symbol' } as typeof l) : l
			),
		};
		expect(roleWarnings(labelled, styled({ 'water.rivers': 'switch' }), groups, 9, 14)).toEqual([
			{
				layerId: 'water-river',
				group: 'water.rivers',
				kind: 'switch',
				message: 'Switches source at z9',
			},
		]);
	});

	it('yields nothing for a role on a group that does not exist', () => {
		expect(
			roleWarnings(style, styled({ 'water.nothing': 'switch', nowhere: 'online' }), groups, 9, 14)
		).toEqual([]);
	});

	it('says an online layer that ends before the switch shows nothing', () => {
		const ending: StyleSpecification = {
			...style,
			layers: style.layers.map((l) => (l.id === 'water-river' ? { ...l, maxzoom: 8 } : l)),
		};
		expect(roleWarnings(ending, styled({ 'water.rivers': 'online' }), groups, 9, 14)).toEqual([
			{
				layerId: 'water-river',
				group: 'water.rivers',
				kind: 'onlineBelowSwitch',
				message: 'Shows nothing: it ends at z8, before the switch at z9',
			},
		]);
	});

	it('gives no switch warning to a layer that ends at or before the switch', () => {
		const ending: StyleSpecification = {
			...style,
			layers: style.layers.map((l) => (l.id === 'water-river' ? { ...l, maxzoom: 9 } : l)),
		};
		expect(roleWarnings(ending, styled({ 'water.rivers': 'switch' }), groups, 9, 14)).toEqual([]);
	});

	it('looks only at layers of the base map source', () => {
		const others = { ...groups, land: ['foreign'] } as unknown as LayerGroupMap;
		expect(roleWarnings(style, styled({ land: 'switch' }), others, 9, 14)).toEqual([]);
	});

	it('has none for a style without a vector source', () => {
		const empty: StyleSpecification = { version: 8, sources: {}, layers: [] };
		expect(roleWarnings(empty, styled({ buildings: 'switch' }), groups, 9, 14)).toEqual([]);
	});
});

describe('unfadedWarnings', () => {
	it('warns of each unfaded layer under the group its role is set on', () => {
		expect(
			unfadedWarnings(
				['road-motorway'],
				styled({ roads: 'switch', 'roads.motorways': 'switch' }),
				groups,
				9
			)
		).toEqual([
			{
				layerId: 'road-motorway',
				group: 'roads.motorways',
				kind: 'unfaded',
				message: "Can't fade in: opacity depends on feature data; switches at z9",
			},
		]);
	});

	it('leaves out a layer with no role set', () => {
		expect(unfadedWarnings(['building'], styled({}), groups, 9)).toEqual([]);
	});
});

describe('fadeWarnings', () => {
	it('shows each layer on the group its fade is set on, or on its deepest group', () => {
		const styles = {
			groups: { water: { fadeIn: { zooms: 2 } } },
			layers: { 'road-street': { fadeOut: { zooms: 1 } } },
		};
		const message = 'fade not applied: opacity depends on feature data';
		expect(fadeWarnings(['water-river', 'road-street'], styles, groups)).toEqual([
			{ layerId: 'water-river', group: 'water', kind: 'fade', message },
			{ layerId: 'road-street', group: 'roads.streets', kind: 'fade', message },
		]);
	});
});
