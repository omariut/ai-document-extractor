import type { ExtractionStatus } from "@extractor/contracts";
import type { ReactNode } from "react";

/** Minimal inline stroke icons (no icon dependency). */
const ICONS = {
  file: (
    <>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5M9 13h6M9 17h6" />
    </>
  ),
  upload: <path d="M12 15V4m0 0L7.5 8.5M12 4l4.5 4.5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  alert: (
    <>
      <path d="M10.3 4.2L2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0z" />
      <path d="M12 9.5v4M12 17h.01" />
    </>
  ),
  retry: <path d="M4 12a8 8 0 1 0 2.3-5.7M4 4v4h4" />,
  arrow: <path d="M5 12h14m0 0l-5-5m5 5l-5 5" />,
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-3.5-3.5" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 8v4l2.5 2.5" />
    </>
  ),
  back: <path d="M19 12H5m0 0l6-6m-6 6l6 6" />,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICONS[name]}
    </svg>
  );
}

const STATUS: Record<ExtractionStatus, { label: string; icon?: IconName }> = {
  queued: { label: "Queued", icon: "clock" },
  extracting: { label: "Extracting" },
  extracted: { label: "Extracted", icon: "check" },
  failed: { label: "Failed", icon: "alert" },
  superseded: { label: "Superseded" },
};

export function StatusBadge({ status }: { status: ExtractionStatus }) {
  const { label, icon } = STATUS[status];
  return (
    <span className={`badge badge-${status}`}>
      {status === "extracting" ? <span className="spinner" aria-hidden="true" /> : icon && <Icon name={icon} size={14} />}
      {label}
    </span>
  );
}

export function ErrorText({ error }: { error: Error }) {
  return (
    <p className="error" role="alert">
      {error.message}
    </p>
  );
}
