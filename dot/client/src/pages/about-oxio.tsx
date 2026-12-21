import { useState } from "react";
import { Link } from "wouter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ArrowLeft, Download, ExternalLink, ImageOff, Sparkles } from "lucide-react";

type Lang = "en" | "es";

const COPY: Record<Lang, {
  back: string;
  badge: string;
  title: string;
  intro: string;
  cardTitle: string;
  cardDesc: string;
  viewHtml: string;
  downloadImg: string;
  downloadFilename: string;
  imgAlt: string;
  imgUnavailable: string;
  caption: string;
  helpTitle: string;
  helpDesc: string;
  supportTitle: string;
  supportDesc: string;
  htmlPath: string;
  imgPath: string;
}> = {
  en: {
    back: "Back to Help Center",
    badge: "Platform overview",
    title: "About Dot",
    intro:
      "A one-glance overview of the Dot Telecom-as-a-Service platform — every major capability, from network and SIM lifecycle to billing, compliance, and developer tooling, in a single visual snapshot.",
    cardTitle: "Dot Features Infographic",
    cardDesc:
      "Use this map when onboarding new teammates or briefing prospects on what the platform covers.",
    viewHtml: "View high-res",
    downloadImg: "Download image",
    downloadFilename: "oxio-features-infographic.jpg",
    imgAlt:
      "Dot platform features infographic showing network, SIM lifecycle, billing, compliance, and developer tooling capabilities",
    imgUnavailable:
      "Infographic image is unavailable. Use the high-res link above to view it.",
    caption:
      "The infographic is best read on a desktop. For a print-quality version, open the high-res HTML page.",
    helpTitle: "Help Center",
    helpDesc:
      "Browse step-by-step guides for SIMs, end users, analytics, and notifications.",
    supportTitle: "Contact Support",
    supportDesc: "Reach the Dot team if you can't find what you need in the docs.",
    htmlPath: "/oxio-features-infographic.html",
    imgPath: "/oxio-features-infographic.jpg",
  },
  es: {
    back: "Volver al Centro de Ayuda",
    badge: "Visión general de la plataforma",
    title: "Acerca de Dot",
    intro:
      "Un resumen visual de la plataforma Dot Telecom-as-a-Service — todas las capacidades clave, desde la red y el ciclo de vida del SIM hasta facturación, cumplimiento y herramientas para desarrolladores, en una sola imagen.",
    cardTitle: "Infografía de Funciones de Dot",
    cardDesc:
      "Usa este mapa al incorporar nuevos compañeros o al presentar la plataforma a prospectos.",
    viewHtml: "Ver alta resolución",
    downloadImg: "Descargar imagen",
    downloadFilename: "oxio-features-infographic-es.jpg",
    imgAlt:
      "Infografía de funciones de la plataforma Dot que muestra capacidades de red, ciclo de vida del SIM, facturación, cumplimiento y herramientas para desarrolladores",
    imgUnavailable:
      "La imagen de la infografía no está disponible. Usa el enlace de alta resolución arriba para verla.",
    caption:
      "La infografía se lee mejor en computadora de escritorio. Para una versión con calidad de impresión, abre la página HTML en alta resolución.",
    helpTitle: "Centro de Ayuda",
    helpDesc:
      "Explora guías paso a paso para SIMs, usuarios finales, analíticas y notificaciones.",
    supportTitle: "Contactar a Soporte",
    supportDesc:
      "Comunícate con el equipo de Dot si no encuentras lo que necesitas en la documentación.",
    htmlPath: "/oxio-features-infographic-es.html",
    imgPath: "/oxio-features-infographic-es.jpg",
  },
};

export default function AboutOxioPage() {
  const [imgError, setImgError] = useState(false);
  const [lang, setLang] = useState<Lang>("en");
  const t = COPY[lang];

  const handleLangChange = (next: Lang) => {
    if (next === lang) return;
    setLang(next);
    setImgError(false);
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-blue-50 dark:from-slate-950 dark:to-blue-950">
      <div className="container mx-auto px-4 py-8 max-w-5xl">
        <div className="flex items-center gap-3 mb-6">
          <Link href="/help-center">
            <Button variant="ghost" size="sm" className="gap-1.5" data-testid="button-back-to-help">
              <ArrowLeft className="h-4 w-4" />
              {t.back}
            </Button>
          </Link>
          <div className="flex-1" />
          <div className="flex items-center gap-2 rounded-lg border p-1 bg-background dark:bg-muted">
            <Button
              variant={lang === "en" ? "default" : "ghost"}
              size="sm"
              onClick={() => handleLangChange("en")}
              className="gap-1 text-xs px-2 h-7"
              data-testid="button-lang-en"
            >
              🇺🇸 EN
            </Button>
            <Button
              variant={lang === "es" ? "default" : "ghost"}
              size="sm"
              onClick={() => handleLangChange("es")}
              className="gap-1 text-xs px-2 h-7"
              data-testid="button-lang-es"
            >
              🇲🇽 ES
            </Button>
          </div>
          <Badge variant="outline" className="gap-1.5">
            <Sparkles className="h-3 w-3 text-blue-500" />
            {t.badge}
          </Badge>
        </div>

        <div className="text-center mb-8">
          <h1 className="text-3xl md:text-4xl font-bold text-foreground mb-3" data-testid="heading-about-title">
            {t.title}
          </h1>
          <p className="text-muted-foreground max-w-2xl mx-auto text-base">{t.intro}</p>
        </div>

        <Card className="shadow-lg overflow-hidden border-border">
          <CardHeader className="pb-3">
            <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-3">
              <div>
                <CardTitle className="text-xl">{t.cardTitle}</CardTitle>
                <CardDescription className="mt-1">{t.cardDesc}</CardDescription>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={t.htmlPath}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="link-view-html"
                >
                  <Button variant="outline" size="sm" className="gap-1.5">
                    <ExternalLink className="h-4 w-4" />
                    {t.viewHtml}
                  </Button>
                </a>
                <a
                  href={t.imgPath}
                  download={t.downloadFilename}
                  data-testid="link-download-jpg"
                >
                  <Button variant="default" size="sm" className="gap-1.5">
                    <Download className="h-4 w-4" />
                    {t.downloadImg}
                  </Button>
                </a>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <div className="rounded-xl border border-border bg-slate-900 dark:bg-slate-950 p-3 md:p-4">
              {imgError ? (
                <div className="flex flex-col items-center justify-center gap-2 py-16 text-slate-300">
                  <ImageOff className="h-10 w-10" />
                  <p className="text-sm">{t.imgUnavailable}</p>
                </div>
              ) : (
                <img
                  key={t.imgPath}
                  src={t.imgPath}
                  alt={t.imgAlt}
                  className="w-full h-auto rounded-lg shadow-md"
                  loading="lazy"
                  onError={() => setImgError(true)}
                  data-testid="img-infographic"
                />
              )}
            </div>
            <p className="text-xs text-muted-foreground mt-4 text-center">{t.caption}</p>
          </CardContent>
        </Card>

        <div className="mt-8 grid grid-cols-1 md:grid-cols-2 gap-4">
          <Link href="/help-center">
            <Card className="hover:shadow-md transition-shadow cursor-pointer h-full" data-testid="card-help-center">
              <CardHeader>
                <CardTitle className="text-base">{t.helpTitle}</CardTitle>
                <CardDescription>{t.helpDesc}</CardDescription>
              </CardHeader>
            </Card>
          </Link>
          <Link href="/support">
            <Card className="hover:shadow-md transition-shadow cursor-pointer h-full" data-testid="card-support">
              <CardHeader>
                <CardTitle className="text-base">{t.supportTitle}</CardTitle>
                <CardDescription>{t.supportDesc}</CardDescription>
              </CardHeader>
            </Card>
          </Link>
        </div>
      </div>
    </div>
  );
}
