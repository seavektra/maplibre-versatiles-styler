<script lang="ts">
	import InputRow from './InputRow.svelte';

	let {
		label,
		hint,
		note,
		disabled = false,
		value = $bindable(),
		defaultValue,
		modified,
		onchange,
	}: {
		label: string;
		hint?: string;
		/** A small line under the label, e.g. where the value comes from. */
		note?: string;
		disabled?: boolean;
		value: boolean;
		defaultValue: boolean;
		/** Whether it counts as modified (and can be reset), where that is not just `value !== defaultValue`. */
		modified?: boolean;
		onchange?: () => void;
	} = $props();

	let isModified = $derived(modified ?? value !== defaultValue);

	function handleChange(e: Event) {
		const input = e.target as HTMLInputElement;
		value = input.checked;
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
	containerClass="checkbox-container"
	{isModified}
	onReset={reset}
>
	{#snippet children(uid)}
		<input id={uid} type="checkbox" checked={value} {disabled} onchange={handleChange} />
	{/snippet}
</InputRow>
