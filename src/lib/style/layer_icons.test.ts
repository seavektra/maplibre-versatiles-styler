import { describe, expect, it } from 'vitest';
import { layerIcons, replaceIcons } from './layer_icons';

const MATCH = [
	'match',
	['get', 'tourism'],
	'artwork',
	'base:icon-artwork',
	['hotel', 'hostel'],
	'base:icon-lodging',
	'motel',
	'base:icon-lodging',
	'base:icon-information',
];

describe('layerIcons', () => {
	it('reads a plain name', () => {
		expect(layerIcons('base:icon-bus')).toEqual([{ name: 'base:icon-bus', kinds: [] }]);
	});

	it('reads a match with its kinds and fallback, images shared by kinds once', () => {
		expect(layerIcons(MATCH)).toEqual([
			{ name: 'base:icon-artwork', kinds: ['artwork'] },
			{ name: 'base:icon-lodging', kinds: ['hotel', 'hostel', 'motel'] },
			{ name: 'base:icon-information', kinds: ['other'] },
		]);
	});

	it('skips an empty name', () => {
		expect(layerIcons(['match', ['get', 'office'], 'diplomatic', 'base:icon-embassy', ''])).toEqual(
			[{ name: 'base:icon-embassy', kinds: ['diplomatic'] }]
		);
		expect(layerIcons('')).toEqual([]);
		expect(layerIcons(undefined)).toEqual([]);
	});

	it('lists the names of other expressions without kinds', () => {
		expect(
			layerIcons(['step', ['zoom'], 'a', 10, ['case', ['has', 'x'], ['image', 'b'], 'c']])
		).toEqual([
			{ name: 'a', kinds: [] },
			{ name: 'b', kinds: [] },
			{ name: 'c', kinds: [] },
		]);
		expect(layerIcons(['coalesce', ['get', 'icon'], 'd'])).toEqual([{ name: 'd', kinds: [] }]);
		expect(layerIcons({ stops: [[1, 'e']] })).toEqual([{ name: 'e', kinds: [] }]);
		expect(layerIcons('{maki}-15')).toEqual([]);
		expect(layerIcons(['concat', 'icon-', ['get', 'x']])).toEqual([]);
	});
});

describe('legacy functions and let', () => {
	const categorical = {
		property: 'kind',
		type: 'categorical',
		stops: [
			['a', 'x'],
			['b', 'x'],
		],
		default: 'y',
	};

	it('reads kinds of categorical stops and the default', () => {
		expect(layerIcons(categorical)).toEqual([
			{ name: 'x', kinds: ['a', 'b'] },
			{ name: 'y', kinds: ['other'] },
		]);
		const zoomed = layerIcons({ stops: [[1, 'e']], default: 'f' });
		expect(zoomed.map((icon) => icon.name).sort()).toEqual(['e', 'f']);
	});

	it('replaces the stops and the default', () => {
		expect(replaceIcons(categorical, { x: 'p', y: 'q' })).toMatchObject({
			stops: [
				['a', 'p'],
				['b', 'p'],
			],
			default: 'q',
		});
	});

	it('takes the body of a let, not its bound values', () => {
		const value = ['let', 'k', 'a', 'b'];
		expect(layerIcons(value)).toEqual([{ name: 'b', kinds: [] }]);
		expect(replaceIcons(value, { a: 'z', b: 'c' })).toEqual(['let', 'k', 'a', 'c']);
	});
});

describe('replaceIcons', () => {
	it('replaces a plain name', () => {
		expect(replaceIcons('base:icon-bus', { 'base:icon-bus': 'ferry-stop' })).toBe('ferry-stop');
		expect(replaceIcons('base:icon-bus', {})).toBe('base:icon-bus');
	});

	it('replaces outputs and the fallback, never labels', () => {
		const replaced = replaceIcons(MATCH, {
			'base:icon-lodging': 'guest-dock',
			'base:icon-information': 'info',
			artwork: 'x',
		}) as unknown[];
		expect(replaced).toEqual([
			'match',
			['get', 'tourism'],
			'artwork',
			'base:icon-artwork',
			['hotel', 'hostel'],
			'guest-dock',
			'motel',
			'guest-dock',
			'info',
		]);
	});

	it('swaps two names at once and leaves the input of a step', () => {
		expect(replaceIcons(['step', ['zoom'], 'a', 10, 'b'], { a: 'b', b: 'a' })).toEqual([
			'step',
			['zoom'],
			'b',
			10,
			'a',
		]);
	});
});
