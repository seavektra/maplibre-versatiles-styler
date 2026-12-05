import { describe, it, expect } from 'vitest';
import { latest } from '@maplibre/maplibre-gl-style-spec';
import type { StylePropertySpecification } from '@maplibre/maplibre-gl-style-spec';
import { propertySpec, scaleZoomCurve, shiftZoomCurve, zoomCurve } from './zoom_curves';

const widthSpec = latest.paint_line['line-width'] as StylePropertySpecification;
const colorSpec = latest.paint_line['line-color'] as StylePropertySpecification;

const linear = (...stops: unknown[]) => ['interpolate', ['linear'], ['zoom'], ...stops];

describe('zoomCurve', () => {
	it('reads number and colour curves against the property spec', () => {
		const width = zoomCurve(linear(6, 0, 10, 2), widthSpec);
		expect(width?.stops).toEqual([
			[6, 0],
			[10, 2],
		]);
		expect(width?.at(8)).toBe(1);
		const color = zoomCurve(['step', ['zoom'], '#fff', 8, '#ff0'], colorSpec);
		expect(color).toMatchObject({ kind: 'step', base: '#fff', stops: [[8, '#ff0']] });
	});

	it('reads nothing that is not a zoom curve with constant outputs', () => {
		expect(zoomCurve(['get', 'width'], widthSpec)).toBeUndefined();
		expect(zoomCurve(linear(6, ['get', 'w'], 10, 2), widthSpec)).toBeUndefined();
		expect(zoomCurve(linear(6, '#fff', 10, '#000'), widthSpec)).toBeUndefined();
	});
});

describe('shiftZoomCurve', () => {
	it('moves the stop zooms of an interpolate or step curve, whatever its outputs', () => {
		expect(shiftZoomCurve(linear(6, 0, 10, ['get', 'w']), -2)).toEqual(
			linear(4, 0, 8, ['get', 'w'])
		);
		expect(shiftZoomCurve(['step', ['zoom'], '#fff', 8, '#ff0'], 1.5)).toEqual([
			'step',
			['zoom'],
			'#fff',
			9.5,
			'#ff0',
		]);
	});

	it('leaves a value without a zoom curve as it is', () => {
		const data = ['interpolate', ['linear'], ['get', 'rank'], 1, 0, 5, 2];
		expect(shiftZoomCurve(data, 2)).toBe(data);
		expect(shiftZoomCurve(3, 2)).toBe(3);
		expect(shiftZoomCurve('round', 2)).toBe('round');
		expect(shiftZoomCurve(undefined, 2)).toBeUndefined();
	});

	it('converts a legacy function first, when the spec is given', () => {
		expect(
			shiftZoomCurve(
				{
					stops: [
						[6, 0],
						[10, 2],
					],
				},
				-2,
				widthSpec
			)
		).toEqual(linear(4, 0, 8, 2));
	});
});

describe('scaleZoomCurve', () => {
	it('multiplies a number, and every output of a zoom curve', () => {
		expect(scaleZoomCurve(2, 1.5)).toBe(3);
		expect(scaleZoomCurve(linear(6, 0, 10, 2), 2)).toEqual(linear(6, 0, 10, 4));
		expect(scaleZoomCurve(['step', ['zoom'], 1, 8, 2], 2)).toEqual(['step', ['zoom'], 2, 8, 4]);
	});

	it('wraps an expression output, or an expression without a zoom curve, in a product', () => {
		expect(scaleZoomCurve(linear(6, ['get', 'w'], 10, 2), 2)).toEqual(
			linear(6, ['*', 2, ['get', 'w']], 10, 4)
		);
		expect(scaleZoomCurve(['get', 'w'], 2)).toEqual(['*', 2, ['get', 'w']]);
		expect(scaleZoomCurve(undefined, 2)).toBeUndefined();
	});

	it('leaves a string, a curve with a string output, and a nested zoom curve as they are', () => {
		expect(scaleZoomCurve('#fff', 2)).toBe('#fff');
		const colours = ['step', ['zoom'], '#fff', 8, '#ff0'];
		expect(scaleZoomCurve(colours, 2)).toEqual(colours);
		const nested = ['case', ['has', 'w'], linear(6, 0, 10, 2), 1];
		expect(scaleZoomCurve(nested, 2)).toEqual(nested);
		const nestedOutput = linear(6, ['case', ['has', 'w'], linear(6, 0, 10, 2), 1], 10, 2);
		expect(scaleZoomCurve(nestedOutput, 2)).toEqual(nestedOutput);
	});
});

describe('propertySpec', () => {
	it('finds a paint or layout property of a layer type', () => {
		expect(propertySpec('line', 'paint', 'line-width')).toBe(widthSpec);
		expect(propertySpec('symbol', 'layout', 'text-size')).toBeDefined();
		expect(propertySpec('line', 'paint', 'fill-color')).toBeUndefined();
	});
});
