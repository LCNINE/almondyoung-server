export function HighlightText({
  text,
  phrases,
}: {
  text: string;
  phrases: readonly string[];
}) {
  if (phrases.length === 0) {
    return <>{text}</>;
  }

  const pattern = [...phrases]
    .sort((a, b) => b.length - a.length)
    .map((phrase) => phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');

  return (
    <>
      {text.split(new RegExp(`(${pattern})`)).map((part, index) =>
        phrases.includes(part) ? (
          <mark
            key={index}
            className="bg-[#fde68a] px-0.5 font-semibold text-inherit"
          >
            {part}
          </mark>
        ) : (
          part
        )
      )}
    </>
  );
}
