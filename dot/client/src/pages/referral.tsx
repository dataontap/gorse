// Task #671: public referral landing page (/r/:code). Reached by scanning a
// subscriber's referral QR code or opening their referral link on a
// logged-out device. Shows who invited the visitor (first name only) and a
// single email field; submitting creates a standard pending invitation
// (role "user") attributed to the referrer. The service stays invite-only —
// the friend still signs up via the normal /login?invite=<token> flow after
// receiving the invite email.
import { useState } from "react";
import { useRoute } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Mail, Loader2, CheckCircle2, UserPlus } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function ReferralPage() {
  const [, params] = useRoute("/r/:code");
  const code = params?.code || "";
  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [doneMessage, setDoneMessage] = useState<string | null>(null);

  const lookup = useQuery<{ valid: boolean; referrerFirstName: string }>({
    queryKey: [`/api/referral/${code}`],
    enabled: !!code,
    retry: false,
  });

  const submit = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/referral/${encodeURIComponent(code)}/invite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim() }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || "Something went wrong. Please try again.");
      return body as { message?: string };
    },
    onSuccess: (body) => {
      setDoneMessage(body?.message || "Thanks! If this email can be invited, an invitation is on its way.");
    },
    onError: (err: Error) => setEmailError(err.message),
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setEmailError(null);
    if (!EMAIL_RE.test(email.trim())) {
      setEmailError("Please enter a valid email address.");
      return;
    }
    submit.mutate();
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-muted/40 p-4">
      <Card className="w-full max-w-md" data-testid="card-referral-public">
        <CardHeader className="text-center">
          <div className="mx-auto mb-2 h-12 w-12 rounded-full bg-sky-100 dark:bg-sky-900/40 flex items-center justify-center">
            <UserPlus className="h-6 w-6 text-sky-600 dark:text-sky-300" />
          </div>
          {lookup.isLoading ? (
            <Skeleton className="h-6 w-48 mx-auto" />
          ) : lookup.isError || !lookup.data?.valid ? (
            <CardTitle data-testid="text-referral-invalid">Invalid referral link</CardTitle>
          ) : (
            <>
              <CardTitle data-testid="text-referrer-name">
                {lookup.data.referrerFirstName} invited you
              </CardTitle>
              <CardDescription>
                Enter your email to request an invitation. If it can be invited, you'll receive an
                email with a link to create your account.
              </CardDescription>
            </>
          )}
        </CardHeader>
        <CardContent>
          {lookup.isError || (!lookup.isLoading && !lookup.data?.valid) ? (
            <p className="text-sm text-muted-foreground text-center">
              This referral link isn't valid. Ask your friend to share their link again.
            </p>
          ) : doneMessage ? (
            <div
              className="flex items-start gap-2 rounded-lg border border-emerald-200 dark:border-emerald-800/40 bg-emerald-50 dark:bg-emerald-900/20 p-3 text-sm text-emerald-800 dark:text-emerald-200"
              data-testid="text-referral-success"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{doneMessage}</span>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-3">
              <div className="relative">
                <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  type="email"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setEmailError(null);
                  }}
                  className="pl-9"
                  disabled={lookup.isLoading || submit.isPending}
                  data-testid="input-referral-email"
                />
              </div>
              {emailError && (
                <p className="text-sm text-destructive" data-testid="text-referral-error">
                  {emailError}
                </p>
              )}
              <Button
                type="submit"
                className="w-full"
                disabled={lookup.isLoading || submit.isPending || !email.trim()}
                data-testid="button-referral-submit"
              >
                {submit.isPending && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
                Request my invitation
              </Button>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
