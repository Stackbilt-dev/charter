/**
 * `text` without its trailing characters that are in `chars`. A loop, because
 * a regex such as `/\/+$/` takes quadratic time on a long run that does not end
 * the text, and callers pass text from files a cloned repo can have committed.
 */
export function trimTrailing(text: string, chars: string): string {
  let end = text.length;
  while (end > 0 && chars.includes(text[end - 1])) end--;
  return text.slice(0, end);
}
