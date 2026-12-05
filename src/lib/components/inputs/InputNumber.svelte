<script lang="ts">
	import InputRow from './InputRow.svelte';
	import EditableValue from './EditableValue.svelte';
	import {
		parseSliderInput,
		sliderLabel,
		sliderPosition,
		sliderRange,
		sliderValue,
	} from './number_slider';

	let {
		label,
		hint,
		note,
		disabled = false,
		value = $bindable(),
		defaultValue,
		min,
		max,
		scale = 1,
		step,
		logarithmic = false,
		unit = '',
		placeholder = 'Mixed',
		modified,
		stepper = false,
		stepFrom,
		onchange,
	}: {
		label: string;
		hint?: string;
		/** A small line under the label, e.g. where the value comes from. */
		note?: string;
		disabled?: boolean;
		/** `undefined` shows `placeholder`, e.g. for a group whose topics differ. */
		value: number | undefined;
		/** Reset writes it; `undefined` when the defaults differ, too. */
		defaultValue: number | undefined;
		min: number;
		max: number;
		/** Factor from the value to what is shown, e.g. 100 for percent. */
		scale?: number;
		/** The smallest change of the value. Default: 1 of what is shown (1 %, 1°). */
		step?: number;
		/** Spread the slider over the ratio `min`–`max`, for factors where 1 means no change. */
		logarithmic?: boolean;
		unit?: string;
		placeholder?: string;
		/** Overrides `value !== defaultValue`, when `value` summarises several settings. */
		modified?: boolean;
		/** Small arrows beside the value that change it by one `step`. */
		stepper?: boolean;
		/** Where the slider and the arrows start from while there is no value and no default. Default: `min`. */
		stepFrom?: number;
		onchange?: () => void;
	} = $props();

	let options = $derived({ min, max, scale, step: step ?? 1 / scale, logarithmic });
	let range = $derived(sliderRange(options));
	/** Where the slider and the arrows stand: the value, else the default, else `stepFrom`. */
	let shown = $derived(value ?? defaultValue ?? stepFrom ?? min);
	let isModified = $derived(modified ?? value !== defaultValue);

	function handleChange(e: Event) {
		const input = e.target as HTMLInputElement;
		value = sliderValue(parseFloat(input.value), options);
		onchange?.();
	}

	function handleTyped(text: string) {
		const typed = parseSliderInput(text, options);
		if (typed === undefined || typed === value) return;
		value = typed;
		onchange?.();
	}

	/** One step down or up from what is shown, kept within `min`–`max`. */
	function stepBy(direction: -1 | 1) {
		const size = step ?? 1 / scale;
		const next = Math.min(max, Math.max(min, shown + direction * size));
		if (next === value) return;
		value = next;
		onchange?.();
	}

	function reset() {
		value = defaultValue;
		onchange?.();
	}
</script>

<InputRow
	{label}
	{hint}
	{note}
	{disabled}
	containerClass={value === undefined ? 'number-container mixed' : 'number-container'}
	{isModified}
	onReset={reset}
>
	{#snippet children(uid)}
		<input
			id={uid}
			type="range"
			min={range.min}
			max={range.max}
			step={range.step}
			value={sliderPosition(shown, options)}
			style:--val="{((sliderPosition(shown, options) - range.min) / (range.max - range.min)) *
				100}%"
			{disabled}
			onchange={handleChange}
		/>
		{#snippet editable()}
			<EditableValue
				{label}
				{disabled}
				display={value === undefined ? placeholder : sliderLabel(value, options, unit)}
				editText={value === undefined ? '' : sliderLabel(value, options, '')}
				oncommit={handleTyped}
			/>
		{/snippet}
		<!-- Only the stepper wraps the value: a wrapper with display: contents has no box of its own. -->
		{#if stepper}
			<span class="stepper">
				<button
					type="button"
					class="step-button"
					aria-label="{label} down"
					disabled={disabled || shown <= min}
					onclick={() => stepBy(-1)}>‹</button
				>
				{@render editable()}
				<button
					type="button"
					class="step-button"
					aria-label="{label} up"
					disabled={disabled || shown >= max}
					onclick={() => stepBy(1)}>›</button
				>
			</span>
		{:else}
			{@render editable()}
		{/if}
	{/snippet}
</InputRow>
