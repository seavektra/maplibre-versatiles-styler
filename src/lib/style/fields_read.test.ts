import { describe, expect, it } from 'vitest';
import type { StyleSpecification } from 'maplibre-gl';
import { fieldsRead, filterFields } from './fields_read';

type Layer = StyleSpecification['layers'][number];

const layer = (extra: Record<string, unknown>) =>
	({ id: 'l', type: 'line', source: 's', 'source-layer': 'streets', ...extra }) as Layer;

describe('fieldsRead', () => {
	it('reads legacy filters', () => {
		const filter = [
			'all',
			['==', 'kind', 'primary'],
			['!=', 'bridge', true],
			['<', 'level', 2],
			['in', 'class', 'a', 'b'],
			['!in', 'surface', 'x'],
			['has', 'name'],
			['!has', 'ref'],
			['any', ['>=', 'rank', 3], ['none', ['<=', 'z', 1]]],
		];
		expect(fieldsRead(layer({ filter }))).toEqual([
			'bridge',
			'class',
			'kind',
			'level',
			'name',
			'rank',
			'ref',
			'surface',
			'z',
		]);
	});

	it('reads expression filters through get and has', () => {
		const filter = [
			'all',
			['==', ['get', 'kind'], 'primary'],
			['has', 'name'],
			['!', ['has', 'ref']],
			['!has', 'tunnel'],
			['in', ['get', 'class'], ['literal', ['a', 'b']]],
		];
		expect(filterFields(filter as never)).toEqual(['class', 'kind', 'name', 'ref', 'tunnel']);
	});

	it('reads case and match paint values', () => {
		const paint = {
			'line-color': [
				'case',
				['==', ['get', 'kind'], 'primary'],
				'#f00',
				['has', 'bridge'],
				'#0f0',
				'#00f',
			],
			'line-width': ['match', ['get', 'rank'], [1, 2], 3, ['get', 'width']],
		};
		expect(fieldsRead(layer({ paint }))).toEqual(['bridge', 'kind', 'rank', 'width']);
	});

	it('reads interpolate inputs and layout values', () => {
		const paint = { 'line-width': ['interpolate', ['linear'], ['get', 'width'], 0, 1, 10, 5] };
		const layout = { 'text-field': ['get', 'name'] };
		expect(fieldsRead(layer({ paint, layout }))).toEqual(['name', 'width']);
	});

	it('does not read literal arrays or match labels', () => {
		const paint = {
			'line-dasharray': ['literal', ['get', 'x']],
			'line-color': ['match', ['get', 'k'], ['get', 'has'], '#fff', '#000'],
		};
		expect(fieldsRead(layer({ paint }))).toEqual(['k']);
	});

	it('ignores $type, $id and geometry-type', () => {
		const filter = [
			'all',
			['==', '$type', 'Polygon'],
			['in', '$id', 1, 2],
			['==', ['geometry-type'], 'LineString'],
			['has', '$type'],
		];
		expect(fieldsRead(layer({ filter }))).toEqual([]);
	});

	it('ignores get with an object argument but reads the object', () => {
		const paint = { 'line-color': ['get', 'colour', ['get', 'style']] };
		expect(fieldsRead(layer({ paint }))).toEqual(['style']);
		expect(fieldsRead(layer({ paint: { 'line-color': ['get', 'a', { k: 1 }] } }))).toEqual([]);
	});

	it('returns nothing for a layer without data-driven values', () => {
		expect(fieldsRead(layer({ paint: { 'line-color': '#fff' } }))).toEqual([]);
		expect(filterFields(undefined)).toEqual([]);
	});
});
