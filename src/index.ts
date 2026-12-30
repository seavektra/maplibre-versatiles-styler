export type {
	BasemapConfig,
	BasemapFile,
	BasemapState,
	IconItem,
	IconsConfig,
	VersaTilesStylerConfig,
} from './lib/types';
export type { LayerMapping } from './lib/style/layer_mapping';
export type { LayerMappingEditorOptions } from './lib/mapping/editor';
export type { BuildBasemapStyleOptions, BuiltBasemapStyle } from './lib/publish/build';
export type {
	BasemapStyleTrace,
	TraceChange,
	TraceGroup,
	TraceKeptApart,
	TraceLeftOut,
	TraceLeftOutReason,
	TraceMapLayer,
	TraceMapLayerSource,
	TraceStyleLayer,
	TraceStyleLayerSource,
	TraceZoomRange,
} from './lib/publish/trace';
export { LayerMappingEditor } from './lib/mapping/editor';
export { buildBasemapStyle } from './lib/publish/build';
export { traceBasemapStyle } from './lib/publish/trace';
export { VersaTilesStylerControl as default } from './lib/control';
