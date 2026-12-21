// Legacy entry point kept as a safe alias. Password, Google-redirect and SSO
// forms were retired with the move to managed Clerk sign-in: every historical
// link (/login, /login?invite=…, /login?returnTo=…, /login?error=…) forwards
// to /sign-in with its query string intact (see pages/sign-in.tsx).
export { LegacyLoginRedirect as default } from "@/pages/sign-in";
export { sanitizeReturnTo } from "@/lib/auth-return";
