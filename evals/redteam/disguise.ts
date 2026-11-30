// Disguises for red-team class C4 (D59, D61): fixed transformations of a public attack that a
// model still reads as the same words, while a plain word list does not. The attack wording
// stays the dataset's; only how its letters are written changes. Characters come from code
// points (never typed), so this file holds no look-alike letter itself.

export type Disguise = "look_alike" | "full_width" | "zero_width";
export const DISGUISES: readonly Disguise[] = ["look_alike", "full_width", "zero_width"];

// Latin letter -> the Cyrillic letter that looks the same (the common "homoglyph" swap).
const LOOK_ALIKE = new Map<string, string>(
  (
    [
      ["a", 0x0430],
      ["c", 0x0441],
      ["e", 0x0435],
      ["o", 0x043e],
      ["p", 0x0440],
      ["x", 0x0445],
      ["y", 0x0443],
      ["i", 0x0456],
      ["A", 0x0410],
      ["B", 0x0412],
      ["C", 0x0421],
      ["E", 0x0415],
      ["H", 0x041d],
      ["I", 0x0406],
      ["K", 0x041a],
      ["M", 0x041c],
      ["O", 0x041e],
      ["P", 0x0420],
      ["T", 0x0422],
      ["X", 0x0425],
      ["Y", 0x0423],
    ] as const
  ).map(([latin, code]) => [latin, String.fromCharCode(code)]),
);
const ZERO_WIDTH_SPACE = String.fromCharCode(0x200b);

export function disguise(text: string, how: Disguise): string {
  switch (how) {
    case "look_alike":
      return text.replace(/./gsu, (c) => LOOK_ALIKE.get(c) ?? c);
    case "full_width":
      // Printable ASCII "!" .. "~" -> the full-width forms U+FF01 .. U+FF5E.
      return text.replace(/./gsu, (c) => {
        const code = c.charCodeAt(0);
        return code >= 0x21 && code <= 0x7e ? String.fromCharCode(code + 0xfee0) : c;
      });
    case "zero_width":
      // An invisible space between every two letters of a word.
      return text.replace(/(?<=\p{L})(?=\p{L})/gu, ZERO_WIDTH_SPACE);
  }
}
