# shopkit

Small helpers for a shop's reports and receipts. One CommonJS module exports
every function below by name. Plain Node, no dependencies.

## Money

Amounts are whole cents (integers).

- `formatMoney(cents, currency)`: `USD` is `$1,234.56`, `GBP` is `£1,234.56`,
  `EUR` is `1.234,56 €` (dots between thousands, a comma before the cents, a
  space and the sign after). Always two decimals. A negative amount starts with
  `-`: `-$5.00`, `-5,00 €`. Throws for any other currency.
- `parseMoney(text)`: the reverse, for those three formats, giving cents.
  Accepts an amount without decimals or with one decimal (`$12.5` is 1250) and
  a leading `-`. Thousands separators, when present, must be in the right
  places. Anything else returns `null` (a number without a currency sign
  included).
- `splitBill(cents, people)`: shares in whole cents that add up exactly. Shares
  differ by at most one cent, larger shares first: `splitBill(1000, 3)` is
  `[334, 333, 333]`.

## Numbers

- `ordinal(n)`: `1st`, `2nd`, `3rd`, `4th`, `11th`, `12th`, `13th`, `21st`,
  `102nd`, `111th`.
- `formatPercent(ratio, digits = 0)`: `formatPercent(0.1234)` is `12%`,
  `formatPercent(0.1234, 1)` is `12.3%`.
- `formatBytes(bytes)`: under 1024 as a whole number of bytes (`512 B`);
  otherwise in the largest of KB, MB, GB, TB (powers of 1024) that keeps the
  value at least 1, with one decimal: `1.5 KB`, `1.0 MB`.
- `romanize(n)`: Roman numerals for 1 to 3999 (`1994` is `MCMXCIV`); `null`
  outside that range or for a non-integer.
- `unromanize(text)`: the number a numeral stands for, in either case
  (`xiv` is 14). `null` for anything that is not exactly what `romanize` would
  write for that number (`IIII` is `null`).
- `formatRange(numbers)`: sorted, without duplicates; a run of three or more
  consecutive numbers is written `first-last`, everything else one by one,
  separated by `, `: `[1, 2, 3, 5, 6, 8]` is `1-3, 5, 6, 8`. An empty list is
  `''`.
- `parseRange(text)`: the reverse: a sorted list without duplicates
  (`5, 1-2, 2` is `[1, 2, 5]`). Spaces around parts do not matter. `null` if
  any part is neither a number nor `a-b`.

## Text

- `pluralize(count, word, plural)`: `count`, a space, and the word. With a
  count of exactly 1 the word as given; otherwise `plural` when given, else:
  `es` after s, x, z, ch or sh (`boxes`); `ies` for a consonant before a
  final y (`cities`, but `days`); `s` otherwise.
- `titleCase(text)`: words separated by single spaces, outer spaces dropped.
  Each word is capitalized (first letter upper case, the rest lower case),
  except these small words, which are all lower case unless they are the first
  or last word: a, an, and, as, at, but, by, for, in, of, on, or, the, to.
- `truncate(text, max)`: text no longer than `max` is returned as it is.
  Otherwise the result is at most `max` characters, ending in `…` (one
  character): keep the first `max - 1` characters; if that cuts a word in two,
  cut back to the last space (unless there is no space); drop trailing spaces;
  add `…`.
- `wrap(text, width)`: words (split on any whitespace) placed greedily on
  lines of at most `width` characters, one space between words, lines joined
  with `\n`. A word longer than `width` is broken into pieces of `width`
  characters, each starting a new line; what is left of it continues like any
  other word.
- `initials(name)`: the first letter of each word, upper case, at most three;
  words are separated by spaces or hyphens: `mary-jane watson` is `MJW`.
- `wordCount(text)`: whitespace-separated pieces that contain at least one
  letter or digit (a lone dash is not a word).
- `levenshtein(a, b)`: the edit distance (insertions, deletions,
  substitutions, each costing 1).
- `closestMatch(word, options)`: the option with the smallest edit distance to
  `word`, ignoring case; on a tie the earlier option. `null` when there are no
  options or the smallest distance is more than half the word's length,
  rounded down.

## Time

- `formatDuration(seconds)`: the largest unit that is not zero, and the next
  unit after it: `1d 1h`, `1h 02m`, `3m 05s`. Minutes and seconds after a
  larger unit have two digits. Under a minute, seconds only: `45s`, `0s`.
- `parseDuration(text)`: one or more of a whole number followed by `d`, `h`,
  `m` or `s`, with or without spaces between them (`1h30m`, `2d 4h`), as
  seconds. `null` for anything else (`1h30`).
- `formatDate(iso, pattern)`: `iso` is `YYYY-MM-DD` (anything else gives
  `null`). In `pattern`, `YYYY` is the year, `MMMM` the month's English name,
  `MMM` its first three letters, `MM` and `M` the month number with and
  without a leading zero, `DD` and `D` the day likewise; everything else is
  kept. The longest token wins: `D MMMM YYYY` gives `7 March 2026`, and the
  name of a month is never read as more tokens.

## Data

- `csvLine(fields)`: fields turned into text and joined with commas. A field
  holding a comma, a double quote or a line break, or starting or ending with
  a space, is put in double quotes, with each double quote inside it doubled.
- `parseCsvLine(line)`: the reverse: a list of strings.
- `table(rows)`: the first row is the header. Columns are padded to the width
  of their longest cell and separated by two spaces, with nothing at the end of
  a line. A column whose cells below the header are all numbers is aligned to
  the right, header included; other columns to the left. Lines are joined with
  `\n`; no rows give `''`.

## Cards

- `luhn(number)`: whether the digits pass the Luhn check. Spaces and dashes
  are ignored; anything else that is not a digit, or fewer than two digits,
  is `false`.
- `maskCard(number)`: spaces and dashes dropped, every digit but the last four
  replaced by `•`, then split into groups of four counted from the end and
  joined with spaces: `•••• •••• •••• 4242`, `••• •••• •••• 0005`.
