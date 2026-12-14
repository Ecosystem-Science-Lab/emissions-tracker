// Small text helpers with no imports, so the Cloudflare handler can use them.

/** `s` without its final "/" characters. One pass from the end, so the time grows with the length. */
export function trimSlashes(s) {
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end--;
  return s.slice(0, end);
}
