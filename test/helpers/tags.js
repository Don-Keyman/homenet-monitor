// Takes the tags out of a piece of the page, so a test can read its words.

/**
 * The text with every tag taken out and `put` left where each one stood ('' joins the words, ' ' keeps them apart).
 * It goes round until nothing changes, so a tag that only comes together once another is gone is taken out too.
 */
export function stripTags(html, put = '') {
  let text = String(html); let before;
  do { before = text; text = text.replace(/<[^>]*>/g, put); } while (text !== before);
  return text;
}
