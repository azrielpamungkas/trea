import React, { useEffect, useState } from "react";
import { API_BASE } from "../../config";
import { fetchCoinGeckoCatalog } from "../../lib/coingecko";

export function TreasolLogo({ size = 46 }: { size?: number }) {
  const uid = React.useId().replace(/:/g, "");
  const whiteGradId = `whiteGrad-${uid}`;
  const grayGradId = `sideGrayGrad-${uid}`;
  const width = Math.round((size * 535) / 170);

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="40 75 535 170"
      width={width}
      height={size}
      aria-label="Treasol Logo"
    >
      <defs>
        <linearGradient id={whiteGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="52%" stopColor="#F2F2F2" />
          <stop offset="53%" stopColor="#E2E2E2" />
          <stop offset="100%" stopColor="#D4D4D4" />
        </linearGradient>

        <linearGradient id={grayGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#CCCCCC" />
          <stop offset="100%" stopColor="#9E9E9E" />
        </linearGradient>
      </defs>

      <g transform="translate(45, 90) scale(1)">
        <path d="M 35 10 H 65 V 20 H 45 V 30 H 35 V 50 H 25 V 20 H 35 Z" fill={`url(#${whiteGradId})`} />

        <path d="M 85 10 H 115 V 20 H 95 V 30 H 85 V 50 H 75 V 20 H 85 Z" fill={`url(#${whiteGradId})`} />

        <path d="M 135 10 H 155 V 20 H 165 V 30 H 175 V 70 L 125 50 V 20 H 135 Z" fill={`url(#${whiteGradId})`} />
        <path d="M 135 25 H 150 V 35 H 160 V 52 L 135 42 Z" fill="#181818" />
        <rect x="25" y="42" width="100" height="10" fill={`url(#${whiteGradId})`} />

        <path d="M 45 64 H 55 V 68 H 60 V 72 H 45 Z" fill="#FFFFFF" />
        <path d="M 95 62 H 105 V 66 H 110 V 72 H 95 Z" fill="#FFFFFF" />
        <path d="M 115 66 H 125 V 72 H 112 V 68 H 115 Z" fill="#E0E0E0" />

        <path d="M 25 76 H 60 V 86 H 35 V 122 H 40 V 127 H 110 V 122 H 115 V 86 H 90 V 76 H 125 V 137 H 25 Z" fill={`url(#${whiteGradId})`} />
        <path d="M 125 76 H 175 V 137 H 125 Z" fill={`url(#${grayGradId})`} />
        <rect x="138" y="88" width="24" height="36" fill="#181818" />

        <path d="M 62 72 H 88 V 98 H 83 V 103 H 67 V 98 H 62 Z" fill="#D8D8D8" />
        <path d="M 65 74 H 85 V 95 H 65 Z" fill="#FFFFFF" />
        <rect x="72" y="80" width="6" height="6" fill="#181818" />
        <rect x="73" y="86" width="4" height="6" fill="#181818" />

        <rect x="15" y="80" width="5" height="5" fill="#CCCCCC" />
        <rect x="180" y="65" width="5" height="5" fill="#CCCCCC" />
        <rect x="145" y="66" width="4" height="4" fill="#CCCCCC" />
      </g>

      <g transform="translate(230, 0)">
        <text
          x="21"
          y="218"
          fontFamily="'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
          fontWeight="300"
          fontSize="148"
          letterSpacing="-3"
          fill={`url(#${whiteGradId})`}
        >
          trea
        </text>
      </g>
    </svg>
  );
}

export function SearchIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M10.5 3a7.5 7.5 0 1 0 4.646 13.39l4.232 4.232a1 1 0 0 0 1.414-1.414l-4.232-4.232A7.5 7.5 0 0 0 10.5 3ZM5 10.5a5.5 5.5 0 1 1 11 0 5.5 5.5 0 0 1-11 0Z"
      />
    </svg>
  );
}

export function UserIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="12" cy="7.5" r="4" />
      <path d="M4.5 20.5a7.5 7.5 0 0 1 15 0 .5.5 0 0 1-.5.5H5a.5.5 0 0 1-.5-.5Z" />
    </svg>
  );
}

export function PlusIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M11 4a1 1 0 1 1 2 0v7h7a1 1 0 1 1 0 2h-7v7a1 1 0 1 1-2 0v-7H4a1 1 0 1 1 0-2h7V4Z" />
    </svg>
  );
}

export function ArrowUpIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12.707 4.293a1 1 0 0 0-1.414 0l-6.5 6.5a1 1 0 0 0 1.414 1.414L11 7.414V19a1 1 0 1 0 2 0V7.414l4.793 4.793a1 1 0 0 0 1.414-1.414l-6.5-6.5Z" />
    </svg>
  );
}

export function ArrowRightIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M5 12h14m-6-6 6 6-6 6" />
    </svg>
  );
}

export function FlowArrowBadge({ size = 11 }: { size?: number }) {
  return (
    <span
      className="inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border border-mint/30 bg-mint/15 text-mint"
      aria-hidden="true"
    >
      <ArrowRightIcon size={size} />
    </span>
  );
}

export function TextWithArrows({ text }: { text: string }) {
  const parts = String(text || "").split(/\s*(?:->|→)\s*/g);
  if (parts.length <= 1) return <>{text}</>;
  return (
    <>
      {parts.map((part, idx) => (
        <React.Fragment key={idx}>
          {idx > 0 && (
            <span className="mx-1 inline-flex items-center justify-center align-middle text-muted" aria-hidden="true">
              <ArrowRightIcon size={12} />
            </span>
          )}
          {part}
        </React.Fragment>
      ))}
    </>
  );
}

export function ChevronRightIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M8.793 5.293a1 1 0 0 1 1.414 0l6 6a1 1 0 0 1 0 1.414l-6 6a1 1 0 0 1-1.414-1.414L14.086 12 8.793 6.707a1 1 0 0 1 0-1.414Z" />
    </svg>
  );
}

export function ChevronLeftIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M15.207 5.293a1 1 0 0 1 0 1.414L9.914 12l5.293 5.293a1 1 0 0 1-1.414 1.414l-6-6a1 1 0 0 1 0-1.414l6-6a1 1 0 0 1 1.414 0Z" />
    </svg>
  );
}

export function ChevronDownIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M5.293 8.293a1 1 0 0 1 1.414 0L12 13.586l5.293-5.293a1 1 0 1 1 1.414 1.414l-6 6a1 1 0 0 1-1.414 0l-6-6a1 1 0 0 1 0-1.414Z" />
    </svg>
  );
}

export function MoreHorizontalIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="12" cy="12" r="2" />
      <circle cx="19" cy="12" r="2" />
      <circle cx="5" cy="12" r="2" />
    </svg>
  );
}

export function ArchiveIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M4 3.5A1.5 1.5 0 0 0 2.5 5v2A1.5 1.5 0 0 0 4 8.5h16A1.5 1.5 0 0 0 21.5 7V5A1.5 1.5 0 0 0 20 3.5H4Z" />
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M3.5 10h17v8.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V10Zm6 2.5a1 1 0 0 0 0 2h5a1 1 0 1 0 0-2h-5Z"
      />
    </svg>
  );
}

export function ShieldIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 2.25 4.2 5.4a1 1 0 0 0-.625.927v5.36c0 5.04 3.413 9.48 8.215 10.695a.85.85 0 0 0 .42 0c4.802-1.215 8.215-5.655 8.215-10.695v-5.36a1 1 0 0 0-.625-.927L12 2.25Z" />
    </svg>
  );
}

export function BellIcon({ size = 17 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 2.25a6.75 6.75 0 0 0-6.75 6.75v4.364l-1.56 2.34A1.25 1.25 0 0 0 4.73 17.6h14.54a1.25 1.25 0 0 0 1.04-1.896l-1.56-2.34V9A6.75 6.75 0 0 0 12 2.25Z" />
      <path d="M9.35 19.1a2.75 2.75 0 0 0 5.3 0h-5.3Z" />
    </svg>
  );
}

export function SparklesIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 2.5 14.3 9.2 21 11.5 14.3 13.8 12 20.5 9.7 13.8 3 11.5 9.7 9.2 12 2.5Z" />
      <path d="M19 3.5 19.7 5.5 21.7 6.2 19.7 6.9 19 8.9 18.3 6.9 16.3 6.2 18.3 5.5 19 3.5Z" />
    </svg>
  );
}

export function PlayIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <polygon points="6 3 20 12 6 21 6 3" />
    </svg>
  );
}

export function SortIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 3.5 16.5 9h-9L12 3.5ZM12 20.5 7.5 15h9L12 20.5Z" />
    </svg>
  );
}

export function CloseIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M6.293 6.293a1 1 0 0 1 1.414 0L12 10.586l4.293-4.293a1 1 0 1 1 1.414 1.414L13.414 12l4.293 4.293a1 1 0 0 1-1.414 1.414L12 13.414l-4.293 4.293a1 1 0 0 1-1.414-1.414L10.586 12 6.293 7.707a1 1 0 0 1 0-1.414Z" />
    </svg>
  );
}

export function RefreshIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 4a8 8 0 0 0-7.746 6h2.09A6 6 0 0 1 17.6 8.6L15 11h6V5l-2.06 2.06A7.96 7.96 0 0 0 12 4Zm7.746 10h-2.09A6 6 0 0 1 6.4 15.4L9 13H3v6l2.06-2.06A7.997 7.997 0 0 0 19.746 14Z" />
    </svg>
  );
}

export function ExternalLinkIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M14 3a1 1 0 1 0 0 2h3.586l-7.293 7.293a1 1 0 0 0 1.414 1.414L19 6.414V10a1 1 0 1 0 2 0V4a1 1 0 0 0-1-1h-6Z" />
      <path d="M5 5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5a1 1 0 1 0-2 0v5H5V7h5a1 1 0 1 0 0-2H5Z" />
    </svg>
  );
}

export function CopyIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M9 2a2 2 0 0 0-2 2v1h2V4h9v11h-1v2h1a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H9Z" />
      <rect x="4" y="7" width="11" height="14" rx="2" />
    </svg>
  );
}

export function CheckIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M9.5 18.207 3.793 12.5a1 1 0 0 1 1.414-1.414L9.5 15.379l9.293-9.293a1 1 0 0 1 1.414 1.414L9.5 18.207Z" />
    </svg>
  );
}

export function SwapArrowsIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M16.5 3.5 21 7l-4.5 3.5V8H4V6h12.5V3.5ZM7.5 13.5 3 17l4.5 3.5V18H20v-2H7.5v-2.5Z" />
    </svg>
  );
}

export function MenuIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="3" y="5" width="18" height="2.4" rx="1.2" />
      <rect x="3" y="10.8" width="18" height="2.4" rx="1.2" />
      <rect x="3" y="16.6" width="18" height="2.4" rx="1.2" />
    </svg>
  );
}

export function GoogleIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09Z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23Z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62Z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53Z"
      />
    </svg>
  );
}

export function MailIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M3.75 5.25A2.25 2.25 0 0 0 1.5 7.5v9A2.25 2.25 0 0 0 3.75 18.75h16.5A2.25 2.25 0 0 0 22.5 16.5v-9a2.25 2.25 0 0 0-2.25-2.25H3.75Zm0 1.5h16.5a.75.75 0 0 1 .486.178L12 13.025 3.264 6.928a.75.75 0 0 1 .486-.178Zm-.75 1.88 8.571 5.975a.75.75 0 0 0 .858 0L21 8.63V16.5a.75.75 0 0 1-.75.75H3.75A.75.75 0 0 1 3 16.5V8.63Z" />
    </svg>
  );
}

export function LogOutIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M10 3a1 1 0 0 1 1 1v2a1 1 0 1 1-2 0V5H5v14h4v-1a1 1 0 1 1 2 0v2a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5Zm5.293 4.293a1 1 0 0 1 1.414 0l4 4a1 1 0 0 1 0 1.414l-4 4a1 1 0 0 1-1.414-1.414L17.586 13H9a1 1 0 1 1 0-2h8.586l-2.293-2.293a1 1 0 0 1 0-1.414Z" />
    </svg>
  );
}

export function SendIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M21.426 2.574a1.5 1.5 0 0 0-1.564-.353l-16.5 6a1.5 1.5 0 0 0-.11 2.774l6.23 2.769 2.77 6.23a1.5 1.5 0 0 0 2.773-.11l6-16.5a1.5 1.5 0 0 0-.353-1.564l-.246-.246Zm-4.63 3.214-6.93 6.93-3.79-1.685 10.72-5.245Zm1.416 1.416-5.245 10.72-1.685-3.79 6.93-6.93Z" />
    </svg>
  );
}

export function WalletIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M4.5 4.5A2.5 2.5 0 0 0 2 7v10a2.5 2.5 0 0 0 2.5 2.5h15A2.5 2.5 0 0 0 22 17v-2.25a1.75 1.75 0 0 0-1.75-1.75H16a1.5 1.5 0 0 1 0-3h4.25A1.75 1.75 0 0 0 22 8.25V7a2.5 2.5 0 0 0-2.5-2.5h-15Zm13.25 6.75a1 1 0 1 0 0 2h2.75a1 1 0 1 0 0-2h-2.75Z" />
    </svg>
  );
}

export function DepositIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 3a1 1 0 0 1 1 1v9.586l2.793-2.793a1 1 0 1 1 1.414 1.414l-4.5 4.5a1 1 0 0 1-1.414 0l-4.5-4.5a1 1 0 0 1 1.414-1.414L11 13.586V4a1 1 0 0 1 1-1Z" />
      <path d="M4 16a1 1 0 0 1 1 1v2h14v-2a1 1 0 1 1 2 0v2.5A1.5 1.5 0 0 1 19.5 21h-15A1.5 1.5 0 0 1 3 19.5V17a1 1 0 0 1 1-1Z" />
    </svg>
  );
}

export function InfoIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M12 2.25a9.75 9.75 0 1 0 0 19.5 9.75 9.75 0 0 0 0-19.5Zm0 5.5a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2Zm-1 4.25a1 1 0 0 1 1-1h.25a1 1 0 0 1 1 1v4.25h.5a.75.75 0 0 1 0 1.5h-3a.75.75 0 0 1 0-1.5H11V12Z"
      />
    </svg>
  );
}

export function EditIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}

export function TrashIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 6h18" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    </svg>
  );
}

export function CheckCircleIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9.5" />
      <path d="m8.5 12.2 2.3 2.3 4.7-4.8" />
    </svg>
  );
}

export function XCircleIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9.5" />
      <path d="m15 9-6 6" />
      <path d="m9 9 6 6" />
    </svg>
  );
}

export function ClockIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9.5" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

export function BoltIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M13.5 2.25a.75.75 0 0 0-1.36-.43l-7.5 10.5A.75.75 0 0 0 5.25 13.5h5.25l-1.44 8.07a.75.75 0 0 0 1.34.58l8.25-11.25A.75.75 0 0 0 18.05 9.75h-5.05l.5-7.5Z" />
    </svg>
  );
}

export function SolanaMark({ size = 16 }: { size?: number }) {
  return (
    <img
      src="/solana.png"
      alt="Solana"
      width={size}
      height={size}
      className="block rounded-full object-cover"
    />
  );
}

const DEXSCREENER_ICON_MAP: Record<string, string> = {
  dray: "https://cdn.dexscreener.com/cms/images/654ec0cee3ecf3fd5d55c56302d82300ee114ee1ff91e52897798b486993f6c8?width=128&height=128&quality=95&format=auto",
  ray: "https://cdn.dexscreener.com/cms/images/654ec0cee3ecf3fd5d55c56302d82300ee114ee1ff91e52897798b486993f6c8?width=128&height=128&quality=95&format=auto",
  jup: "https://cdn.dexscreener.com/cms/images/4afaadf0f388adf44bd3a33cedfc601938f74ab7ede6d78e4063777bb0f64780?width=128&height=128&quality=95&format=auto",
  bonk: "https://cdn.dexscreener.com/cms/images/ba03c0370670d176dc33bbd212eb023337a460ad7edfa053ca96ae22f31c3dcf?width=128&height=128&quality=95&format=auto",
  kbonk: "https://cdn.dexscreener.com/cms/images/ba03c0370670d176dc33bbd212eb023337a460ad7edfa053ca96ae22f31c3dcf?width=128&height=128&quality=95&format=auto",
  pepe: "https://cdn.dexscreener.com/cms/images/ae001139fa1fcd24f8421d82caf72d8e06fabafab33b089c5d2e6d18039354e7?width=128&height=128&quality=95&format=auto",
  kpepe: "https://cdn.dexscreener.com/cms/images/ae001139fa1fcd24f8421d82caf72d8e06fabafab33b089c5d2e6d18039354e7?width=128&height=128&quality=95&format=auto",
  shib: "https://cdn.dexscreener.com/cms/images/9db0d992a85773364aeb6212840e5316f20f888e5b2271c6424090c9474d8dc8?width=128&height=128&quality=95&format=auto",
  kshib: "https://cdn.dexscreener.com/cms/images/9db0d992a85773364aeb6212840e5316f20f888e5b2271c6424090c9474d8dc8?width=128&height=128&quality=95&format=auto",
  pengu: "https://cdn.dexscreener.com/cms/images/9d5188f603b49ab02f7a75e5d2c2959ec2947c98181501fb11688672e9394efd?width=128&height=128&quality=95&format=auto",
  trump: "https://cdn.dexscreener.com/cms/images/85a2613c51c8ded8e51b1b3910487ab66691cb60fecec7d0905481a603bba899?width=128&height=128&quality=95&format=auto",
  link: "https://cdn.dexscreener.com/cms/images/af53a807c8fe1e69d36f70c5f5bc14bbdeaae67df61a343733fccdf5b8a78b33?width=128&height=128&quality=95&format=auto",
  ena: "https://cdn.dexscreener.com/cms/images/0557c42577095f2f922ae1a1ba0b50a3ed07cb4dfdd3d2c45abb360d4f30523e?width=128&height=128&quality=95&format=auto",
  pippin: "https://cdn.dexscreener.com/cms/images/d237de55618e54fd7d66593ff2adf3ad8c092398f9049a31f1dcb1b23ad1dff8?width=128&height=128&quality=95&format=auto",
  fartcoin: "https://cdn.dexscreener.com/cms/images/_PCiYiAeCAtyCv4l?width=128&height=128&quality=95&format=auto",
  zora: "https://cdn.dexscreener.com/cms/images/67a3d89a3c3a6696345558d34e8e72e4f7226d82b300dd226c98c30126123e8d?width=128&height=128&quality=95&format=auto",
  prove: "https://cdn.dexscreener.com/cms/images/e1c4621964fa9cd24cc32c232d12564279af9acc061310368da2e6597c9b6bc7?width=128&height=128&quality=95&format=auto",
  wld: "https://cdn.dexscreener.com/cms/images/ef98025f53486ef2022ffb19c5da9225ad28931344b4549a6265dfc22fd74d76?width=128&height=128&quality=95&format=auto",
  wlfi: "https://cdn.dexscreener.com/cms/images/25b7206903f26b9c4ba9a53c6e9d38ba56f32241f78bd0e1c6c35b81ed3df7ed?width=128&height=128&quality=95&format=auto",
  aster: "https://cdn.dexscreener.com/cms/images/83cfe9ab69ba042d1a04f664beebde3c366b2d015b39a53ff77fcb69d0a8d7e6?width=128&height=128&quality=95&format=auto",
  linea: "https://cdn.dexscreener.com/cms/images/c07b0ccfa65cc7fb2e85de693d896dd585d4a8e0cb3c78acdf0c149e3eaa2027?width=128&height=128&quality=95&format=auto",
  pump: "https://cdn.dexscreener.com/cms/images/a0d07b12d0c34be414b8ac98a827ff862cfd684554c8da4c63fa647eef0af501?width=128&height=128&quality=95&format=auto",
  zro: "https://cdn.dexscreener.com/cms/images/dCYbpM8trK0djNDB?width=128&height=128&quality=95&format=auto",
  ton: "https://cdn.dexscreener.com/cms/images/RWgfGtgEs9wCoccI?width=128&height=128&quality=95&format=auto",
  near: "https://cdn.dexscreener.com/cms/images/db0f53c4510ad30cf597fdb66e9c49eece982056f55f1dac903008441b9f632c?width=128&height=128&quality=95&format=auto",
  doge: "https://cdn.dexscreener.com/cms/images/7e6ad02f9c5b59bf37b2f5adeead77e451f6d8c59157afd006a0ec7da3469da6?width=128&height=128&quality=95&format=auto",
  wif: "https://cdn.dexscreener.com/cms/images/BrwiDl5zmhE4WXZ7?width=128&height=128&quality=95&format=auto",
  aave: "https://cdn.dexscreener.com/cms/images/https%3A%2F%2Fcoin-images.coingecko.com%2Fcoins%2Fimages%2F12645%2Flarge%2Faave-token-round.png%3F1720472354?width=128&height=128&quality=95&format=auto",
  crv: "https://cdn.dexscreener.com/cms/images/https%3A%2F%2Fcoin-images.coingecko.com%2Fcoins%2Fimages%2F12124%2Flarge%2FCurve.png%3F1696511967?width=128&height=128&quality=95&format=auto",
  bnb: "https://cdn.dexscreener.com/cms/images/xyC4QGUNOR7jS-vu?width=128&height=128&quality=95&format=auto",
  ltc: "https://cdn.dexscreener.com/cms/images/d15NmwfuwA_RyDlg?width=128&height=128&quality=95&format=auto",
  bch: "https://cdn.dexscreener.com/cms/images/45939bd8fb457edf9e4dd46f3e8130f30fc0b24bce7321a2a3bba7596973ebea?width=128&height=128&quality=95&format=auto",
  zec: "https://cdn.dexscreener.com/cms/images/vXulSFWnqMXGcPiU?width=128&height=128&quality=95&format=auto",
};

const dynamicLogoCache = new Map<string, string | null>();
const dynamicLogoInFlight = new Map<string, Promise<string | null>>();

const STOCK_SYMBOL_ALIAS_TO_CG_ID: Record<string, string> = {
  nvda: "nvidia-xstock",
  nvidia: "nvidia-xstock",
  tsla: "tesla-xstock",
  tesla: "tesla-xstock",
  aapl: "apple-xstock",
  apple: "apple-xstock",
  goog: "alphabet-xstock",
  googl: "alphabet-xstock",
  google: "alphabet-xstock",
  msft: "microsoft-xstock",
  amzn: "amazon-xstock",
  meta: "meta-xstock",
  coin: "coinbase-xstock",
  mstr: "microstrategy-xstock",
  spy: "sp500-xstock",
};

function fetchDynamicTokenLogo(key: string): Promise<string | null> {
  if (dynamicLogoCache.has(key)) {
    return Promise.resolve(dynamicLogoCache.get(key) ?? null);
  }
  const existing = dynamicLogoInFlight.get(key);
  if (existing) return existing;

  const promise = (async () => {
    try {
      const catalog = await fetchCoinGeckoCatalog();
      const aliasCgId = STOCK_SYMBOL_ALIAS_TO_CG_ID[key];
      const match = catalog.find((item) => {
        const sym = item.symbol.toLowerCase();
        const id = item.id.toLowerCase();
        return (
          sym === key ||
          sym === `${key}x` ||
          sym === `${key}lx` ||
          (aliasCgId && id === aliasCgId)
        );
      });
      if (match?.image) {
        dynamicLogoCache.set(key, match.image);
        return match.image;
      }
    } catch {
      // fall through to backend token-logo lookup
    }

    try {
      const r = await fetch(`${API_BASE}/market/token-logo/${encodeURIComponent(key)}`);
      const json = r.ok ? await r.json() : null;
      const url = typeof json?.logoUrl === "string" ? json.logoUrl : null;
      dynamicLogoCache.set(key, url);
      return url;
    } catch {
      dynamicLogoCache.set(key, null);
      return null;
    }
  })().finally(() => {
    dynamicLogoInFlight.delete(key);
  });

  dynamicLogoInFlight.set(key, promise);
  return promise;
}

function DynamicDexScreenerBadge({ symbol }: { symbol: string }) {
  const key = symbol.toLowerCase();
  const mappedUrl = DEXSCREENER_ICON_MAP[key];
  const [logoUrl, setLogoUrl] = useState<string | null>(() => {
    if (mappedUrl) return mappedUrl;
    return dynamicLogoCache.get(key) ?? null;
  });
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
    if (mappedUrl) {
      setLogoUrl(mappedUrl);
      return;
    }
    if (dynamicLogoCache.has(key)) {
      setLogoUrl(dynamicLogoCache.get(key) ?? null);
      return;
    }
    let mounted = true;
    fetchDynamicTokenLogo(key).then((url) => {
      if (mounted && url) setLogoUrl(url);
    });
    return () => {
      mounted = false;
    };
  }, [key, mappedUrl]);

  if (logoUrl && !imgFailed) {
    return (
      <img
        src={logoUrl}
        alt={symbol.toUpperCase()}
        loading="lazy"
        onError={() => setImgFailed(true)}
        className="block h-full w-full rounded-full object-cover"
      />
    );
  }

  return (
    <div className="flex h-full w-full items-center justify-center bg-[#374151] text-[11px] font-bold text-white">
      {symbol.slice(0, 2).toUpperCase()}
    </div>
  );
}

/* Vector & Public Token Badges */
function TokenBadgeInner({ symbol }: { symbol: string }) {
  switch (symbol.toLowerCase()) {
    case "btc":
      return (
        <img
          src="/bitcoin.png"
          alt={symbol.toUpperCase()}
          className="block h-full w-full object-cover"
        />
      );
    case "sol":
      return (
        <img
          src="/solana.png"
          alt={symbol.toUpperCase()}
          className="block h-full w-full object-cover"
        />
      );
    case "usdc":
    case "dusdc":
      return (
        <img
          src="/usdc.webp"
          alt={symbol.toUpperCase()}
          className="block h-full w-full object-cover"
        />
      );
    case "eth":
      return (
        <svg className="h-full w-full" viewBox="0 0 32 32" aria-label="Ethereum">
          <rect width="32" height="32" rx="16" fill="#627EEA" />
          <path d="M16.498 4v8.87l7.497 3.35L16.498 4z" fill="#fff" fillOpacity="0.602" />
          <path d="M16.498 4L9 16.22l7.498-3.35V4z" fill="#fff" />
          <path d="M16.498 21.968v6.027L24 17.616l-7.502 4.352z" fill="#fff" fillOpacity="0.602" />
          <path d="M16.498 27.995v-6.028L9 17.616l7.498 10.379z" fill="#fff" />
          <path d="M16.498 20.573l7.497-4.353-7.497-3.348v7.701z" fill="#fff" fillOpacity="0.2" />
          <path d="M9 16.22l7.498 4.353v-7.701L9 16.22z" fill="#fff" fillOpacity="0.602" />
        </svg>
      );
    case "usdp":
    case "usdt":
      return (
        <svg className="h-full w-full" viewBox="0 0 32 32" aria-label={symbol.toUpperCase()}>
          <rect width="32" height="32" rx="16" fill="#26A17B" />
          <path
            d="M17.922 17.383v-.002c-.11.008-.677.042-1.942.042-1.01 0-1.721-.03-1.971-.042v.003c-3.888-.171-6.79-.848-6.79-1.658 0-.809 2.902-1.486 6.79-1.66v2.644c.254.018.982.061 1.988.061 1.207 0 1.812-.05 1.925-.06v-2.643c3.88.173 6.775.85 6.775 1.658 0 .81-2.895 1.485-6.775 1.657m0-3.59v-2.366h5.414V7.819H8.595v3.608h5.414v2.365c-4.4.202-7.709 1.074-7.709 2.118 0 1.044 3.309 1.915 7.709 2.118v7.582h3.913v-7.584c4.393-.202 7.694-1.073 7.694-2.116 0-1.043-3.301-1.914-7.694-2.117"
            fill="#fff"
          />
        </svg>
      );
    case "event":
      return (
        <div className="flex h-full w-full items-center justify-center bg-[#1e2433] text-[#14f195]">
          <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="12" cy="12" r="9" />
            <path d="M3 12h18M12 3a14 14 0 0 1 3.5 9A14 14 0 0 1 12 21a14 14 0 0 1-3.5-9A14 14 0 0 1 12 3z" />
          </svg>
        </div>
      );
    case "pacifica":
      return (
        <div className="flex h-full w-full items-center justify-center bg-[#06b6d4] text-[11px] font-extrabold text-black">
          P
        </div>
      );
    default:
      return <DynamicDexScreenerBadge symbol={symbol} />;
  }
}

export function TokenBadge({ symbol, size = 24 }: { symbol: string; size?: number }) {
  return (
    <span
      style={{ width: size, height: size }}
      className="inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full"
    >
      <TokenBadgeInner symbol={symbol} />
    </span>
  );
}
