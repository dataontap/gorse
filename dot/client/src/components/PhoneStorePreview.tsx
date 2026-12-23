import React, { useRef, useState } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { examplePayments, terms, type Phone, type Term } from "@/lib/phone-preview";
import { categories, products, type Category, type Product, type Example } from "@/lib/store-preview";
import { StoreIllustration } from "./StoreIllustration";
import { PhoneIllustration } from "./PhoneIllustration";
import { useLanguage } from "./LanguageProvider";
import { Button } from "./ui/button";
import { Card } from "./ui/card";

export function PhoneStorePreview() {
  const { language, t } = useLanguage();
  const [category, setCategory] = useState<Category>("all");
  const [product, setProduct] = useState<Product | null>(null);
  const phone = product?.category === "phones" ? product : null;
  const visible = products.filter(item => category === "all" || category === item.category);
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

  const name = (item: Product) => item.category === "phones" ? item.model : t(`subscriber.store.${item.id}.name`);
  const useCase = (item: Example) => t(`subscriber.store.${item.id}.use`);
  const cost = (item: Product) => t(`subscriber.store.${item.category === "phones" ? "full" : item.billing}`, { price: price(item.cents) });

  function show(next: Product | null, reviewing = false) {
    if (next !== product) setTerm(48);
    setProduct(next);
    setReview(reviewing);
    heading.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }

  return (
    <div className="space-y-6 pb-10 break-words">
      <header>
        <div className="flex flex-wrap items-center gap-3">
          <h1 ref={heading} tabIndex={-1} className="text-2xl md:text-3xl font-bold tracking-tight outline-none">
            {t("subscriber.store.title")}
          </h1>
          <span className="rounded-full bg-primary/10 px-3 py-1 text-sm font-medium text-primary">{t("subscriber.store.demo")}</span>
        </div>
        <p className="mt-2 text-muted-foreground">{t("subscriber.store.notice")}</p>
      </header>
      {!product ? (
        <>
          <fieldset className="flex min-w-0 flex-wrap gap-2">
            <legend className="sr-only">{t("subscriber.store.filter")}</legend>
            {categories.map(value => (
              <label key={value} className="cursor-pointer">
                <input type="radio" className="peer sr-only" name="category" value={value}
                  checked={category === value} onChange={() => setCategory(value)} />
                <span className="flex min-h-10 items-center rounded-full border px-4 py-2 text-sm font-medium hover:bg-accent peer-checked:bg-foreground peer-checked:text-background peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2">
                  {t(`subscriber.store.category.${value}`)}
                </span>
              </label>
            ))}
          </fieldset>
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 md:grid-cols-1 lg:grid-cols-2 xl:grid-cols-3">
            {visible.map(item => (
              <Card key={item.category === "phones" ? item.model : item.id} className="flex flex-col overflow-hidden">
                <div className="h-56 p-3" style={{ backgroundColor: `${item.light}26` }}>
                  {item.category === "phones" ? <PhoneIllustration phone={item} /> : <StoreIllustration item={item} name={name(item)} />}
                </div>
                <div className="flex flex-1 flex-col p-5">
                  <h2 className="text-xl font-semibold">{name(item)}</h2>
                  <p className="mt-1 mb-5 text-sm text-muted-foreground">{item.category === "phones" ? storage(item) : useCase(item)}</p>
                  <div className="mt-auto mb-5">
                    <p className="font-semibold">{cost(item)}</p>
                    {item.category === "phones" && <p className="text-sm text-muted-foreground">{estimate(item, 48)}</p>}
                  </div>
                  <Button type="button" className="h-auto min-h-10 whitespace-normal" onClick={() => show(item)}>
                    {t(item.category === "phones" ? "subscriber.store.compare" : "subscriber.store.details")}<span className="sr-only"> {name(item)}</span><ArrowRight aria-hidden />
                  </Button>
                </div>
              </Card>
            ))}
          </div>
        </>
      ) : product.category !== "phones" ? (
        <Card className="grid overflow-hidden lg:grid-cols-[2fr_3fr]">
          <div className="flex items-center justify-center p-5" style={{ backgroundColor: `${product.light}26` }}>
            <div className="h-36 w-full lg:h-64"><StoreIllustration item={product} name={name(product)} /></div>
          </div>
          <section className="min-w-0 space-y-4 p-5 sm:p-7">
            <h2 className="text-xl font-semibold">{name(product)}</h2>
            <p>{useCase(product)}</p>
            <p className="rounded-lg bg-muted p-4 font-semibold">{cost(product)}</p>
            <ul className="list-disc space-y-2 pl-5 text-muted-foreground">
              <li>{t(`subscriber.store.${product.id}.spec`)}</li>
              <li>{t(`subscriber.store.${product.id}.limit`)}</li>
            </ul>
            <Button type="button" variant="outline" onClick={() => show(null)}><ArrowLeft aria-hidden />{t("subscriber.store.browse")}</Button>
          </section>
        </Card>
      ) : phone && schedule && (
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
