import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IconItem } from '../../types';
import { iconLabel, iconSections, IconPickerState } from './icon_picker.svelte';

const LIST: IconItem[] = [
	{ name: 'base:icon-bus', recolorable: true, source: 'versatiles' },
	{ name: 'ferry-stop', recolorable: false, source: 'library' },
	{ name: 'ferry-stop.night', recolorable: false, source: 'library' },
];

describe('iconSections', () => {
	it('lists the sections that have icons, without dusk and night versions', () => {
		expect(iconSections(LIST).map((s) => [s.title, s.icons.map((i) => i.name)])).toEqual([
			['Our icons', ['ferry-stop']],
			['VersaTiles', ['base:icon-bus']],
		]);
	});

	it('searches the names', () => {
		expect(iconSections(LIST, ' BUS ').map((s) => s.title)).toEqual(['VersaTiles']);
		expect(iconSections(LIST, 'zzz')).toEqual([]);
	});
});

describe('icon names', () => {
	it('are shown without their set', () => {
		expect(
			['base:icon-bus', 'base:transport-tram', 'sv:buoy', 'ferry-stop'].map(iconLabel)
		).toEqual(['bus', 'transport-tram', 'buoy', 'ferry-stop']);
	});

	it('say whether a style can colour them', () => {
		const state = new IconPickerState({ sprite: '/s', list: LIST });
		expect(state.recolorable('ferry-stop')).toBe(false);
		expect(state.recolorable('base:icon-bus')).toBe(true);
		expect(state.recolorable('unknown')).toBe(true);
	});
});

describe('the sheet', () => {
	afterEach(() => vi.restoreAllMocks());

	it('is asked for once, and again after a failure', async () => {
		const fetch = vi.fn(async () => Promise.reject(new Error('offline')));
		vi.stubGlobal('fetch', fetch);
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const state = new IconPickerState({ sprite: '/s', list: LIST });
		state.load();
		state.load();
		expect(fetch).toHaveBeenCalledTimes(1);
		await vi.waitFor(() => expect(warn).toHaveBeenCalled());
		state.load();
		expect(fetch).toHaveBeenCalledTimes(2);
		vi.unstubAllGlobals();
	});
});
