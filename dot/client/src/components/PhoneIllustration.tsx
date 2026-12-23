import React, { useId } from "react";
import type { Phone } from "@/lib/phone-preview";
import { useLanguage } from "./LanguageProvider";

export function PhoneIllustration({ phone }: { phone: Phone }) {
  const { t } = useLanguage();
  const id = useId();
  const { model, light, dark, lenses } = phone;
  const radius = lenses === 3 ? 9 : 16;
  return (
    <svg role="img" aria-label={t("subscriber.store.image", { model })} viewBox="0 0 240 200" className="h-full w-full">
      <defs>
        <linearGradient id={id} x2="1" y2="1">
          <stop stopColor={light} /><stop offset="1" stopColor={dark} />
        </linearGradient>
        <clipPath id={`${id}-screen`}><rect x="113" y="23" width="76" height="158" rx={radius - 3} /></clipPath>
      </defs>
      <ellipse cx="120" cy="189" rx="81" ry="5" fill={dark} opacity=".12" />
      <g transform="rotate(-8 88 96)">
        <rect x="47" y="12" width="82" height="164" rx={radius} fill={`url(#${id})`} stroke={dark} />
        {Array.from({ length: lenses }, (_, i) => (
          <g key={i} transform={`translate(64 ${30 + 21 * i})`}>
            <circle r="9" fill="#111827" stroke={light} strokeWidth="2" />
            <circle r="5" fill="#273752" /><circle cx="-2" cy="-2" r="2" fill="white" opacity=".7" />
          </g>
        ))}
        <circle cx="81" cy="30" r="3" fill="#fff9de" />
      </g>
      <rect x="109" y="19" width="84" height="166" rx={radius} fill="#111827" stroke={dark} strokeWidth="2" />
      <g clipPath={`url(#${id}-screen)`}>
        <rect x="113" y="23" width="76" height="158" fill={`url(#${id})`} />
        <g transform={`rotate(${lenses * 70} 151 102)`}>
          <circle cx="180" cy="80" r="59" fill={`url(#${id})`} stroke={light} />
          <circle cx="117" cy="137" r="56" fill={`url(#${id})`} stroke={light} />
        </g>
      </g>
      <rect x="140" y="27" width="22" height="5" rx="3" fill="#111827" />
    </svg>
  );
}
