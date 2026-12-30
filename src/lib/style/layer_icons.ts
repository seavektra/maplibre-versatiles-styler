/**
 * The images a layer's `icon-image` names, and their replacement. It reads a plain name, a `match`
 * with its fallback and, for the names alone, the other expressions that pick an image (`case`,
 * `step`, `coalesce`, `image`, `literal`, `let`) and the older functions with `stops` and a
 * `default`, with kinds when categorical.
 */

/** The label of the fallback of a `match`. */
export const OTHER_KIND = 'other';

/** An image a layer draws, with the kinds of feature that lead to it where they are known. */
export interface LayerIcon {
	name: string;
	kinds: string[];
}

/** The images of an `icon-image` value, each once, in the order they are named; empty names skipped. */
export function layerIcons(iconImage: unknown): LayerIcon[] {
	const icons = new Map<string, string[]>();
	const add = (name: string, kinds: readonly string[]) => {
		// A name with a `{field}` token is made up per feature.
		if (name === '' || name.includes('{')) return;
		let known = icons.get(name);
		if (!known) icons.set(name, (known = []));
		for (const kind of kinds) if (!known.includes(kind)) known.push(kind);
	};
	if (isCategorical(iconImage)) {
		for (const stop of iconImage.stops) {
			if (Array.isArray(stop) && typeof stop[1] === 'string') add(stop[1], [String(stop[0])]);
		}
		if (typeof iconImage.default === 'string') add(iconImage.default, [OTHER_KIND]);
	} else if (isPlainMatch(iconImage)) {
		for (let i = 2; i + 1 < iconImage.length; i += 2) {
			const labels: unknown = iconImage[i];
			add(iconImage[i + 1] as string, (Array.isArray(labels) ? labels : [labels]).map(String));
		}
		add(iconImage[iconImage.length - 1] as string, [OTHER_KIND]);
	} else {
		mapNames(iconImage, (name) => {
			add(name, []);
			return name;
		});
	}
	return [...icons].map(([name, kinds]) => ({ name, kinds }));
}

/**
 * An `icon-image` value with each image named in `replacements` replaced by its value there. The
 * names are replaced at once, so two images can swap. A value that names none of them comes back as
 * it is.
 */
export function replaceIcons(
	iconImage: unknown,
	replacements: Readonly<Record<string, string>>
): unknown {
	return mapNames(iconImage, (name) =>
		Object.prototype.hasOwnProperty.call(replacements, name) ? replacements[name] : name
	);
}

/** Whether a value is an older property function that maps a property's values to names. */
function isCategorical(value: unknown): value is { stops: unknown[]; default?: unknown } {
	if (value === null || typeof value !== 'object') return false;
	const { type, property, stops } = value as Record<string, unknown>;
	return type === 'categorical' && typeof property === 'string' && Array.isArray(stops);
}

/** Whether a value is a `match` whose outputs and fallback are all names. */
function isPlainMatch(value: unknown): value is unknown[] {
	if (!Array.isArray(value) || value[0] !== 'match' || value.length < 5) return false;
	if (typeof value[value.length - 1] !== 'string') return false;
	for (let i = 3; i < value.length - 1; i += 2) if (typeof value[i] !== 'string') return false;
	return true;
}

/** The value with every image name, where an expression gives one, passed through `map`. */
function mapNames(value: unknown, map: (name: string) => string): unknown {
	if (typeof value === 'string') return map(value);
	if (Array.isArray(value)) {
		const last = value.length - 1;
		// The positions of the expression that give a result; inputs, conditions and labels stay.
		let isOutput: (i: number) => boolean;
		switch (value[0]) {
			case 'match':
				isOutput = (i) => i >= 3 && (i % 2 === 1 || i === last);
				break;
			case 'case':
				isOutput = (i) => i >= 2 && (i % 2 === 0 || i === last);
				break;
			case 'step':
				isOutput = (i) => i >= 2 && i % 2 === 0;
				break;
			case 'coalesce':
			case 'image':
			case 'literal':
				isOutput = (i) => i >= 1;
				break;
			case 'let':
				// The body only: a bound value need not be an image.
				isOutput = (i) => i === last;
				break;
			default:
				return value;
		}
		return value.map((item, i) => (isOutput(i) ? mapNames(item, map) : item));
	}
	if (value !== null && typeof value === 'object' && 'stops' in value) {
		const { stops, default: fallback } = value as { stops: unknown; default?: unknown };
		if (!Array.isArray(stops)) return value;
		return {
			...value,
			...(fallback !== undefined ? { default: mapNames(fallback, map) } : {}),
			stops: stops.map((stop) =>
				Array.isArray(stop) ? [stop[0], mapNames(stop[1], map)] : (stop as unknown)
			),
		};
	}
	return value;
}
