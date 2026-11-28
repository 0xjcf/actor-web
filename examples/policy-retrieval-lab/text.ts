const stopWords = new Set(
  'a an and are be can do for how if in is it long may not of or should the to we what when whether'.split(
    ' '
  )
);

/** Content tokens only. Ranking must not treat function words as evidence. */
export function contentWords(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter(
    (word) => word.length > 1 && !stopWords.has(word)
  );
}
