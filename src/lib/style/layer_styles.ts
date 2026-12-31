import type { LayerGroupMap } from '@versatiles/style';
import { Color } from '@maplibre/maplibre-gl-style-spec';
import { parseDashPattern } from '../options/layers';
import { parseLayerRoles, type LayerRoles, type SourceRole } from './roles';
import { MAX_ZOOM, MIN_ZOOM, type LayerZooms } from './zooms';

/** Where an exported style records the layer styles, so that importing it restores them. */
export const METADATA_LAYER_STYLES_KEY = 'seavektra:layerStyles';

/** The longest fade, in zooms. */
export const MAX_FADE_ZOOMS = 6;

/**
 * How a layer fades in or out. `zooms` is the length of the fade (0 is a hard cut, at most 6, in steps
 * of 0.5). `curve` is `'linear'` or the base of an exponential curve; left out it is linear.
 */
export interface FadeSpec {
	zooms: number;
	curve?: 'linear' | number;
}

/** What a layer group sets for its layers. A field left out is the one the group inherits. */
export interface GroupStyle {
	minzoom?: number;
	maxzoom?: number;
	/** `'shift'` (the default) moves the layer's zoom curves with its min zoom; `'keep'` leaves them. */
	ramp?: 'shift' | 'keep';
	fadeIn?: FadeSpec;
	fadeOut?: FadeSpec;
	role?: SourceRole;
	/**
	 * Whether the group's style layers may be drawn as fewer map layers where the map looks the same
	 * (see `merge_layers.ts`). A layer sets `false` to be drawn on its own. Left out everywhere: off.
	 */
	merge?: boolean;
}

/** What a single style layer sets: everything a group does, and the layer's own paint. */
export interface LayerStyle extends GroupStyle {
	hidden?: boolean;
	color?: string;
	/** A factor from 0 to 1 on the layer's opacity. */
	opacity?: number;
	/** A factor from 0.25 to 4 on the layer's line width. */
	widthScale?: number;
	/** The dash pattern of a line; `false` is a solid line. */
	dash?: number[] | false;
	/** Replacements for the images the layer's `icon-image` names, by the theme's image name. */
	icons?: Record<string, string>;
	/** The colour of the layer's one-colour (SDF) icons. */
	iconColor?: string;
	iconHaloColor?: string;
	/** The icon halo's width in px, 0 to 4. */
	iconHaloWidth?: number;
}

/**
 * The styles set in the Layers panel. `groups` is keyed by the group's path in the menu
 * (`roads.streets.trunk`), `layers` by the style layer's ID (`street-trunk`), so that a layer keeps its
 * style when a mapping moves it to another group.
 */
export interface LayerStyles {
	groups: Record<string, GroupStyle>;
	layers: Record<string, LayerStyle>;
}

/** Where the value of a field comes from: a group, or the layer itself. */
export type StyleOrigin = { from: 'group'; path: string } | { from: 'layer' };

/** An effective style, and where each of its fields comes from. A field in neither is the theme's. */
export interface ResolvedStyle<T> {
	style: T;
	origin: Partial<Record<keyof T, StyleOrigin>>;
}

const MIN_WIDTH_SCALE = 0.25;
const MAX_WIDTH_SCALE = 4;
const MIN_CURVE = 0.5;
const MAX_CURVE = 4;
export const MAX_ICON_HALO_WIDTH = 4;

export function emptyLayerStyles(): LayerStyles {
	return { groups: {}, layers: {} };
}

export function isEmptyLayerStyles(styles: LayerStyles): boolean {
	return Object.keys(styles.groups).length === 0 && Object.keys(styles.layers).length === 0;
}

/** The layer styles in data that may come from anywhere: a link, a file, storage. */
export function parseLayerStyles(value: unknown): LayerStyles {
	const styles = emptyLayerStyles();
	if (!isRecord(value)) return styles;
	for (const [path, entry] of safeEntries(value.groups)) {
		const style = parseGroupStyle(entry);
		if (style) styles.groups[path] = style;
	}
	for (const [id, entry] of safeEntries(value.layers)) {
		const style = parseLayerStyle(entry);
		if (style) styles.layers[id] = style;
	}
	return styles;
}

function parseGroupStyle(value: unknown): GroupStyle | undefined {
	if (!isRecord(value)) return undefined;
	const style: GroupStyle = {};
	if (isZoom(value.minzoom)) style.minzoom = value.minzoom;
	if (isZoom(value.maxzoom)) style.maxzoom = value.maxzoom;
	if (value.ramp === 'shift' || value.ramp === 'keep') style.ramp = value.ramp;
	const fadeIn = parseFade(value.fadeIn);
	if (fadeIn) style.fadeIn = fadeIn;
	const fadeOut = parseFade(value.fadeOut);
	if (fadeOut) style.fadeOut = fadeOut;
	if (typeof value.role === 'string') {
		const role = parseLayerRoles({ role: value.role }).role;
		if (role) style.role = role;
	}
	if (typeof value.merge === 'boolean') style.merge = value.merge;
	return Object.keys(style).length > 0 ? style : undefined;
}

function parseLayerStyle(value: unknown): LayerStyle | undefined {
	if (!isRecord(value)) return undefined;
	const style: LayerStyle = parseGroupStyle(value) ?? {};
	if (typeof value.hidden === 'boolean') style.hidden = value.hidden;
	// A colour MapLibre cannot read would make it reject the whole style.
	if (typeof value.color === 'string' && Color.parse(value.color)) style.color = value.color;
	if (isNumber(value.opacity)) style.opacity = Math.min(1, Math.max(0, value.opacity));
	if (
		isNumber(value.widthScale) &&
		value.widthScale >= MIN_WIDTH_SCALE &&
		value.widthScale <= MAX_WIDTH_SCALE
	) {
		style.widthScale = value.widthScale;
	}
	if (value.dash === false) {
		style.dash = false;
	} else if (Array.isArray(value.dash)) {
		const dash = parseDashPattern(value.dash.join(' '));
		if (dash && value.dash.every(isNumber)) style.dash = dash;
	}
	const icons = safeEntries(value.icons).filter(
		(entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== ''
	);
	if (icons.length > 0) style.icons = Object.fromEntries(icons);
	if (typeof value.iconColor === 'string' && Color.parse(value.iconColor)) {
		style.iconColor = value.iconColor;
	}
	if (typeof value.iconHaloColor === 'string' && Color.parse(value.iconHaloColor)) {
		style.iconHaloColor = value.iconHaloColor;
	}
	if (
		isNumber(value.iconHaloWidth) &&
		value.iconHaloWidth >= 0 &&
		value.iconHaloWidth <= MAX_ICON_HALO_WIDTH
	) {
		style.iconHaloWidth = value.iconHaloWidth;
	}
	return Object.keys(style).length > 0 ? style : undefined;
}

function parseFade(value: unknown): FadeSpec | undefined {
	if (!isRecord(value)) return undefined;
	const { zooms, curve } = value;
	if (!isNumber(zooms) || zooms < 0 || zooms > MAX_FADE_ZOOMS) return undefined;
	const fade: FadeSpec = { zooms };
	if (curve === 'linear' || (isNumber(curve) && curve >= MIN_CURVE && curve <= MAX_CURVE)) {
		fade.curve = curve;
	}
	return fade;
}

/** Every group path that holds the layer, shortest first: `roads`, `roads.streets`, `roads.streets.trunk`. */
export function groupPathsOfLayer(groups: LayerGroupMap, layerId: string): string[] {
	const paths: string[] = [];
	const visit = (node: unknown, path: string[]) => {
		if (Array.isArray(node)) {
			if (path.length > 0 && node.includes(layerId)) {
				// Each prefix of the path holds the layer too.
				for (let i = 1; i <= path.length; i++) {
					const prefix = path.slice(0, i).join('.');
					if (!paths.includes(prefix)) paths.push(prefix);
				}
			}
			return;
		}
		if (!isRecord(node)) return;
		for (const [key, child] of Object.entries(node)) visit(child, [...path, key]);
	};
	visit(groups, []);
	return paths.sort((a, b) => a.split('.').length - b.split('.').length);
}

/**
 * The style a layer ends up with: its groups' styles, shortest path first, then its own, merged field
 * by field. `fadeIn` and `fadeOut` count as one value each. A field no one sets is the theme's.
 */
export function resolveLayerStyle(
	styles: LayerStyles,
	groups: LayerGroupMap,
	layerId: string
): ResolvedStyle<LayerStyle> {
	const steps: [GroupStyle | LayerStyle | undefined, StyleOrigin][] = groupPathsOfLayer(
		groups,
		layerId
	).map((path) => [styles.groups[path], { from: 'group', path }]);
	steps.push([styles.layers[layerId], { from: 'layer' }]);
	return merge<LayerStyle>(steps);
}

/** The style a group ends up with: its parents' styles, shortest path first, then its own. */
export function resolveGroupStyle(styles: LayerStyles, path: string): ResolvedStyle<GroupStyle> {
	const keys = path.split('.');
	const steps: [GroupStyle | undefined, StyleOrigin][] = keys.map((_, i) => {
		const prefix = keys.slice(0, i + 1).join('.');
		return [styles.groups[prefix], { from: 'group', path: prefix }];
	});
	return merge<GroupStyle>(steps);
}

function merge<T extends object>(steps: [object | undefined, StyleOrigin][]): ResolvedStyle<T> {
	const style: Record<string, unknown> = {};
	const origin: Record<string, StyleOrigin> = {};
	for (const [entry, from] of steps) {
		if (!entry) continue;
		for (const [key, value] of Object.entries(entry)) {
			// Auto means "as the parent", so it never overrides an inherited role.
			if (value === undefined || (key === 'role' && value === 'auto')) continue;
			style[key] = value;
			origin[key] = from;
		}
	}
	return { style: style as T, origin: origin as ResolvedStyle<T>['origin'] };
}

/** The layer styles an older link or file holds as separate zoom ranges and roles, by group path. */
export function migrateLayerStyles(zooms: LayerZooms, roles: LayerRoles): LayerStyles {
	const styles = emptyLayerStyles();
	for (const [path, range] of Object.entries(zooms)) {
		if (path === '__proto__') continue;
		const style: GroupStyle = {};
		if (range.min !== undefined) style.minzoom = range.min;
		if (range.max !== undefined) style.maxzoom = range.max;
		if (Object.keys(style).length > 0) styles.groups[path] = style;
	}
	for (const [path, role] of Object.entries(roles)) {
		if (path === '__proto__' || role === 'auto') continue;
		styles.groups[path] = { ...styles.groups[path], role };
	}
	return styles;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNumber(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value);
}

function isZoom(value: unknown): value is number {
	return isNumber(value) && value >= MIN_ZOOM && value <= MAX_ZOOM;
}

/** The entries of a record, without the `__proto__` key; none for anything else. */
function safeEntries(value: unknown): [string, unknown][] {
	return isRecord(value) ? Object.entries(value).filter(([key]) => key !== '__proto__') : [];
}
