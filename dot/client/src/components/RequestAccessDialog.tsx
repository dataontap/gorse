import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { AlertCircle, Loader2, CheckCircle2 } from "lucide-react";
import { useLanguage } from "@/components/LanguageProvider";

// Public "Request access" dialog (POST /api/access-requests). Lives outside
// the sign-in page so the landing page and the access-denied screen can reuse
// it; an Owner reviews requests under Admin → Access requests.
export function RequestAccessDialog({ triggerClassName }: { triggerClassName?: string } = {}) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [description, setDescription] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [wasUpdated, setWasUpdated] = useState(false);

  const reset = () => {
    setEmail("");
    setDescription("");
    setError(null);
    setSubmitted(false);
    setWasUpdated(false);
    setSubmitting(false);
  };

  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) reset();
  };

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (description.trim().length < 10) {
      setError(t("login.requestAccessDescError"));
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/access-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), description: description.trim() }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || t("login.requestAccessFailed"));
        setSubmitting(false);
        return;
      }
      const data = await res.json().catch(() => ({}));
      setWasUpdated(data?.created === false);
      setSubmitting(false);
      setSubmitted(true);
    } catch {
      setError(t("login.requestAccessFailed"));
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <button
          type="button"
          className={triggerClassName ?? "font-medium text-primary underline-offset-4 hover:underline"}
          data-testid="button-request-access"
        >
          {t("login.requestAccess")}
        </button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md" data-testid="dialog-request-access">
        {submitted ? (
          <div className="flex flex-col items-center text-center gap-3 py-4" data-testid="request-access-success">
            <CheckCircle2 className="h-12 w-12 text-green-600 dark:text-green-400" />
            <DialogHeader className="space-y-1">
              <DialogTitle>{t(wasUpdated ? "login.requestAccessUpdatedTitle" : "login.requestAccessSuccessTitle")}</DialogTitle>
              <DialogDescription>{t(wasUpdated ? "login.requestAccessUpdatedDesc" : "login.requestAccessSuccessDesc")}</DialogDescription>
            </DialogHeader>
            <Button className="mt-2 w-full" onClick={() => onOpenChange(false)} data-testid="button-request-access-done">
              {t("common.close")}
            </Button>
          </div>
        ) : (
          <form onSubmit={onSubmit} data-testid="form-request-access">
            <DialogHeader className="space-y-1">
              <DialogTitle>{t("login.requestAccessTitle")}</DialogTitle>
              <DialogDescription>{t("login.requestAccessDesc")}</DialogDescription>
            </DialogHeader>
            <div className="space-y-4 py-4">
              {error && (
                <Alert variant="destructive" data-testid="request-access-error">
                  <AlertCircle className="h-4 w-4" />
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}
              <div className="space-y-1">
                <Label htmlFor="request-email">{t("login.requestAccessEmailLabel")}</Label>
                <Input
                  id="request-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  placeholder={t("login.emailPlaceholder")}
                  data-testid="input-request-email"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="request-description">{t("login.requestAccessDescLabel")}</Label>
                <Textarea
                  id="request-description"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  required
                  rows={4}
                  placeholder={t("login.requestAccessDescPlaceholder")}
                  data-testid="input-request-description"
                />
              </div>
            </div>
            <DialogFooter>
              <Button type="submit" className="w-full" disabled={submitting} data-testid="button-submit-request-access">
                {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {t("login.requestAccessSubmit")}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

