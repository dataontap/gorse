/** Why the server sent someone back to sign in (?error=...). */
const messages:Record<string,string>={
  no_invite:"You don't have an invite to Dot yet. Ask a Dot admin to send you one, then sign in again.",
  not_eligible:'This sign-in is not connected to a Dot account. Ask a Dot admin for an invitation or to enable your account.',
  expired_invite:'Your invite is no longer valid. Ask a Dot admin to send a new one.',
  unverified_email:'Your email address is not verified. Verify it, then try again.',
  account_disabled:'Your account has been disabled. Contact a Dot admin for help.',
  ambiguous_identity:'More than one account matches this email. Ask a Dot admin to fix this before you sign in.',
  identity_conflict:'This account is connected to a different sign-in. Ask a Dot admin to review it.',
  sso_migrated:"Your organization's single sign-on has moved. Log in with your work email below.",
  legacy_login_retired:'Sign-in has moved. Log in with your email address below.',
  session_error:"We couldn't start your session. Please log in again.",
};
export const authMessage=(code:string)=>Object.hasOwn(messages,code)?messages[code]:"We couldn't sign you in. Please try again or contact a Dot admin.";
