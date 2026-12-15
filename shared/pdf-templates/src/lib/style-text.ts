/**
 * Prepares CSS for a `<style>` element's content. A style element's text
 * runs until the first `</style`, so every `<` is removed: it never appears in
 * the stylesheets the templates are given, and removing it keeps the text
 * inside its own element.
 * @param {string} css - The stylesheet text.
 * @returns {string}
 */
export const toStyleElementText = (css: string): string =>
  String(css).replace(/</g, "");
