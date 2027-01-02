const KEY =
  'h-14 rounded-xl border border-[#d4d4d8] bg-white text-2xl font-bold text-[#18181b] active:bg-[#f4f4f5]';

export function NumberKeypad({
  onDigit,
  onClear,
  onDone,
}: {
  onDigit(digit: number): void;
  onClear(): void;
  onDone(): void;
}) {
  return (
    <div
      role="group"
      aria-label="숫자 키패드"
      className="grid grid-cols-3 gap-2"
    >
      {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((digit) => (
        <button
          key={digit}
          type="button"
          className={KEY}
          onClick={() => onDigit(digit)}
        >
          {digit}
        </button>
      ))}
      <button
        type="button"
        className={`${KEY} text-base text-[#52525b]`}
        onClick={onClear}
      >
        지우기
      </button>
      <button type="button" className={KEY} onClick={() => onDigit(0)}>
        0
      </button>
      <button
        type="button"
        className="h-14 rounded-xl bg-[#1d4ed8] text-lg font-bold text-white"
        onClick={onDone}
      >
        확인
      </button>
    </div>
  );
}
