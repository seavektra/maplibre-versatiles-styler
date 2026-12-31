import { getContext, setContext } from 'svelte';
import { loadSheet, type Sheet } from '../../icons/sheet';
import type { IconItem, IconsConfig } from '../../types';

/** The sections of the icon picker, in the order it shows them. */
const SECTIONS: { source: IconItem['source']; title: string }[] = [
	{ source: 'library', title: 'Our icons' },
	{ source: 'builtIn', title: 'Built in' },
	{ source: 'versatiles', title: 'VersaTiles' },
];

/** An icon's name as shown: without its set's prefix, and VersaTiles' `icon-`. */
export function iconLabel(name: string): string {
	return name.replace(/^(base|sv):(icon-)?/, '');
}

/**
 * The picker's sections with the icons whose name holds `search`, a section only when it has some.
 * Names with a dot are the dusk and night versions of an icon, which are never picked themselves.
 */
export function iconSections(
	list: readonly IconItem[],
	search = ''
): { source: IconItem['source']; title: string; icons: IconItem[] }[] {
	const query = search.trim().toLowerCase();
	const found = list.filter(
		(icon) => !icon.name.includes('.') && icon.name.toLowerCase().includes(query)
	);
	return SECTIONS.map((section) => ({
		...section,
		icons: found.filter((icon) => icon.source === section.source),
	})).filter((section) => section.icons.length > 0);
}

/** What the icon pickers of one styler share: the icon library and the sheet their thumbnails come from. */
export class IconPickerState {
	/** The sheet, once a thumbnail asked for it and it is in. */
	sheet = $state.raw<Sheet | undefined>();
	#loading = false;
	#byName: Map<string, IconItem>;

	constructor(readonly config: IconsConfig) {
		// Built once and never changed: nothing reads it reactively.
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		this.#byName = new Map(config.list.map((icon) => [icon.name, icon]));
	}

	/** Loads the sheet, once; after a failure the next call tries again. Without it the pickers show names only. */
	load(): void {
		if (this.#loading) return;
		this.#loading = true;
		loadSheet(this.config.sprite, window.devicePixelRatio).then(
			(sheet) => (this.sheet = sheet),
			(error: unknown) => {
				this.#loading = false;
				console.warn('versatiles-styler: the icon sheet did not load:', error);
			}
		);
	}

	/** Whether a style can colour the icon; one the library does not list is taken to be colourable. */
	recolorable(name: string): boolean {
		return this.#byName.get(name)?.recolorable ?? true;
	}
}

const KEY = Symbol('icon-picker-state');

/** Creates the state for a styler with an icon library; without one there is none. */
export function provideIconPickerState(
	config: IconsConfig | undefined
): IconPickerState | undefined {
	return setContext(KEY, config ? new IconPickerState(config) : undefined);
}

/** The state of the surrounding styler; `undefined` where there is no icon library. */
export function useIconPickerState(): IconPickerState | undefined {
	return getContext<IconPickerState | undefined>(KEY);
}
