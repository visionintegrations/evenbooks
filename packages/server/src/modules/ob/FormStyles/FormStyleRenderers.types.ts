/** Injection token of the resource -> paper template renderer map (see FormStyleRenderers.ts). */
export const FORM_STYLE_RENDERERS = 'FORM_STYLE_RENDERERS';

export type FormStyleRenderer = (props: Record<string, any>) => string;
