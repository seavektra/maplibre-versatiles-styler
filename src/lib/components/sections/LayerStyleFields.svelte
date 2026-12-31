<script lang="ts" module>
	import type { SelectOption } from '../inputs/select';

	// Symbols, as three words do not fit a row this deep in the tree.
	export const DASH_MODES: SelectOption[] = [
		{ value: 'solid', label: '━━', title: 'Solid' },
		{ value: 'dashed', label: '╍╍', title: 'Dashed' },
		{ value: 'custom', label: '✎', title: 'Custom' },
	];
</script>

<script lang="ts">
	import type { StyleSpecification } from 'maplibre-gl';
	import InputCheckbox from '../inputs/InputCheckbox.svelte';
	import InputColor from '../inputs/InputColor.svelte';
	import InputIcon from '../inputs/InputIcon.svelte';
	import InputNumber from '../inputs/InputNumber.svelte';
	import InputSegmented from '../inputs/InputSegmented.svelte';
	import InputSelect from '../inputs/InputSelect.svelte';
	import InputText from '../inputs/InputText.svelte';
	import FadeFields from './FadeFields.svelte';
	import { normalizeColor } from '../inputs/color_model';
	import { formatDashPattern, parseDashPattern, sameDash } from '../../options/layers';
	import {
		MAX_ICON_HALO_WIDTH,
		type LayerStyle,
		type ResolvedStyle,
	} from '../../style/layer_styles';
	import { layerIcons, type LayerIcon } from '../../style/layer_icons';
	import { iconLabel, useIconPickerState } from '../state/icon_picker.svelte';
	import type { SourceRole } from '../../style/roles';
	import { MAX_ZOOM, MIN_ZOOM, summarizeLayer, type ZoomRange } from '../../style/zooms';
	import { COLOR_PROPERTY } from '../../style/apply_layer_styles';
	import { opacityProperties } from '../../style/fade';
	import type { NewStyleLayer } from '../../style/layer_mapping';
	import {
		LABEL_FONTS,
		PAINT_FIELDS,
		type LabelFont,
		type NewLayerStyle,
	} from '../../style/basemap';

	type StyleLayer = StyleSpecification['layers'][number];

	let {
		kind,
		style = $bindable(),
		inherited,
		originLabel,
		themeLayer,
		themeZooms,
		newLayer,
		paint,
		paintDefaults,
		setPaint,
		rolesShown = false,
		disabled = false,
	}: {
		/** A group's form has the zoom, fade and source fields; a layer's also its paint. */
		kind: 'group' | 'layer';
		/** What this group or layer sets; an empty object when it sets nothing. */
		style: LayerStyle;
		/** What it gets where it sets nothing: its parent groups' styles, and where each field comes from. */
		inherited: ResolvedStyle<LayerStyle>;
		/** The names of a group path as the menu shows them, e.g. "Roads › Streets". */
		originLabel: (path: string) => string;
		/** The layer in the style on the map, for the values it is drawn with where nothing is set. */
		themeLayer?: StyleLayer;
		/** The zooms of a group in the style as built, for the placeholders of its zoom fields. */
		themeZooms?: ZoomRange;
		/** The layer, when a basemap's layer mapping adds it: its paint is edited with `setPaint`. */
		newLayer?: NewStyleLayer;
		/** The new layer's paint as set; an empty object when nothing is. */
		paint?: NewLayerStyle;
		/** What a new layer is drawn with where its paint sets nothing. */
		paintDefaults?: Required<Omit<NewLayerStyle, 'dash'>>;
		setPaint?: <K extends keyof NewLayerStyle>(
			field: K,
			value: NewLayerStyle[K] | undefined
		) => void;
		rolesShown?: boolean;
		disabled?: boolean;
	} = $props();

	const ROLE_OPTIONS: SelectOption[] = [
		{ value: 'auto', label: 'Auto' },
		{ value: 'offline', label: 'Offline' },
		{ value: 'online', label: 'Online' },
		{ value: 'switch', label: 'Switch' },
	];

	const FONT_OPTIONS: SelectOption[] = (Object.keys(LABEL_FONTS) as LabelFont[]).map((font) => ({
		value: font,
		label: font === 'bold' ? 'Bold' : 'Regular',
	}));

	/** The pattern a line gets when it is switched to a custom one and its theme has none. */
	const CUSTOM_DASH = [2, 1];

	const what = $derived(kind === 'group' ? 'group' : 'layer');

	/** Sets one field; `undefined` removes it, so that the field is inherited again. */
	function set<K extends keyof LayerStyle>(key: K, value: LayerStyle[K] | undefined) {
		const next = { ...style };
		if (value === undefined) delete next[key];
		else next[key] = value;
		style = next;
	}

	/** Where a field's value comes from: set here, a parent group, or the theme. */
	function noteOf(key: keyof LayerStyle): string {
		if (style[key] !== undefined) return 'set here';
		const origin = inherited.origin[key];
		if (origin?.from === 'group') return `from ${originLabel(origin.path)}`;
		return origin ? 'set here' : 'theme';
	}

	let themePaint = $derived(
		(themeLayer && 'paint' in themeLayer ? themeLayer.paint : undefined) as
			Record<string, unknown> | undefined
	);

	let themeMin = $derived(kind === 'group' ? themeZooms?.min : themeLayer?.minzoom);
	let themeMax = $derived(kind === 'group' ? themeZooms?.max : themeLayer?.maxzoom);

	/** How many zooms the layer fades in over as it is drawn, where its ⓘ would show one. */
	let themeFadeIn = $derived.by(() => {
		const fade = themeLayer ? summarizeLayer(themeLayer).fade : undefined;
		return fade ? fade[1] - fade[0] : undefined;
	});

	let themeFadeOut = $derived(themeLayer ? summarizeLayer(themeLayer).fadeOut : undefined);

	let colorProperty = $derived(themeLayer ? COLOR_PROPERTY[themeLayer.type] : undefined);

	/** A colour a paint value draws with: itself, or else the first colour of its expression. */
	function findColor(value: unknown): string | undefined {
		if (typeof value === 'string') return normalizeColor(value) ? value : undefined;
		if (!Array.isArray(value)) return undefined;
		for (const item of value.slice(1)) {
			const color = findColor(item);
			if (color) return color;
		}
		return undefined;
	}

	let themeColor = $derived((colorProperty && findColor(themePaint?.[colorProperty])) ?? '#000000');

	/** The page's icon library; without one the layers have no icon fields. */
	const iconLibrary = useIconPickerState();

	/** The images the theme's layer draws, which the icon rows replace. */
	let themeIcons = $derived(
		iconLibrary && themeLayer?.type === 'symbol'
			? layerIcons(themeLayer.layout?.['icon-image'])
			: []
	);
	/** Whether the theme's layer draws text too, whose colour the colour field then sets. */
	let hasText = $derived(
		themeLayer?.type === 'symbol' && themeLayer.layout?.['text-field'] !== undefined
	);
	/** Whether a style can colour none of the images the layer draws now. */
	let fullColour = $derived(
		themeIcons.length > 0 &&
			themeIcons.every((icon) => !iconLibrary?.recolorable(style.icons?.[icon.name] ?? icon.name))
	);
	const FULL_COLOUR_HINT = 'These icons are full colour, which a style cannot recolour.';

	let themeIconColor = $derived(findColor(themePaint?.['icon-color']) ?? '#000000');
	/** A layer the theme gives no halo has a transparent one. */
	let themeHaloColor = $derived(findColor(themePaint?.['icon-halo-color']) ?? '#00000000');
	let themeHaloWidth = $derived(
		typeof themePaint?.['icon-halo-width'] === 'number' ? themePaint['icon-halo-width'] : 0
	);

	/** A row's label: "Icon" for the only image, else its kinds, the first two in the theme's order. */
	function iconRowLabel(icon: LayerIcon): string {
		if (themeIcons.length === 1) return 'Icon';
		if (icon.kinds.length === 0) return iconLabel(icon.name);
		const more = icon.kinds.length - 2;
		return icon.kinds.slice(0, 2).join(', ') + (more > 0 ? ` +${more}` : '');
	}

	/** Replaces one of the theme's images; `undefined` returns it to the theme's. */
	function setIcon(name: string, replacement: string | undefined) {
		const next = { ...style.icons };
		if (replacement === undefined) delete next[name];
		else next[name] = replacement;
		set('icons', Object.keys(next).length > 0 ? next : undefined);
	}

	let hasOpacity = $derived(themeLayer ? opacityProperties(themeLayer.type).length > 0 : false);
	let isLine = $derived(themeLayer?.type === 'line');

	/** The theme's dash pattern of a line: whether it has one, and its lengths when they are plain. */
	let themeDashed = $derived(themePaint?.['line-dasharray'] !== undefined);
	let themeDash = $derived.by(() => {
		let value = themePaint?.['line-dasharray'];
		if (Array.isArray(value) && value[0] === 'literal') value = value[1];
		return Array.isArray(value) && value.every((n) => typeof n === 'number')
			? (value as number[])
			: undefined;
	});
	let dashModes = $derived(DASH_MODES.filter((mode) => mode.value !== 'dashed' || themeDashed));

	let newFields = $derived(newLayer && setPaint ? PAINT_FIELDS[newLayer.type] : []);
	const paintNote = (field: keyof NewLayerStyle) =>
		paint?.[field] !== undefined ? 'set here' : 'default';
</script>

{#each ['min', 'max'] as const as bound (bound)}
	{@const key = bound === 'min' ? 'minzoom' : 'maxzoom'}
	{@const usual = inherited.style[key] ?? (bound === 'min' ? themeMin : themeMax)}
	<InputNumber
		label={bound === 'min' ? 'Min zoom' : 'Max zoom'}
		hint={bound === 'min'
			? `The zoom this ${what} is drawn from. The tiles must hold its data at that zoom.`
			: `The zoom this ${what} is hidden from.`}
		note={noteOf(key)}
		{disabled}
		placeholder={usual === undefined ? 'no limit' : String(usual)}
		bind:value={
			// A typed zoom is kept even when it is the one inherited; only Reset removes it.
			() => style[key], (zoom) => set(key, zoom)
		}
		defaultValue={undefined}
		modified={style[key] !== undefined}
		min={MIN_ZOOM}
		max={MAX_ZOOM}
		step={1}
		stepper
		stepFrom={usual ?? (bound === 'max' ? MAX_ZOOM : MIN_ZOOM)}
	/>
{/each}
<InputSegmented
	label="Zoom ramp"
	hint="Shift: the {what}'s zoom curves (width, size, opacity and the rest) move with its min zoom. Keep: they stay where the theme draws them."
	note={noteOf('ramp')}
	{disabled}
	options={[
		{ value: 'shift', label: 'Shift' },
		{ value: 'keep', label: 'Keep' },
	]}
	allowSame
	bind:value={
		() => style.ramp ?? inherited.style.ramp ?? 'shift',
		(ramp) => set('ramp', ramp as LayerStyle['ramp'] | undefined)
	}
	defaultValue={undefined}
	modified={style.ramp !== undefined}
/>
<FadeFields
	label="Fade in"
	bind:fade={() => style.fadeIn, (fade) => set('fadeIn', fade)}
	inherited={inherited.style.fadeIn}
	origin={noteOf('fadeIn')}
	themeZooms={themeFadeIn}
	{disabled}
/>
<FadeFields
	label="Fade out"
	bind:fade={() => style.fadeOut, (fade) => set('fadeOut', fade)}
	inherited={inherited.style.fadeOut}
	origin={noteOf('fadeOut')}
	themeZooms={themeFadeOut}
	{disabled}
/>
{#if rolesShown}
	<InputSelect
		label="Source"
		hint="Where this {what} is drawn from. Auto: the offline file for layers that start below the switch zoom, the online tiles for those that start at it or later. Switch: both, the online tiles fading in at the switch zoom. On Auto, a sub-group or a layer follows its parent."
		note={noteOf('role')}
		{disabled}
		options={ROLE_OPTIONS}
		bind:value={
			// Unset, it shows the role it inherits from a parent group.
			() => style.role ?? inherited.style.role ?? 'auto',
			// Auto is never stored: it is what a group or a layer has when nothing is set.
			(role) =>
				set('role', role === undefined || role === 'auto' ? undefined : (role as SourceRole))
		}
		defaultValue="auto"
		modified={style.role !== undefined}
	/>
{/if}

{#if kind === 'layer' && newLayer && paint && paintDefaults && setPaint}
	<!-- A layer the basemap adds, which no theme colours: its paint is the basemap's own. -->
	{#each newFields as field (field)}
		{#if field === 'color' || field === 'haloColor'}
			<InputColor
				label={field === 'color' ? 'Colour' : 'Halo colour'}
				note={paintNote(field)}
				{disabled}
				allowSame
				bind:value={() => paint[field] ?? paintDefaults[field], (color) => setPaint(field, color)}
				defaultValue={paintDefaults[field]}
				modified={paint[field] !== undefined}
				onReset={() => setPaint(field, undefined)}
			/>
		{:else if field === 'opacity'}
			<InputNumber
				label="Opacity"
				note={paintNote(field)}
				{disabled}
				placeholder="{Math.round(paintDefaults.opacity * 100)}%"
				bind:value={() => paint.opacity, (opacity) => setPaint('opacity', opacity)}
				defaultValue={undefined}
				min={0}
				max={1}
				scale={100}
				unit="%"
				stepFrom={paintDefaults.opacity}
			/>
		{:else if field === 'width' || field === 'radius' || field === 'size' || field === 'haloWidth'}
			{@const labels = { width: 'Width', radius: 'Radius', size: 'Size', haloWidth: 'Halo width' }}
			<InputNumber
				label={labels[field]}
				note={paintNote(field)}
				{disabled}
				placeholder="{paintDefaults[field]} px"
				bind:value={() => paint[field], (value) => setPaint(field, value)}
				defaultValue={undefined}
				min={field === 'size' ? 1 : 0}
				max={field === 'size' ? 48 : 20}
				step={field === 'size' ? 1 : 0.5}
				unit=" px"
				stepFrom={paintDefaults[field]}
			/>
		{:else if field === 'font'}
			<InputSegmented
				label="Font"
				note={paintNote(field)}
				{disabled}
				options={FONT_OPTIONS}
				allowSame
				bind:value={
					() => paint.font ?? paintDefaults.font,
					(font) => setPaint('font', font as LabelFont | undefined)
				}
				defaultValue={undefined}
				modified={paint.font !== undefined}
			/>
		{:else if field === 'dash'}
			<InputText
				label="Pattern"
				hint="Lengths of dashes and gaps in turn, in multiples of the line width: 3 1 is a long dash and a short gap. Reset makes the line solid."
				note={paintNote(field)}
				{disabled}
				placeholder="solid"
				bind:value={
					() => (paint.dash ? formatDashPattern(paint.dash) : undefined),
					(text) => setPaint('dash', text === undefined ? undefined : parseDashPattern(text))
				}
				defaultValue={undefined}
			/>
		{/if}
	{/each}
{:else if kind === 'layer'}
	{#if colorProperty}
		<InputColor
			label={themeIcons.length > 0 && hasText ? 'Text colour' : 'Colour'}
			note={style.color !== undefined ? 'set here' : 'theme'}
			{disabled}
			allowSame
			bind:value={() => style.color ?? themeColor, (color) => set('color', color)}
			defaultValue={themeColor}
			modified={style.color !== undefined}
			onReset={() => set('color', undefined)}
		/>
	{/if}
	{#if hasOpacity}
		<InputNumber
			label="Opacity"
			hint="Multiplies the layer's opacity at every zoom. 100% is as the theme draws it."
			note={style.opacity !== undefined ? 'set here' : 'theme'}
			{disabled}
			placeholder="100%"
			bind:value={() => style.opacity, (opacity) => set('opacity', opacity)}
			defaultValue={undefined}
			min={0}
			max={1}
			scale={100}
			unit="%"
			stepFrom={1}
		/>
	{/if}
	{#if themeIcons.length > 0}
		{#each themeIcons as icon (icon.name)}
			<InputIcon
				label={iconRowLabel(icon)}
				name={icon.kinds.length > 0 ? icon.kinds.join(', ') : icon.name}
				note={style.icons?.[icon.name] !== undefined ? 'set here' : 'theme'}
				{disabled}
				value={style.icons?.[icon.name] ?? icon.name}
				modified={style.icons?.[icon.name] !== undefined}
				onpick={(picked) => setIcon(icon.name, picked)}
				onReset={() => setIcon(icon.name, undefined)}
			/>
		{/each}
		<InputColor
			label="Icon colour"
			hint={fullColour ? FULL_COLOUR_HINT : undefined}
			note={style.iconColor !== undefined ? 'set here' : 'theme'}
			disabled={disabled || fullColour}
			allowSame
			bind:value={() => style.iconColor ?? themeIconColor, (color) => set('iconColor', color)}
			defaultValue={themeIconColor}
			modified={style.iconColor !== undefined}
			onReset={() => set('iconColor', undefined)}
		/>
		<InputColor
			label="Halo colour"
			hint={fullColour ? FULL_COLOUR_HINT : 'The colour of the halo around the icon.'}
			note={style.iconHaloColor !== undefined ? 'set here' : 'theme'}
			disabled={disabled || fullColour}
			allowSame
			bind:value={
				() => style.iconHaloColor ?? themeHaloColor, (color) => set('iconHaloColor', color)
			}
			defaultValue={themeHaloColor}
			modified={style.iconHaloColor !== undefined}
			onReset={() => set('iconHaloColor', undefined)}
		/>
		<InputNumber
			label="Halo width"
			hint={fullColour ? FULL_COLOUR_HINT : 'The width of the halo around the icon.'}
			note={style.iconHaloWidth !== undefined ? 'set here' : 'theme'}
			disabled={disabled || fullColour}
			placeholder="{themeHaloWidth} px"
			bind:value={() => style.iconHaloWidth, (width) => set('iconHaloWidth', width)}
			defaultValue={undefined}
			min={0}
			max={MAX_ICON_HALO_WIDTH}
			step={0.5}
			unit=" px"
			stepFrom={themeHaloWidth}
		/>
	{/if}
	{#if isLine}
		<InputNumber
			label="Width"
			hint="Multiplies the line's width at every zoom. 1× is as the theme draws it."
			note={style.widthScale !== undefined ? 'set here' : 'theme'}
			{disabled}
			placeholder="1×"
			bind:value={() => style.widthScale, (scale) => set('widthScale', scale)}
			defaultValue={undefined}
			min={0.25}
			max={4}
			step={0.05}
			logarithmic
			unit="×"
			stepFrom={1}
		/>
		<InputSegmented
			label="Line"
			hint="━━ solid, ╍╍ the theme's own dash pattern for this line, ✎ a pattern of your own."
			note={style.dash !== undefined ? 'set here' : 'theme'}
			{disabled}
			options={dashModes}
			allowSame
			bind:value={
				() =>
					style.dash === undefined
						? themeDashed
							? 'dashed'
							: 'solid'
						: style.dash === false
							? 'solid'
							: 'custom',
				(mode) => {
					if (mode === undefined || mode === 'dashed') set('dash', undefined);
					else if (mode === 'solid') set('dash', false);
					else if (!Array.isArray(style.dash)) set('dash', [...(themeDash ?? CUSTOM_DASH)]);
				}
			}
			defaultValue={undefined}
			modified={style.dash !== undefined}
		/>
		{#if Array.isArray(style.dash)}
			<InputText
				label="Pattern"
				hint="Lengths of dashes and gaps in turn, in multiples of the line width: 3 1 is a long dash and a short gap."
				note="set here"
				{disabled}
				placeholder="e.g. 3 1"
				bind:value={
					() => formatDashPattern(style.dash as number[]),
					(text) => {
						const pattern = text === undefined ? undefined : parseDashPattern(text);
						if (pattern) set('dash', pattern);
					}
				}
				defaultValue={themeDash ? formatDashPattern(themeDash) : undefined}
				modified={themeDash !== undefined && !sameDash(style.dash, themeDash)}
			/>
		{/if}
	{/if}
{/if}
{#if kind === 'group' || ['line', 'fill'].includes(themeLayer?.type ?? newLayer?.type ?? '')}
	<InputCheckbox
		label="Merge layers"
		hint="Draw these style layers as fewer map layers where the map looks the same. The app draws fewer layers per tile."
		note={style.merge !== undefined || inherited.origin.merge ? noteOf('merge') : undefined}
		{disabled}
		bind:value={
			() => style.merge ?? inherited.style.merge ?? false,
			// Equal to what is inherited, it is not stored: Reset and ticking it again both inherit.
			(merge) => set('merge', merge === (inherited.style.merge ?? false) ? undefined : merge)
		}
		defaultValue={inherited.style.merge ?? false}
		modified={style.merge !== undefined}
	/>
{/if}
