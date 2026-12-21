import { useLanguage } from "@/components/LanguageProvider";

/** Dot order within one side, counted outwards from the words (1 = nearest). */
const LEADING = [3, 2, 1] as const;
const TRAILING = [1, 2, 3] as const;

function Dots({ order }: { order: readonly number[] }) {
  return (
    <>
      {order.map((n) => (
        <span key={n} className={`connecting-dot connecting-dot-${n}`}>
          .
        </span>
      ))}
    </>
  );
}

/**
 * The single sign-in transition headline: `...private network connecting...`.
 * The dots appear outwards from the words in a loop, mirrored on both sides.
 * Hidden dots keep their space (opacity only), so the words never move. Under
 * reduced motion the dots are static and all visible. Assistive technology
 * gets the phrase once as plain text; the animated copy is hidden from it.
 */
export function ConnectingHeadline({ className = "" }: { className?: string }) {
  const { t } = useLanguage();
  const phrase = t("auth.connecting");
  const words = phrase.split(/\s+/).filter(Boolean);
  const first = words[0] ?? "";
  const last = words.length > 1 ? words[words.length - 1] : "";
  const middle = words.slice(1, -1).join(" ");

  return (
    <span className={`lowercase ${className}`} data-testid="auth-connecting-headline">
      <span className="sr-only">{phrase}</span>
      <span aria-hidden="true">
        {/* Each dot group stays on the same line as the word it touches. */}
        <span className="whitespace-nowrap">
          <Dots order={LEADING} />
          {first}
          {!last && <Dots order={TRAILING} />}
        </span>
        {middle && ` ${middle}`}
        {last && (
          <>
            {" "}
            <span className="whitespace-nowrap">
              {last}
              <Dots order={TRAILING} />
            </span>
          </>
        )}
      </span>
    </span>
  );
}
