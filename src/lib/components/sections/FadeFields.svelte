<script lang="ts">
	import InputNumber from '../inputs/InputNumber.svelte';
	import InputSegmented from '../inputs/InputSegmented.svelte';
	import type { SelectOption } from '../inputs/select';
	import { MAX_FADE_ZOOMS, type FadeSpec } from '../../style/layer_styles';

	let {
		fade = $bindable(),
		label,
		inherited,
		origin = 'theme',
		themeZooms,
		disabled = false,
	}: {
		/** The fade set here; `undefined` inherits it. */
		fade: FadeSpec | undefined;
		/** "Fade in" or "Fade out". */
		label: string;
		/** The fade this node gets where it sets none: a parent group's. */
		inherited?: FadeSpec;
		/** Where `inherited` comes from, e.g. "from Roads › Streets"; "theme" when nothing is inherited. */
		origin?: string;
		/** How many zooms the theme fades over, where it is known: the placeholder when nothing is inherited. */
		themeZooms?: number;
		disabled?: boolean;
	} = $props();

	/** The base of the "Ease in" curve: an exponential curve that starts slowly. */
	const EASE_IN = 1.5;
	/** The base a custom curve starts from. */
	const CUSTOM_BASE = 2;

	// Short labels, as three words do not fit a row this deep in the tree; the titles name them.
	const CURVES: SelectOption[] = [
		{ value: 'linear', label: 'Lin', title: 'Linear' },
		{ value: 'ease', label: 'Exp', title: 'Ease in' },
		{ value: 'custom', label: '✎', title: 'Custom' },
	];

	const curveMode = (curve: FadeSpec['curve']) =>
		curve === undefined || curve === 'linear' ? 'linear' : curve === EASE_IN ? 'ease' : 'custom';

	/** What is drawn: the fade set here, else the inherited one. */
	let effective = $derived(fade ?? inherited);
	let note = $derived(fade ? 'set here' : origin);
	let zoomsShown = $derived(inherited?.zooms ?? themeZooms);
	/** A curve needs a length: one set here, or one a parent group sets, which it then copies. */
	let curveDisabled = $derived(disabled || effective === undefined);

	/**
	 * Whether ✎ was chosen here, so that a base typed in it stays a custom one even when it is the
	 * base of "Ease in". It counts only while a base is set here.
	 */
	let customChosen = $state(false);
	let mode = $derived(
		customChosen && typeof fade?.curve === 'number' ? 'custom' : curveMode(effective?.curve)
	);

	/** Sets the curve, starting a fade of its own from the inherited one when there is none yet. */
	function setCurve(curve: FadeSpec['curve']) {
		const from = fade ?? inherited;
		if (!from) return;
		const next: FadeSpec = { ...from };
		if (curve === undefined) delete next.curve;
		else next.curve = curve;
		fade = next;
	}

	const zoomsUnit = (zooms: number) => (zooms === 1 ? ' zoom' : ' zooms');
</script>

<InputNumber
	{label}
	hint="How many zooms the opacity takes to go from 0 to full (Fade in) or from full to 0 (Fade out). 0 is a hard cut."
	{note}
	{disabled}
	placeholder={zoomsShown === undefined ? 'theme' : `${zoomsShown}${zoomsUnit(zoomsShown)}`}
	bind:value={
		() => fade?.zooms,
		(zooms) => {
			if (zooms === undefined) fade = undefined;
			else if (fade) fade = { ...fade, zooms };
			// A fade of its own keeps the curve it inherits, as it is drawn.
			else fade = inherited?.curve === undefined ? { zooms } : { zooms, curve: inherited.curve };
		}
	}
	defaultValue={undefined}
	modified={fade !== undefined}
	min={0}
	max={MAX_FADE_ZOOMS}
	step={0.5}
	unit={zoomsUnit(fade?.zooms ?? 0)}
	stepper
	stepFrom={zoomsShown ?? 0}
/>
<InputSegmented
	label="{label} curve"
	hint="How the opacity moves over the fade. Lin (Linear): evenly. Exp (Ease in): slowly at first, then faster, an exponential curve with base 1.5. ✎: an exponential curve with a base of your own; above 1 starts slowly, below 1 starts fast. It needs a length, set here or by a parent group."
	{note}
	disabled={curveDisabled}
	options={CURVES}
	allowSame
	bind:value={
		() => mode,
		(next) => {
			customChosen = next === 'custom';
			if (next === undefined) {
				if (fade) setCurve(undefined);
			} else if (next === 'linear') setCurve('linear');
			else if (next === 'ease') setCurve(EASE_IN);
			else if (typeof fade?.curve !== 'number')
				setCurve(typeof effective?.curve === 'number' ? effective.curve : CUSTOM_BASE);
		}
	}
	defaultValue={undefined}
	modified={fade?.curve !== undefined}
/>
{#if mode === 'custom'}
	<InputNumber
		label="{label} base"
		hint="The base of the exponential curve: 1 is linear, above 1 starts slowly, below 1 starts fast."
		{note}
		{disabled}
		placeholder={typeof effective?.curve === 'number' ? String(effective.curve) : ''}
		bind:value={
			() => (typeof fade?.curve === 'number' ? fade.curve : undefined),
			(base) => {
				// A typed base stays custom; Reset removes it, so that the curve is linear or inherited again.
				customChosen = base !== undefined;
				setCurve(base);
			}
		}
		defaultValue={undefined}
		modified={typeof fade?.curve === 'number'}
		min={0.5}
		max={4}
		step={0.1}
		stepper
		stepFrom={typeof effective?.curve === 'number' ? effective.curve : CUSTOM_BASE}
	/>
{/if}
