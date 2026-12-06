import { PLATFORM_NAME, type Platform } from "@/lib/scout/source-icon";

/** A 20px badge for where a document came from: brand colour and a simple white mark. Drawn here, no image files. */
const W = "#fff";
const MARK: Record<Platform, { bg: string; mark: React.ReactNode }> = {
  youtube: { bg: "#ff0000", mark: <path d="M8 6.5v7l6-3.5z" fill={W} /> },
  discord: { bg: "#5865f2", mark: <><rect x="4" y="6" width="12" height="8.5" rx="4" fill={W} /><circle cx="8" cy="10.3" r="1.3" fill="#5865f2" /><circle cx="12" cy="10.3" r="1.3" fill="#5865f2" /></> },
  reddit: { bg: "#ff4500", mark: <><ellipse cx="10" cy="11.8" rx="5.6" ry="4" fill={W} /><circle cx="7.9" cy="11.3" r="1" fill="#ff4500" /><circle cx="12.1" cy="11.3" r="1" fill="#ff4500" /><path d="M10 7.8l.9-3.2 2.4.6" stroke={W} strokeWidth="1" fill="none" /><circle cx="13.7" cy="5.3" r="1.1" fill={W} /></> },
  x: { bg: "#000", mark: <path d="M5.5 5.5l9 9M14.5 5.5l-9 9" stroke={W} strokeWidth="1.8" strokeLinecap="round" /> },
  stocktwits: { bg: "#2b3a55", mark: <text x="10" y="13.6" textAnchor="middle" fontSize="8.5" fontWeight="700" fill={W}>St</text> },
  telegram: { bg: "#229ed9", mark: <path d="M4 10l12-5-2.6 10.5-3.4-3.3-2 1.9-.3-3z" fill={W} /> },
  substack: { bg: "#ff6719", mark: <><path d="M5.5 6h9M5.5 8.6h9" stroke={W} strokeWidth="1.4" /><path d="M5.5 11v4.2l4.5-2.4 4.5 2.4V11z" fill={W} /></> },
  podcast: { bg: "#8e44ad", mark: <><rect x="8.2" y="4.5" width="3.6" height="7" rx="1.8" fill={W} /><path d="M6 10a4 4 0 008 0M10 14v2" stroke={W} strokeWidth="1.2" fill="none" /></> },
  tiktok: { bg: "#111", mark: <text x="10" y="13.6" textAnchor="middle" fontSize="8.5" fontWeight="700" fill={W}>Tk</text> },
  polymarket: { bg: "#2e5cff", mark: <text x="10" y="14" textAnchor="middle" fontSize="10" fontWeight="700" fill={W}>P</text> },
  news: { bg: "#475569", mark: <><rect x="4.5" y="5.5" width="11" height="9" rx="1" fill="none" stroke={W} strokeWidth="1.2" /><path d="M6.5 8h7M6.5 10.2h7M6.5 12.4h4" stroke={W} strokeWidth="1.1" /></> },
  press_release: { bg: "#0f766e", mark: <text x="10" y="13.6" textAnchor="middle" fontSize="8.5" fontWeight="700" fill={W}>PR</text> },
  filing: { bg: "#1e3a8a", mark: <text x="10" y="13.4" textAnchor="middle" fontSize="7.5" fontWeight="700" fill={W}>SEC</text> },
  website: { bg: "#0369a1", mark: <><circle cx="10" cy="10" r="5.2" fill="none" stroke={W} strokeWidth="1.2" /><path d="M4.8 10h10.4M10 4.8c-2.6 3-2.6 7.4 0 10.4M10 4.8c2.6 3 2.6 7.4 0 10.4" stroke={W} strokeWidth="1" fill="none" /></> },
  pasted: { bg: "#64748b", mark: <><rect x="6" y="5.5" width="8" height="10" rx="1" fill="none" stroke={W} strokeWidth="1.2" /><rect x="8" y="4" width="4" height="2.6" rx=".8" fill={W} /></> },
  other: { bg: "#94a3b8", mark: <circle cx="10" cy="10" r="2" fill={W} /> },
};

export default function SourceIcon({ platform }: { platform: Platform }) {
  const m = MARK[platform];
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" role="img" aria-label={PLATFORM_NAME[platform]} style={{ verticalAlign: "middle", flex: "none" }}>
      <title>{PLATFORM_NAME[platform]}</title>
      <rect x=".5" y=".5" width="19" height="19" rx="5" fill={m.bg} stroke="rgba(255,255,255,.22)" />
      {m.mark}
    </svg>
  );
}
