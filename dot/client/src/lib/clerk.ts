// Canonical Replit-managed Clerk client wiring. The key/proxy/basePath
// constants are copied from the managed setup reference verbatim: the same
// build runs in development (empty proxy URL, direct Frontend API) and in
// production (proxy URL auto-populated by the platform). Do not add
// PROD/NODE_ENV gates here.
import { publishableKeyFromHost } from "@clerk/react/internal";
import { dark } from "@clerk/themes";

// REQUIRED — copy verbatim. Resolves the key from window.location.hostname so the
// same build serves multiple Clerk custom domains. Do not inline the env var, leave
// publishableKey undefined, or replace publishableKeyFromHost with anything else.
export const clerkPubKey = publishableKeyFromHost(
  window.location.hostname,
  import.meta.env.VITE_CLERK_PUBLISHABLE_KEY,
);

// REQUIRED — copy verbatim. Empty in dev (Clerk hits dev FAPI directly), auto-set
// in prod. Do NOT gate on import.meta.env.PROD / NODE_ENV — the empty dev value
// is intentional, and any branching breaks the prod proxy.
export const clerkProxyUrl = import.meta.env.VITE_CLERK_PROXY_URL;

export const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

// Clerk passes full paths to routerPush/routerReplace, but wouter's
// setLocation prepends the base — strip it to avoid doubling.
export function stripBase(path: string): string {
  return basePath && path.startsWith(basePath)
    ? path.slice(basePath.length) || "/"
    : path;
}

if (!clerkPubKey) {
  throw new Error("Missing VITE_CLERK_PUBLISHABLE_KEY in .env file");
}

export const SIGN_IN_PATH = `${basePath}/sign-in`;
export const SIGN_UP_PATH = `${basePath}/sign-up`;

// Site palette (client/src/index.css) expressed as Clerk appearance variables.
// Tailwind 3 project: themes are imported objects, no cssLayerName, and the
// `elements` block uses inline style objects so no layer ordering is needed.
const LIGHT = {
  colorPrimary: "hsl(210, 94%, 58%)",
  colorForeground: "hsl(237, 55%, 15%)",
  colorMutedForeground: "hsl(232, 17%, 40%)",
  colorDanger: "hsl(341, 78%, 53%)",
  colorBackground: "hsl(228, 42%, 98%)",
  colorInput: "hsl(0, 0%, 100%)",
  colorInputForeground: "hsl(237, 55%, 15%)",
  colorNeutral: "hsl(237, 55%, 15%)",
  border: "hsl(224, 22%, 84%)",
};

const DARK = {
  colorPrimary: "hsl(207, 90%, 54%)",
  colorForeground: "hsl(0, 0%, 98%)",
  colorMutedForeground: "hsl(240, 5%, 64.9%)",
  colorDanger: "hsl(0, 72%, 51%)",
  colorBackground: "hsl(240, 10%, 3.9%)",
  colorInput: "hsl(240, 3.7%, 15.9%)",
  colorInputForeground: "hsl(0, 0%, 98%)",
  colorNeutral: "hsl(0, 0%, 98%)",
  border: "hsl(240, 3.7%, 15.9%)",
};

export function buildClerkAppearance(resolvedTheme: "light" | "dark") {
  const palette = resolvedTheme === "dark" ? DARK : LIGHT;
  const { border, ...variables } = palette;
  return {
    ...(resolvedTheme === "dark" ? { theme: dark } : {}),
    options: {
      logoPlacement: "inside" as const,
      logoLinkUrl: basePath || "/",
      logoImageUrl: `${window.location.origin}${basePath}/logo.svg`,
      socialButtonsPlacement: "top" as const,
      socialButtonsVariant: "blockButton" as const,
    },
    variables: {
      ...variables,
      fontFamily: "'Figtree', ui-sans-serif, system-ui, sans-serif",
      borderRadius: "0.625rem",
    },
    elements: {
      rootBox: { width: "100%", display: "flex", justifyContent: "center" },
      // cardBox owns the single surface: card/footer are transparent.
      cardBox: {
        backgroundColor: palette.colorBackground,
        border: `1px solid ${border}`,
        borderRadius: "1rem",
        width: "440px",
        maxWidth: "100%",
        overflow: "hidden",
        boxShadow: "0 18px 50px -24px rgba(16, 24, 64, 0.35)",
      },
      card: { boxShadow: "none", border: 0, backgroundColor: "transparent", borderRadius: 0 },
      footer: { boxShadow: "none", border: 0, backgroundColor: "transparent", borderRadius: 0 },
      headerTitle: { color: palette.colorForeground, fontWeight: 700, fontSize: "1.375rem" },
      headerSubtitle: { color: palette.colorMutedForeground },
      socialButtonsBlockButtonText: { color: palette.colorForeground, fontWeight: 600 },
      formFieldLabel: { color: palette.colorForeground, fontWeight: 500 },
      footerActionLink: { color: palette.colorPrimary, fontWeight: 600 },
      footerActionText: { color: palette.colorMutedForeground },
      dividerText: { color: palette.colorMutedForeground, textTransform: "uppercase", fontSize: "0.7rem", letterSpacing: "0.08em" },
      identityPreviewEditButton: { color: palette.colorPrimary },
      formFieldSuccessText: { color: "hsl(142, 76%, 36%)" },
      alertText: { color: palette.colorForeground },
      logoBox: { height: "2.5rem", justifyContent: "center" },
      logoImage: {
        height: "2.5rem",
        width: "auto",
        objectFit: "contain" as const,
        ...(resolvedTheme === "dark" ? { filter: "brightness(0) invert(1)" } : {}),
      },
      // Google sign-in is hidden until custom OAuth credentials brand Google's
      // consent screen as gorse.dotmobile.app; email sign-in/sign-up is the path.
      socialButtonsBlockButton: { border: `1px solid ${border}`, backgroundColor: palette.colorInput },
      formButtonPrimary: { backgroundColor: palette.colorPrimary, color: "hsl(211, 100%, 99%)", fontWeight: 600, boxShadow: "none" },
      formFieldInput: { backgroundColor: palette.colorInput, color: palette.colorInputForeground, borderColor: border },
      footerAction: { justifyContent: "center" },
      dividerLine: { backgroundColor: border },
      alert: { border: `1px solid ${border}` },
      otpCodeFieldInput: { borderColor: border, color: palette.colorInputForeground },
      formFieldRow: { gap: "0.5rem" },
      main: { gap: "1.25rem" },
    },
  };
}

/**
 * Localized copy for the Clerk screens, sourced from the same translation
 * table as the rest of the portal so the language selector applies to the
 * sign-in card too.
 */
export function buildClerkLocalization(t: (key: string) => string) {
  return {
    signIn: {
      start: {
        title: t("clerk.signIn.title"),
        subtitle: t("clerk.signIn.subtitle"),
        actionText: t("clerk.signIn.actionText"),
        actionLink: t("clerk.signIn.actionLink"),
      },
    },
    signUp: {
      start: {
        title: t("clerk.signUp.title"),
        subtitle: t("clerk.signUp.subtitle"),
        actionText: t("clerk.signUp.actionText"),
        actionLink: t("clerk.signUp.actionLink"),
      },
    },
    socialButtonsBlockButton: t("clerk.socialButton"),
    dividerText: t("clerk.divider"),
    formFieldLabel__emailAddress: t("clerk.emailLabel"),
    formFieldInputPlaceholder__emailAddress: t("clerk.emailPlaceholder"),
  };
}
