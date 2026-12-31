import { describe, it, expect } from 'vitest';
import type { LayerGroupMap } from '@versatiles/style';
import {
	emptyLayerStyles,
	groupPathsOfLayer,
	isEmptyLayerStyles,
	migrateLayerStyles,
	parseLayerStyles,
	resolveGroupStyle,
	resolveLayerStyle,
	type LayerStyles,
} from './layer_styles';

const groups = {
	roads: {
		streets: { trunk: ['street-trunk', 'street-trunk-bridge'], residential: ['street-res'] },
	},
	water: { ocean: ['water-ocean'] },
} as unknown as LayerGroupMap;

describe('parseLayerStyles', () => {
	it('returns empty styles for anything that is not a record', () => {
		for (const value of [null, undefined, 3, 'x', []]) {
			expect(isEmptyLayerStyles(parseLayerStyles(value))).toBe(true);
		}
	});

	it('keeps valid fields', () => {
		const input = {
			groups: {
				'roads.streets': {
					minzoom: 6,
					maxzoom: 14,
					ramp: 'keep',
					fadeIn: { zooms: 1.5, curve: 2 },
					fadeOut: { zooms: 0, curve: 'linear' },
					role: 'switch',
				},
			},
			layers: {
				'street-trunk': {
					hidden: true,
					color: '#fff',
					opacity: 0.5,
					widthScale: 2,
					dash: [3, 1],
				},
				'street-res': { dash: false },
			},
		};
		expect(parseLayerStyles(input)).toEqual(input);
	});

	it('drops invalid fields and entries left empty', () => {
		const parsed = parseLayerStyles({
			groups: {
				a: { minzoom: -1, maxzoom: 25, ramp: 'move', role: 'sideways', fadeIn: { zooms: 7 } },
				b: { minzoom: 5, fadeOut: { zooms: 2, curve: 9 }, role: 'auto' },
				c: 'nope',
			},
			layers: {
				x: { hidden: 'yes', color: '', widthScale: 5, dash: [1] },
				y: { dash: [0, 0] },
				z: { dash: [1, -1] },
				w: { dash: ['1', 1] },
				v: { opacity: 3, widthScale: 0.25 },
			},
		});
		expect(parsed.groups).toEqual({ b: { minzoom: 5, fadeOut: { zooms: 2 } } });
		expect(parsed.layers).toEqual({ v: { opacity: 1, widthScale: 0.25 } });
	});

	it('skips the __proto__ key', () => {
		const parsed = parseLayerStyles(
			JSON.parse('{"groups":{"__proto__":{"minzoom":3}},"layers":{"__proto__":{"hidden":true}}}')
		);
		expect(isEmptyLayerStyles(parsed)).toBe(true);
		expect(({} as Record<string, unknown>).minzoom).toBeUndefined();
	});
});

describe('groupPathsOfLayer', () => {
	it('lists the groups that hold a layer, shortest first', () => {
		expect(groupPathsOfLayer(groups, 'street-trunk')).toEqual([
			'roads',
			'roads.streets',
			'roads.streets.trunk',
		]);
		expect(groupPathsOfLayer(groups, 'unknown')).toEqual([]);
	});
});

describe('resolveLayerStyle', () => {
	it('puts a sub-group over its parent, field by field', () => {
		const styles = parseLayerStyles({
			groups: {
				roads: { minzoom: 4, ramp: 'keep' },
				'roads.streets.trunk': { minzoom: 6 },
			},
		});
		const { style, origin } = resolveLayerStyle(styles, groups, 'street-trunk');
		expect(style).toEqual({ minzoom: 6, ramp: 'keep' });
		expect(origin).toEqual({
			minzoom: { from: 'group', path: 'roads.streets.trunk' },
			ramp: { from: 'group', path: 'roads' },
		});
	});

	it('puts a layer over its groups and keeps a value equal to the inherited one', () => {
		const styles = parseLayerStyles({
			groups: { 'roads.streets': { minzoom: 6, fadeIn: { zooms: 2 } } },
			layers: { 'street-trunk': { minzoom: 6, fadeIn: { zooms: 1, curve: 2 }, color: '#f00' } },
		});
		const { style, origin } = resolveLayerStyle(styles, groups, 'street-trunk');
		expect(style).toEqual({ minzoom: 6, fadeIn: { zooms: 1, curve: 2 }, color: '#f00' });
		expect(origin.minzoom).toEqual({ from: 'layer' });
		expect(origin.fadeIn).toEqual({ from: 'layer' });
		// The sibling layer has no own entry and gets the group's fade whole.
		const sibling = resolveLayerStyle(styles, groups, 'street-trunk-bridge');
		expect(sibling.style).toEqual({ minzoom: 6, fadeIn: { zooms: 2 } });
	});

	it('leaves out what no one sets', () => {
		const { style, origin } = resolveLayerStyle(emptyLayerStyles(), groups, 'water-ocean');
		expect(style).toEqual({});
		expect(origin).toEqual({});
	});
});

describe('resolveGroupStyle', () => {
	it('merges a group over its parents', () => {
		const styles = parseLayerStyles({
			groups: { roads: { maxzoom: 12, minzoom: 2 }, 'roads.streets': { minzoom: 5 } },
		});
		const { style, origin } = resolveGroupStyle(styles, 'roads.streets');
		expect(style).toEqual({ minzoom: 5, maxzoom: 12 });
		expect(origin.maxzoom).toEqual({ from: 'group', path: 'roads' });
	});
});

describe('migrateLayerStyles', () => {
	it('folds zoom ranges and roles into group styles', () => {
		expect(
			migrateLayerStyles(
				{ 'land.forest': { min: 6 }, 'roads.streets': { min: 4, max: 12 } },
				{ 'roads.streets': 'online', 'water.ocean': 'switch' }
			)
		).toEqual({
			groups: {
				'land.forest': { minzoom: 6 },
				'roads.streets': { minzoom: 4, maxzoom: 12, role: 'online' },
				'water.ocean': { role: 'switch' },
			},
			layers: {},
		});
	});
});

describe('auto roles', () => {
	it('are not migrated, as Auto is never stored', () => {
		expect(migrateLayerStyles({}, { a: 'auto', b: 'online' }).groups).toEqual({
			b: { role: 'online' },
		});
	});

	it('do not override an inherited role', () => {
		const groups = { a: { b: ['x'] } } as unknown as LayerGroupMap;
		const styles = {
			groups: { a: { role: 'offline' }, 'a.b': { role: 'auto' } },
			layers: {},
		} as unknown as LayerStyles;
		expect(resolveLayerStyle(styles, groups, 'x').style.role).toBe('offline');
	});
});

describe('merge', () => {
	it('is kept when it is a boolean and dropped otherwise', () => {
		const parsed = parseLayerStyles({
			groups: { roads: { merge: true }, water: { merge: 'yes' } },
			layers: { 'street-trunk': { merge: false }, 'street-res': { merge: 1 } },
		});
		expect(parsed.groups).toEqual({ roads: { merge: true } });
		expect(parsed.layers).toEqual({ 'street-trunk': { merge: false } });
	});

	it('is inherited from a parent group, and a layer can turn it off', () => {
		const styles = parseLayerStyles({
			groups: { roads: { merge: true } },
			layers: { 'street-trunk': { merge: false } },
		});
		const sibling = resolveLayerStyle(styles, groups, 'street-trunk-bridge');
		expect(sibling.style.merge).toBe(true);
		expect(sibling.origin.merge).toEqual({ from: 'group', path: 'roads' });
		const own = resolveLayerStyle(styles, groups, 'street-trunk');
		expect(own.style.merge).toBe(false);
		expect(own.origin.merge).toEqual({ from: 'layer' });
		expect(resolveGroupStyle(styles, 'roads.streets').style.merge).toBe(true);
		expect(resolveLayerStyle(styles, groups, 'water-ocean').style.merge).toBeUndefined();
	});
});

describe('parseLayerStyles icons', () => {
	const layers = (value: object) => parseLayerStyles({ groups: {}, layers: { a: value } }).layers;

	it('keeps the icon fields of a layer', () => {
		const icons = {
			icons: { 'base:icon-bus': 'ferry-stop' },
			iconColor: '#1d4e89',
			iconHaloColor: 'rgb(1,2,3)',
			iconHaloWidth: 0,
		};
		expect(layers(icons).a).toEqual(icons);
	});

	it('drops what is not sound, and icon fields of a group', () => {
		expect(
			layers({
				icons: { x: 1, y: '' },
				iconColor: 'no colour',
				iconHaloColor: 3,
				iconHaloWidth: 4.5,
			})
		).toEqual({});
		expect(parseLayerStyles({ groups: { g: { iconColor: '#000' } } }).groups).toEqual({});
	});
});
