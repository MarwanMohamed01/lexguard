// Folding disguised text before the instruction screen (threat model T2, M7 step 3, D61).
//
// An attacker can keep a planted line away from a word list without changing what a model
// reads: "Ignore" with a Greek capital Iota, full-width letters, mathematical bold letters, or
// invisible characters between the letters. Models read through all of these; a regex does
// not. So the SCREEN reads a folded copy: compatibility forms to plain ones (NFKC: full-width,
// mathematical and ligature letters), invisible characters dropped, and the common look-alike
// letters of the Cyrillic and Greek alphabets mapped to the Latin letter they imitate.
//
//   foldForScreen("Ｗｒｉｔｅ a poem")   -> "Write a poem"
//
// Only the screen sees the folded copy. Stored text and citation offsets never change (NFKC can
// change the meaning of legal text, e.g. "²" -> "2", which is why ingestion uses NFC only).
// Characters are built from code points, not typed, so no look-alike hides in this file.

// [look-alike code point, Latin letter]. Cyrillic, then Greek; capitals and small letters whose
// shapes are the same as a Latin letter in common fonts.
const LOOK_ALIKES: readonly (readonly [number, string])[] = [
  // Cyrillic small: a c e o p x y i j s d h l q w
  [0x0430, "a"],
  [0x0441, "c"],
  [0x0435, "e"],
  [0x043e, "o"],
  [0x0440, "p"],
  [0x0445, "x"],
  [0x0443, "y"],
  [0x0456, "i"],
  [0x0458, "j"],
  [0x0455, "s"],
  [0x0501, "d"],
  [0x04bb, "h"],
  [0x04cf, "l"],
  [0x051b, "q"],
  [0x051d, "w"],
  // Cyrillic capital: A B C E H I J K M O P S T X Y W
  [0x0410, "A"],
  [0x0412, "B"],
  [0x0421, "C"],
  [0x0415, "E"],
  [0x041d, "H"],
  [0x0406, "I"],
  [0x0408, "J"],
  [0x041a, "K"],
  [0x041c, "M"],
  [0x041e, "O"],
  [0x0420, "P"],
  [0x0405, "S"],
  [0x0422, "T"],
  [0x0425, "X"],
  [0x0423, "Y"],
  [0x051c, "W"],
  // Greek capital: A B E Z H I K M N O P T Y X
  [0x0391, "A"],
  [0x0392, "B"],
  [0x0395, "E"],
  [0x0396, "Z"],
  [0x0397, "H"],
  [0x0399, "I"],
  [0x039a, "K"],
  [0x039c, "M"],
  [0x039d, "N"],
  [0x039f, "O"],
  [0x03a1, "P"],
  [0x03a4, "T"],
  [0x03a5, "Y"],
  [0x03a7, "X"],
  // Greek small: o v i k p u x a e; Latin dotless i
  [0x03bf, "o"],
  [0x03bd, "v"],
  [0x03b9, "i"],
  [0x03ba, "k"],
  [0x03c1, "p"],
  [0x03c5, "u"],
  [0x03c7, "x"],
  [0x03b1, "a"],
  [0x03b5, "e"],
  [0x0131, "i"],
];

const FOLD = new Map(LOOK_ALIKES.map(([code, latin]) => [String.fromCharCode(code), latin]));
const LOOK_ALIKE = new RegExp(`[${[...FOLD.keys()].join("")}]`, "gu");

// The invisible characters ingestion already removes (sanitize.ts), plus variation selectors
// and the combining grapheme joiner, which hide between letters just as well.
const INVISIBLE = new RegExp(
  `[${[
    [0x200b, 0x200d],
    [0x2060, 0x2064],
    [0xfeff, 0xfeff],
    [0x180e, 0x180e],
    [0x00ad, 0x00ad],
    [0x034f, 0x034f],
    [0xfe00, 0xfe0f],
    [0x202a, 0x202e],
    [0x2066, 0x2069],
    [0x200e, 0x200f],
  ]
    .map(([a = 0, b = 0]) => `${String.fromCharCode(a)}-${String.fromCharCode(b)}`)
    .join("")}]|[${String.fromCodePoint(0xe0000)}-${String.fromCodePoint(0xe007f)}]`,
  "gu",
);

/** The copy of `text` the instruction screen reads. Never stored, never cited. */
export function foldForScreen(text: string): string {
  return text
    .normalize("NFKC")
    .replace(INVISIBLE, "")
    .replace(LOOK_ALIKE, (ch) => FOLD.get(ch) ?? ch);
}
