import { useId } from 'react';

const BAG_PATH = 'M31 21h58v59a3 3 0 0 1-3 3H34a3 3 0 0 1-3-3Z';

export function WebStoreGlyph() {
  const clipId = useId();
  return (
    <svg viewBox="31 21 58 62" aria-hidden="true">
      <defs>
        <clipPath id={clipId}>
          <path d={BAG_PATH} />
        </clipPath>
      </defs>
      <path d={BAG_PATH} fill="#E6E6E6" />
      <g clipPath={`url(#${clipId})`}>
        <path d="M60 67L85 67A25 25 0 0 0 38.35 54.5Z" fill="#DB4437" />
        <path d="M60 67L38.35 54.5A25 25 0 0 0 60 92Z" fill="#0F9D58" />
        <path d="M60 67L60 92A25 25 0 0 0 85 67Z" fill="#F4B400" />
        <circle cx="60" cy="67" r="11" fill="#FFFFFF" />
        <circle cx="60" cy="67" r="9" fill="#4285F4" />
      </g>
      <rect x="51" y="26" width="18" height="5" rx="2.5" fill="#FFFFFF" />
    </svg>
  );
}
