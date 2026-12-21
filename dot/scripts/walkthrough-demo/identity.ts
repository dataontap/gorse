// Imported only by the offline fixture build; the production bundle always uses Clerk.
export const publishableKeyFromHost = () => "fixture";
export const ClerkProvider = ({ children }: any) => children;
export const Show = ({ when, children }: any) =>
  when === "signed-in" ? children : null;
export const useAuth = () => ({
  isLoaded: true,
  isSignedIn: true,
  userId: "demo-operator",
});
const fixture = {
  addListener: () => () => {},
  signOut: () => {
    throw new Error("Fixture only");
  },
};
export const useClerk = () => fixture;
export function SignIn() {
  throw new Error("Unexpected sign-in screen");
}
export const SignUp = SignIn;
