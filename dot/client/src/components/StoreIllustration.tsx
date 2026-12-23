import React, { useId } from 'react';
import type { Example } from '@/lib/store-preview';

export function StoreIllustration({ item, name }: { item: Example; name: string }) {
  const id = useId();
  const { light, dark } = item;
  const paint = `url(#${id})`;
  const travel = item.id === 'travel';
  const ink = '#172033';
  return (
    <svg role="img" aria-label={name} viewBox="0 0 240 200" className="h-full w-full">
      <defs>
        <linearGradient id={id} x2="1" y2="1">
          <stop stopColor={light} /><stop offset="1" stopColor={dark} />
        </linearGradient>
      </defs>
      <ellipse cx="120" cy="189" rx="81" ry="5" fill={dark} opacity=".12" />
      {item.id === 'headphones' && <g transform="rotate(-12 120 100)">
        <path d="M47 127V95a73 73 0 0 1 146 0v32" fill="none" stroke={ink} strokeWidth="14" />
        <path d="M47 102V95a73 73 0 0 1 146 0v7" fill="none" stroke={paint} strokeWidth="19" />
        {[1,-1].map(side => <g key={side} transform={`translate(120 130) scale(${side} 1) rotate(14)`}>
          <rect x="-88" y="-33" width="42" height="66" rx="20" fill={paint} stroke={dark} />
          <rect x="-64" y="-39" width="26" height="78" rx="13" fill={ink} stroke={light} />
          <path d="M-79 0v13" stroke="white" strokeLinecap="round" strokeWidth="3" />
        </g>)}
      </g>}
      {item.id === 'vpn' && <g>
        <circle cx="120" cy="95" r="82" fill={light} opacity=".35" />
        <g fill="none" stroke={dark} opacity=".55">
          <ellipse cx="120" cy="95" rx="46" ry="82" /><ellipse cx="120" cy="95" rx="82" ry="32" />
          <path d="M38 95h164M120 13v164" />
        </g>
        <path d="M120 32L184 58V97Q184 151 120 180Q56 151 56 97V58Z" fill={paint} stroke={dark} />
        <path d="M102 99V85a18 18 0 0 1 36 0v14" fill="none" stroke="white" strokeWidth="8" />
        <rect x="90" y="94" width="60" height="44" rx="9" fill="white" />
        <path d="M120 111v10" stroke={dark} strokeWidth="8" strokeLinecap="round" />
      </g>}
      {(travel || item.id === 'wall') && <g transform="rotate(-14 120 100)">
        {(travel ? [78,115,152] : [94,136]).map(x => <rect key={x} x={x} y={x === 115 ? 10 : 24} width="11" height="53" rx="4" fill="#94a3b8" stroke={ink} />)}
        <rect x="51" y="61" width="138" height="111" rx="22" fill={paint} stroke={dark} />
        <rect x="51" y="61" width="110" height="111" rx="22" fill="white" opacity=".74" />
        <path d="M112 73L89 103H104L99 122L124 91H109Z" fill={dark} />
        {(travel ? [68,109] : [89]).map(x => <rect key={x} x={x} y="138" width="34" height="12" rx="6" fill={ink} stroke={light} strokeWidth="2" />)}
      </g>}
      {item.id === 'controller' && <g transform="rotate(-9 120 100)">
        <rect x="36" y="55" width="168" height="90" rx="13" fill={ink} />
        <rect x="47" y="61" width="146" height="78" rx="7" fill={paint} />
        <circle cx="139" cy="86" r="13" fill="#fde68a" />
        <path d="M55 130L99 85L130 118L158 99L192 139H55Z" fill={dark} />
        {[20,176].map(x => <rect key={x} x={x} y="47" width="44" height="111" rx="19" fill={paint} stroke={dark} />)}
        <path d="M31 79h22M42 68v22" stroke={ink} strokeWidth="8" />
        {[42,198].map(x => <circle key={x} cx={x} cy="123" r="13" fill={ink} stroke={light} strokeWidth="3" />)}
        {['#fde68a','#7dd3fc','#6ee7b7',ink].map((color,i) => <circle key={color} cx="198" cy="68" r="5" fill={color} transform={`rotate(${90*i} 198 79)`} />)}
      </g>}
      {item.id === 'screen' && <g>
        <g transform="rotate(-10 105 100)">
          <rect x="62" y="17" width="88" height="162" rx="14" fill={paint} stroke={ink} strokeWidth="6" />
          <rect x="94" y="24" width="24" height="5" rx="3" fill={ink} />
          <path d="M62 45l25 23-8 10 29 31M87 68l16-8 16 4M79 78l-17 9" stroke="white" strokeWidth="2" fill="none" />
        </g>
        <path d="M160 79l45 19v21q0 40-45 62-45-22-45-62V98Z" fill={dark} stroke={light} strokeWidth="3" />
        <path d="M138 126l16 16 28-33" stroke="white" strokeWidth="8" fill="none" strokeLinecap="round" />
      </g>}
    </svg>
  );
}
