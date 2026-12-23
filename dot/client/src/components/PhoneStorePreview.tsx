import React, { useRef, useState } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { examplePayments, phones, terms, type Phone, type Term } from "@/lib/phone-preview";
import { PhoneIllustration } from "./PhoneIllustration";
import { useLanguage } from "./LanguageProvider";
import { Button } from "./ui/button";
import { Card } from "./ui/card";

export function PhoneStorePreview() {
  const { language, t } = useLanguage();
  const [phone, setPhone] = useState<Phone | null>(null);
  const [term, setTerm] = useState<Term>(48);
  const [review, setReview] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const currency = new Intl.NumberFormat(language, { style: "currency", currency: "USD" });
  const price = (cents: number) => currency.format(cents / 100);
  const storage = (item: Phone) => t("subscriber.store.storage", { size: item.storage });
  const estimate = (item: Phone, months: Term) => t("subscriber.store.estimate", {
    price: price(examplePayments(item.cents, months).regular), months,
  });
  const schedule = phone && examplePayments(phone.cents, term);

  function show(next: Phone | null, reviewing = false) {
    if (next !== phone) setTerm(48);
    setPhone(next);
    setReview(reviewing);
    heading.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }

  return (
    <div className="space-y-6 pb-10">
      <header>
        <div className="flex flex-wrap items-center gap-3">
          <h1 ref={heading} tabIndex={-1} className="text-2xl md:text-3xl font-bold tracking-tight outline-none">
            {t("subscriber.store.title")}
          </h1>
          <span className="rounded-full bg-primary/10 px-3 py-1 text-sm font-medium text-primary">{t("subscriber.store.demo")}</span>
        </div>
        <p className="mt-2 text-muted-foreground">{t("subscriber.store.notice")}</p>
      </header>
      {!phone || !schedule ? (
        <div className="grid gap-5 sm:grid-cols-2 md:grid-cols-1 lg:grid-cols-2 xl:grid-cols-3">
          {phones.map(item => (
            <Card key={item.model} className="flex flex-col overflow-hidden">
              <div className="h-56 p-3" style={{ backgroundColor: `${item.light}26` }}>
                <PhoneIllustration phone={item} />
              </div>
              <div className="flex flex-1 flex-col p-5">
                <h2 className="text-xl font-semibold">{item.model}</h2>
                <p className="text-sm text-muted-foreground">{storage(item)}</p>
                <p className="mt-5 font-semibold">{t("subscriber.store.full", { price: price(item.cents) })}</p>
                <p className="mb-5 text-sm text-muted-foreground">{estimate(item, 48)}</p>
                <Button type="button" className="mt-auto h-auto min-h-10 whitespace-normal" onClick={() => show(item)}>
                  {t("subscriber.store.compare")}<span className="sr-only"> {item.model}</span><ArrowRight aria-hidden />
                </Button>
              </div>
            </Card>
          ))}
        </div>
      ) : (
        <Card className="grid overflow-hidden lg:grid-cols-[2fr_3fr]">
          <div className="flex flex-col items-center justify-center p-5" style={{ backgroundColor: `${phone.light}26` }}>
            <div className="h-36 lg:h-64 w-full"><PhoneIllustration phone={phone} /></div>
            <h2 className="mt-3 text-xl font-semibold">{phone.model}</h2>
            <p className="text-muted-foreground">{storage(phone)}</p>
          </div>
          <section className="min-w-0 space-y-4 p-5 sm:p-7">
            <h2 className="text-xl font-semibold" aria-live="polite">{t(review ? "subscriber.store.summary" : "subscriber.store.options")}</h2>
            {!review && (
              <fieldset className="grid min-w-0 grid-cols-2 gap-2">
                <legend className="sr-only">{t("subscriber.store.options")}</legend>
                {terms.map(months => (
                  <label key={months} className={`flex flex-wrap items-center gap-2 cursor-pointer rounded-lg border p-3 text-sm focus-within:ring-2 focus-within:ring-ring ${months === 1 ? 'col-span-2' : ''} ${term === months ? 'border-primary bg-primary/10' : ''}`}>
                    <input type="radio" name="payment" value={months} checked={term === months} onChange={() => setTerm(months)} />
                    {months === 1 ? t("subscriber.store.once") : t("subscriber.store.term", { months })}
                  </label>
                ))}
              </fieldset>
            )}
            <div aria-live="polite" aria-atomic="true" className="space-y-2 rounded-lg bg-muted p-4 tabular-nums">
              <p className="font-medium">{term === 1 ? t("subscriber.store.once") : estimate(phone, term)}</p>
              {schedule.adjustment !== 0 && <p className="text-sm">{t("subscriber.store.round", {
                final: price(schedule.final), change: (schedule.adjustment > 0 ? "+" : "") + price(schedule.adjustment),
              })}</p>}
              <p className="flex flex-wrap justify-between gap-2 border-t pt-2 font-semibold"><span>{t("common.total")}</span>{price(phone.cents)}</p>
            </div>
            <p className="text-sm text-muted-foreground">{t("subscriber.store.example")}</p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={() => show(phone, !review)}>{t(review ? "common.edit" : "subscriber.store.review")}</Button>
              <Button type="button" variant="outline" onClick={() => show(null)}><ArrowLeft aria-hidden />{t("subscriber.store.browse")}</Button>
            </div>
          </section>
        </Card>
      )}
    </div>
  );
}
