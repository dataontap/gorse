/** The 0 to 10 "would you recommend us" scale. */
export function ScoreButtons({ onSelect, disabled, testIdPrefix }: {
  onSelect: (score: number) => void;
  disabled?: boolean;
  testIdPrefix: string;
}) {
  return (
    <div className="grid grid-cols-6 sm:grid-cols-11 gap-1">
      {Array.from({ length: 11 }, (_, n) => (
        <button
          key={n}
          type="button"
          disabled={disabled}
          onClick={() => onSelect(n)}
          className="rounded-md border py-2 text-sm font-medium transition-colors hover:bg-accent disabled:opacity-50"
          data-testid={`${testIdPrefix}-${n}`}
        >
          {n}
        </button>
      ))}
    </div>
  );
}
