import type { SVGProps } from "react";

/**
 * A small, responsive wireframe globe for the Dot homepage orbit.
 * Uses currentColor so it picks up the orbit core's lime foreground.
 */
export function WebsiteGlobe(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 120 120"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      preserveAspectRatio="xMidYMid meet"
      {...props}
    >
      <circle cx="60" cy="60" r="43" stroke="currentColor" strokeWidth="1.8" />
      {/* Longitudes */}
      <ellipse
        cx="60"
        cy="60"
        rx="19"
        ry="43"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <ellipse
        cx="60"
        cy="60"
        rx="36"
        ry="43"
        stroke="currentColor"
        strokeWidth="1.35"
        opacity=".78"
      />
      {/* Latitudes */}
      <ellipse
        cx="60"
        cy="60"
        rx="43"
        ry="14"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <ellipse
        cx="60"
        cy="60"
        rx="43"
        ry="29"
        stroke="currentColor"
        strokeWidth="1.35"
        opacity=".78"
      />
      <path
        d="M18 60h84M24 39h72M24 81h72"
        stroke="currentColor"
        strokeWidth="1.1"
        opacity=".62"
      />
    </svg>
  );
}
