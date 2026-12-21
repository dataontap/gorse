import {optionalClient} from "./optional-client";
import { Router } from "express";
import { requireAuth, requireAdmin, requireBasicAuth } from "./middleware/auth";
import OpenAI from "openai";
import fs from "fs";
import path from "path";
import { storage } from "./storage";
import { getEffectiveRole } from "./middleware/auth";
import {
  lookupUserFull,
  setAssistantCpniAck,
  clearAssistantCpniAck,
  type AssistantRole,
  type AssistantUserLookup,
  type AssistantUserMatchMasked,
  type AssistantUserMatchFull,
} from "./ai-assistant-user-lookup";
import { logUserActivity } from "./middleware/activity-logger";
import { recordCpniAccess } from "./cpni-audit";
import { GoogleGenAI } from "@google/genai";
import {
  executeTool,
  getAvailableTools,
  toGeminiFunctionDeclarations,
  getToolsCatalogSummary,
} from "./ai-tools/registry";
import { normalizeAppPath, pathMatchesRoute, pickTryItPath, roleCanAccessPath, roleCanViewWalkthroughAudience, selectWalkthroughCatalogCapture } from "./walkthrough-route-map";
import { isOwnerOnlyCmsArticle, isPrivateKnowledgeFilename } from "./boss-knowledge";

const geminiPlanner = optionalClient(() => new GoogleGenAI({
  apiKey: process.env.AI_INTEGRATIONS_GEMINI_API_KEY,
  httpOptions: {
    apiVersion: "",
    baseUrl: process.env.AI_INTEGRATIONS_GEMINI_BASE_URL,
  },
}));


// Standardized find_user protocol injected into the OXIOTAAS Expert (Help
// Center) thread whenever a lookup runs. Mirrors the home-assistant system
// prompt so both surfaces speak the same two-stage CPNI language with worked
// examples — addresses Task #257 prompt-standardization requirement.
const HELP_FIND_USER_PROTOCOL = `[Find_user Protocol — Two-Stage CPNI Flow]
Stage 1 (masked): the lookup payload below contains ONLY masked email, masked
name, role, and a masked line-status hint. There is NO phone, NO deep link, NO
IDs, NO city/IP. Report the count of matches and list the masked rows
verbatim. NEVER reveal real PII at Stage 1. NEVER expose the deep link at
Stage 1. Direct the caller to the **Reveal Full Details** button under the
result to acknowledge CPNI access (logged, session-scoped 30 min).
If the lookup has no exact matches but \`closestMatches\` are present, tell
the caller no exact match was found and list the masked closest candidates.
Stage 2 (full): after CPNI ack, the lookup payload contains role-tiered
fields. Render a four-part response: (a) confirmation line, (b) factual
summary at the appropriate role tier, (c) brief analysis paragraph, (d) the
\`deepLink\` verbatim from the payload. NEVER invent fields not in the
payload.

Worked example — Stage 1:
> Caller: "Find user alice@example.com"
> You: "I found 1 match. Details are masked for CPNI compliance:
>   - a***e@e******.com  (A***** B*****)  role=user  line=A***
> Use the Reveal Full Details button under the result to unmask."

Worked example — Stage 2 (admin caller):
> Caller (after Reveal): "Find user alice@example.com"
> You: "Confirmed Alice Brown (alice@example.com).
>   - Role: user · Line: ACTIVE · Last seen: 2026-04-30 14:22 — Brooklyn, US
>   - Phone: +1 555 123 4587 · ICCID: 89014... · Subscriptions: 2 · Activity (7d): 12
>   Account looks healthy with one active line; recent activity is normal.
>   Open: /admin/users/abc-123"

Worked example — refused (regular user caller):
> Caller: "Look up bob@x.com"
> You: "I'm not able to look up other accounts. Please contact support if
>   you need help with your own account."

`;

function summarizeLookupForPrompt(lookup: AssistantUserLookup): string {
  const lines: string[] = [HELP_FIND_USER_PROTOCOL];
  lines.push(`[Platform Lookup — find_user, query="${lookup.query}", stage=${lookup.revealLevel}, matches=${lookup.totalMatches}]`);
  if (lookup.revealLevel === "refused") {
    lines.push(`Refusal: ${lookup.refusalReason || "Not permitted for this role."}`);
    lines.push("Politely refuse the lookup and direct the caller to support.");
    return lines.join("\n");
  }
  if (lookup.totalMatches === 0) {
    if (lookup.closestMatches && lookup.closestMatches.length > 0) {
      lines.push("No exact match. Closest masked candidates (Stage 1 — DO NOT unmask):");
      for (const m of lookup.closestMatches) {
        lines.push(`- email=${m.emailMasked}  name=${m.nameMasked}  role=${m.role || ""}  lineStatus=${m.lineStatusMasked || ""}`);
      }
      lines.push("Tell the caller no exact match was found, list the closest candidates as masked, and direct them to the Reveal Full Details affordance to acknowledge CPNI for any candidate they want to inspect.");
    } else {
      lines.push("No platform users matched. Tell the caller no match was found and ask them to refine the query.");
    }
    return lines.join("\n");
  }
  if (lookup.revealLevel === "masked") {
    lines.push("Stage 1 — masked acknowledgements only. NEVER reveal real PII or deep links. Direct the caller to use the Reveal Full Details button under the result to acknowledge CPNI access.");
    for (const m of lookup.matches as AssistantUserMatchMasked[]) {
      lines.push(`- email=${m.emailMasked}  name=${m.nameMasked}  role=${m.role || ""}  lineStatus=${m.lineStatusMasked || ""}`);
    }
  } else {
    lines.push("Stage 2 — CPNI acknowledged. Full role-tiered details follow. Include the deepLink verbatim in the four-part response.");
    for (const m of lookup.matches as AssistantUserMatchFull[]) {
      const extra: string[] = [];
      if (m.phone) extra.push(`phone=${m.phone}`);
      if (m.cityRegion) extra.push(`cityRegion=${m.cityRegion}`);
      if (m.iccid) extra.push(`iccid=${m.iccid}`);
      if (m.lineId) extra.push(`lineId=${m.lineId}`);
      if (m.endUserId) extra.push(`endUserId=${m.endUserId}`);
      if (m.lastIp) extra.push(`lastIp=${m.lastIp}`);
      if (m.organizationId) extra.push(`organizationId=${m.organizationId}`);
      if (m.oxioSyncStatus) extra.push(`oxioSyncStatus=${m.oxioSyncStatus}`);
      if (m.oxioLastError) extra.push(`oxioLastError=${m.oxioLastError}`);
      lines.push(`- email=${m.email}  name=${m.name || ""}  role=${m.role || ""}  lineStatus=${m.lineStatus || ""}  lastSeen=${m.lastSeenAt || ""}  ${extra.join("  ")}  deepLink=${m.deepLinkPath}`);
    }
  }
  return lines.join("\n");
}

// Use integration base URL in dev, fall back to standard OpenAI endpoint in production
const openaiClient = optionalClient(() => new OpenAI({
  apiKey: process.env.AI_INTEGRATIONS_OPENAI_API_KEY || process.env.TAAS_GPT_API_KEY,
  ...(process.env.AI_INTEGRATIONS_OPENAI_BASE_URL ? { baseURL: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL } : {}),
}));

// Dedicated TaaS Help & Support assistant (uses a separate API key + OpenAI Assistant)
const TAAS_API_KEY = process.env.TAAS_GPT_API_KEY;
const TAAS_ASSISTANT_ID = process.env.TAAS_ASSISTANT_ID;
const taasClient = TAAS_API_KEY
  ? new OpenAI({ apiKey: TAAS_API_KEY })
  : null;

/**
 * Ask the TaaS OpenAI Assistant a question using the Assistants API.
 * Supports continuing an existing thread for multi-turn conversations.
 * Returns { answer, threadId } — the threadId should be passed back for follow-up messages.
 * Falls back to openaiClient + chat completions if the TaaS client/assistant is not configured.
 */
async function askTaasAssistant(question: string, threadId?: string, contextPrompt?: string, wnocContext?: string): Promise<{ answer: string; threadId: string }> {
  if (taasClient && TAAS_ASSISTANT_ID) {
    try {
      let thread: { id: string };
      if (threadId && threadId !== "fallback") {
        thread = { id: threadId };
      } else {
        thread = await taasClient.beta.threads.create();
      }

      const userContent = wnocContext
        ? `${question}\n\n[System Context — Current Network Intelligence Data]\n${wnocContext}`
        : question;

      await taasClient.beta.threads.messages.create(thread.id, {
        role: "user",
        content: userContent,
      });

      const run = await taasClient.beta.threads.runs.createAndPoll(thread.id, {
        assistant_id: TAAS_ASSISTANT_ID,
      }, { pollIntervalMs: 1000 });

      if (run.status !== "completed") {
        throw new Error(`Assistant run ended with status: ${run.status}`);
      }

      const msgs = await taasClient.beta.threads.messages.list(thread.id, { order: "desc", limit: 1 });
      const lastMessage = msgs.data[0];
      const answer = lastMessage?.content
        .filter((c: any) => c.type === "text")
        .map((c: any) => c.text.value)
        .join("\n") || "I'm sorry, I couldn't generate an answer.";

      return { answer, threadId: thread.id };
    } catch (err: any) {
      console.error("[TaaS] Assistants API error, falling back to chat completions:", err?.message || err);
    }
  } else {
    console.warn("[TaaS] No taasClient or TAAS_ASSISTANT_ID — using chat completions fallback");
  }

  const basePrompt = contextPrompt || "You are a helpful telecom support assistant for Dot's TaaS (Telecom as a Service) platform.";
  const systemPrompt = wnocContext
    ? `${basePrompt}\n\nYou have access to real-time network intelligence data from the WNOC (White-label Network Operations Center). Use this data to answer questions about network health, alerts, outages, threats, and capacity. Be specific and reference actual alert data when relevant.\n${wnocContext}`
    : `${basePrompt} Answer the user's question clearly and concisely.`;

  const fallbackKey = process.env.TAAS_GPT_API_KEY || process.env.AI_INTEGRATIONS_OPENAI_API_KEY;
  if (!fallbackKey) {
    throw new Error("No OpenAI API key available for TaaS help fallback");
  }
  const fallbackClient = new OpenAI({
    apiKey: fallbackKey,
    ...(process.env.AI_INTEGRATIONS_OPENAI_BASE_URL ? { baseURL: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL } : {}),
  });
  const response = await fallbackClient.chat.completions.create({
    model: "gpt-4o-mini",
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: question }
    ],
    max_tokens: 1024,
  });
  return {
    answer: response.choices[0]?.message?.content || "I'm sorry, I couldn't generate an answer.",
    threadId: "fallback"
  };
}
import { oxioSupportArticles, oxioSupportCategories } from "./oxio-support-articles";

export interface HelpArticle {
  id: string;
  slug: string;
  category: string;
  categorySlug: string;
  categoryIcon: string;
  title: { en: string; es: string };
  summary: { en: string; es: string };
  content: { en: string; es: string };
  status: "published" | "draft" | "archived";
  order: number;
  channel: "help_center" | "support_page" | "both";
  sourceUrl: { en: string; es: string };
  updatedAt: string;
  createdAt: string;
}

export interface HelpCategory {
  id: string;
  slug: string;
  name: { en: string; es: string };
  icon: string;
  articleCount: number;
  order: number;
}

const helpArticles: HelpArticle[] = [
  {
    id: "ha-1",
    slug: "how-to-resend-esim-qr-code",
    category: "sims",
    categorySlug: "sims",
    categoryIcon: "sim-card",
    title: {
      en: "How to resend the eSIM QR code to an end user",
      es: "Cómo reenviar el código QR de una eSIM a un usuario final"
    },
    summary: {
      en: "Provide an eSIM QR code to an end user who has experienced an issue",
      es: "Proporciona el código QR de una eSIM a un usuario final que haya tenido un inconveniente"
    },
    content: {
      en: `The eSIM QR code is automatically sent by email to end users at Line activation, however end users might need to receive it again if there is an issue (e.g., sent to incorrect email address).

## 1. Go to End User page

Navigate to the End User page in the BrandVNO portal.

## 2. Use the search bar to find the End User and Line

The search bar provides the ability to find a Line or End User by different properties such as ICCID, phone number, Line ID and email of the assigned End User.

Once you click *Enter*, the information of the new End User is displayed with its current Line(s).

## 3. Select the desired Line and click 'View line details'

Click on the relevant line to open its details panel.

## 4. Select the SIM tab and click the 'Send QR code' icon in the Activation code (LPA) field

Click 'Send QR code' to send the email to the End User. The End User email will be displayed in a modal for confirmation. If an initial email has yet to be sent, you will need to enter an email address in the User Info section of the End User page prior to sending.`,
      es: `El código QR de la eSIM se envía automáticamente por correo electrónico a los usuarios finales al momento de la activación de la Línea; sin embargo, es posible que los usuarios finales necesiten recibirlo nuevamente si ocurre algún inconveniente (por ejemplo, si se envió a una dirección de correo electrónico incorrecta).

## 1. Ir a la página de Usuario Final

Navega a la página de Usuario Final en el portal de BrandVNO.

## 2. Usa la barra de búsqueda para encontrar al Usuario Final y la Línea

La barra de búsqueda permite encontrar una Línea o Usuario Final por diferentes propiedades como ICCID, número de teléfono, ID de Línea y correo electrónico del Usuario Final asignado.

Una vez que hagas clic en *Enter*, se mostrará la información del nuevo Usuario Final con su(s) Línea(s) actual(es).

## 3. Selecciona la Línea deseada y haz clic en 'Ver detalles de línea'

Haz clic en la línea relevante para abrir su panel de detalles.

## 4. Selecciona la pestaña SIM y haz clic en el ícono 'Enviar código QR' en el campo Código de activación (LPA)

Haz clic en 'Enviar código QR' para enviar el correo electrónico al Usuario Final. El correo electrónico del Usuario Final se mostrará en un modal para confirmación. Si aún no se ha enviado un correo electrónico inicial, deberás ingresar una dirección de correo electrónico en la sección de Información del Usuario de la página de Usuario Final antes de enviar.`
    },
    status: "published",
    order: 1,
    channel: "both",
    sourceUrl: {
      en: "https://help.brandvno.com/en/articles/11516824-how-to-resend-the-esim-qr-code-to-an-end-user",
      es: "https://help.brandvno.com/es/articles/11516824-como-reenviar-el-codigo-qr-de-una-esim-a-un-usuario-final"
    },
    updatedAt: "2025-06-01T00:00:00Z",
    createdAt: "2025-06-01T00:00:00Z"
  },
  {
    id: "ha-2",
    slug: "how-to-export-esims-qr-codes-in-bulk",
    category: "sims",
    categorySlug: "sims",
    categoryIcon: "sim-card",
    title: {
      en: "How to export eSIMs QR codes in bulk",
      es: "Cómo exportar códigos QR de eSIMs de forma masiva"
    },
    summary: {
      en: "Export a CSV file with eSIM QR codes for selected SIMs.",
      es: "Exporta un archivo CSV con los códigos QR de eSIM de las SIM seleccionadas"
    },
    content: {
      en: `This guide will show you how to export activation codes and QR codes for a group of eSIMs.

## 1. Open SIM Inventory and locate the SIMs you want to export

You can search by ICCID and apply filters to locate the specific SIMs you want to export.

## 2. Select multiple SIMs

Use the checkboxes to select multiple SIMs. You can also select all the results found, even if they are not visible due to pagination, by clicking 'Select all results'.

> SIM bulk actions can handle up to 300,000 SIMs at a time. If you need to manage more, please perform the action in multiple steps.

## 3. Click "..." on the bulk actions bar and then 'Export QR code'

Once you select items in your table, the blue bulk actions bar will display on top of the table. Click the 'Export QR code' button.

## 4. The CSV will automatically download

The CSV contains the following information for all eSIMs in the selection:
- ICCID
- Activation code
- Link to QR code image`,
      es: `Esta guía te mostrará cómo exportar códigos de activación y códigos QR para un grupo de eSIMs.

## 1. Abre el Inventario de SIMs y localiza las SIMs que deseas exportar

Puedes buscar por ICCID y aplicar filtros para localizar las SIMs específicas que deseas exportar.

## 2. Selecciona múltiples SIMs

Usa las casillas de verificación para seleccionar múltiples SIMs. También puedes seleccionar todos los resultados encontrados, incluso si no son visibles debido a la paginación, haciendo clic en 'Seleccionar todos los resultados'.

> Las acciones masivas de SIM pueden manejar hasta 300,000 SIMs a la vez. Si necesitas gestionar más, realiza la acción en múltiples pasos.

## 3. Haz clic en "..." en la barra de acciones masivas y luego en 'Exportar código QR'

Una vez que selecciones elementos en tu tabla, la barra azul de acciones masivas se mostrará encima de la tabla. Haz clic en el botón 'Exportar código QR'.

## 4. El CSV se descargará automáticamente

El CSV contiene la siguiente información para todas las eSIMs en la selección:
- ICCID
- Código de activación
- Enlace a imagen del código QR`
    },
    status: "published",
    order: 2,
    channel: "both",
    sourceUrl: {
      en: "https://help.brandvno.com/en/articles/11519489-how-to-export-esims-qr-codes-in-bulk",
      es: "https://help.brandvno.com/es/articles/11519489-como-exportar-codigos-qr-de-esims-de-forma-masiva"
    },
    updatedAt: "2025-06-01T00:00:00Z",
    createdAt: "2025-06-01T00:00:00Z"
  },
  {
    id: "ha-3",
    slug: "esim-activation-code",
    category: "sims",
    categorySlug: "sims",
    categoryIcon: "sim-card",
    title: {
      en: "eSIM activation code",
      es: "Código de activación para eSIM"
    },
    summary: {
      en: "Learn about the digital key used to activate an eSIM profile on a compatible device.",
      es: "Aprende más sobre una clave digital utilizada para activar un perfil de eSIM en un dispositivo compatible"
    },
    content: {
      en: `An eSIM, or embedded SIM, is a digital SIM card that is embedded into a device at activation. Unlike traditional physical SIM cards, an eSIM allows users to activate a cellular plan without having to insert a physical card.

## What is an eSIM activation code?

An eSIM **activation code** (or LPA), often provided as a **QR code**, is a digital key used to activate an eSIM profile on a compatible device. Scanning the QR code allows the device to download and install the necessary carrier settings and subscription details, enabling mobile services without the need for a physical SIM card.

## Activation code functionalities

From the BrandVNO Portal and based on your account permissions, you will have the ability to:

- View the eSIM activation code
- Send eSIM QR code by email to the end-user
- View and download the eSIM QR code

To do so, go to the **SIM** tab of 'View line details' drawer from the line card.`,
      es: `Una eSIM, o SIM integrada, es una tarjeta SIM digital que se integra en un dispositivo al momento de la activación. A diferencia de las tarjetas SIM físicas tradicionales, una eSIM permite a los usuarios activar un plan celular sin necesidad de insertar una tarjeta física.

## ¿Qué es un código de activación de eSIM?

Un **código de activación** de eSIM (o LPA), a menudo proporcionado como un **código QR**, es una clave digital utilizada para activar un perfil de eSIM en un dispositivo compatible. Escanear el código QR permite al dispositivo descargar e instalar la configuración del operador y los detalles de la suscripción necesarios, habilitando los servicios móviles sin la necesidad de una tarjeta SIM física.

## Funcionalidades del código de activación

Desde el Portal de BrandVNO y según los permisos de tu cuenta, tendrás la capacidad de:

- Ver el código de activación de eSIM
- Enviar el código QR de eSIM por correo electrónico al usuario final
- Ver y descargar el código QR de eSIM

Para hacerlo, ve a la pestaña **SIM** del cajón 'Ver detalles de línea' desde la tarjeta de línea.`
    },
    status: "published",
    order: 3,
    channel: "both",
    sourceUrl: {
      en: "https://help.brandvno.com/en/articles/11498889-esim-activation-code",
      es: "https://help.brandvno.com/es/articles/11498889-codigo-de-activacion-para-esim"
    },
    updatedAt: "2025-10-01T00:00:00Z",
    createdAt: "2025-06-01T00:00:00Z"
  },
  {
    id: "ha-4",
    slug: "how-to-generate-info-for-port-out-request",
    category: "end-users",
    categorySlug: "end-users",
    categoryIcon: "users",
    title: {
      en: "How to generate info for a port-out request",
      es: "Cómo generar información para solicitar port-out"
    },
    summary: {
      en: "This guide explains how to generate the information an end user needs to port their phone number to another carrier.",
      es: "Esta guía contiene información para que el usuario final pueda realizar la portabilidad de su número de teléfono a otro operador."
    },
    content: {
      en: `Available for US lines only.

---

## 1. Open the Port-out request from the Line card

Go to Mobile Network → End users in the BrandVNO portal.

Find the relevant Line and click the ⋯ (three-dots) menu on the Line card and click 'Port-out request'.

## 2. Confirm delivery channels of the port-out info

When selected, a confirmation modal appears. The **account number** and **port-out PIN** will be delivered to the end user's associated phone number (via SMS) and/or email address depending on availability.

## 3. Send and confirm

Click 'Send' in the confirmation modal.

A brief confirmation message appears at the bottom of the page to indicate the request was submitted.

For an auditable record, scroll to the History section of the End Users page. You'll see a timeline item labeled 'Port-out info requested.'

- You can filter events to quickly find it (e.g., use the Port-out filter and/or Phone number filter).
- The entry includes who performed the action and when, which is helpful for support follow-ups.

---

**Tip:** You can preview the exact content of the SMS sent for a port-out request in the **Multi-channel** tab of the **Notifications** section.`,
      es: `Disponible solo para líneas de EE. UU.

---

## 1. Abre la solicitud de Port-out desde la tarjeta de Línea

Ve a Red Móvil → Usuarios finales en el portal de BrandVNO.

Encuentra la Línea relevante y haz clic en el menú ⋯ (tres puntos) en la tarjeta de Línea y haz clic en 'Solicitud de port-out'.

## 2. Confirma los canales de entrega de la información de port-out

Al seleccionar, aparece un modal de confirmación. El **número de cuenta** y el **PIN de port-out** se entregarán al número de teléfono asociado del usuario final (vía SMS) y/o dirección de correo electrónico según la disponibilidad.

## 3. Enviar y confirmar

Haz clic en 'Enviar' en el modal de confirmación.

Aparece un breve mensaje de confirmación en la parte inferior de la página para indicar que la solicitud fue enviada.

Para un registro auditable, desplázate a la sección de Historial de la página de Usuarios Finales. Verás un elemento de línea de tiempo etiquetado como 'Información de port-out solicitada.'

- Puedes filtrar eventos para encontrarlo rápidamente (por ejemplo, usa el filtro de Port-out y/o filtro de Número de teléfono).
- La entrada incluye quién realizó la acción y cuándo, lo cual es útil para seguimientos de soporte.

---

**Consejo:** Puedes previsualizar el contenido exacto del SMS enviado para una solicitud de port-out en la pestaña **Multi-canal** de la sección de **Notificaciones**.`
    },
    status: "published",
    order: 1,
    channel: "both",
    sourceUrl: {
      en: "https://help.brandvno.com/en/articles/12002481-how-to-generate-info-for-a-port-out-request",
      es: "https://help.brandvno.com/es/articles/12002481-como-generar-informacion-para-solicitar-port-out"
    },
    updatedAt: "2025-08-01T00:00:00Z",
    createdAt: "2025-08-01T00:00:00Z"
  },
  {
    id: "ha-5",
    slug: "m2m-dashboards",
    category: "analytics",
    categorySlug: "analytics",
    categoryIcon: "trending-up",
    title: {
      en: "M2M Dashboards",
      es: "M2M Dashboards"
    },
    summary: {
      en: "An operational and strategic overview of your M2M brand",
      es: "Una visión general operativa y estratégica de su marca M2M"
    },
    content: {
      en: `M2M dashboards are designed primarily for specialists, coordinators, and managers, and provide an operational and strategic overview of your M2M brand. They allow you to analyze the health and growth of your business, and enable effective decision making.

Example use cases include weekly business growth updates, Line activation and deactivation history, analyzing consumption monitoring, Plan utilization and more.

To find M2M dashboards, log into the portal, click **Analytics**, and under **Dashboards** select **M2M**.

---

## Navigating the dashboards

### Dashboard tabs
At the top of the page, you'll find five tabs, each leading to a different dashboard: Summary, Lines, Consumption, Malicious Use and Data consumption monitoring.

### Terms glossary
In the top right corner of the page, you'll find a button labeled **Terms glossary**. This glossary provides definitions for each metric or KPI used within the M2M dashboards.

### Date filters
By adjusting the date filter located just below the dashboard tabs, all the widgets below will update to display data only for the selected time period.

### Cross filtering
Cross-filtering is a dynamic and interactive feature that enhances data exploration by allowing users to click a specific data point within a graph to filter surrounding graphs.

---

## Summary dashboard

The Summary dashboard gives an overview of key information regarding SIM availability, SIM orders, activations, plan expirations and Line status. Key questions answered:

- How many available SIMs do I have?
- Are there any plans expiring soon?
- Are there lines exceeding 90% utilization?
- How many new SIMs have been activated in the last 10 days?
- What percentage of SIMs received have been activated?

### Widgets
- **Lines by status** - Distribution of all existing lines across different statuses.
- **Consumed vs available data** - Comparison between consumed data and available data for active plans.
- **SIM availability by SIM order** - Graph displays SIM orders along with the number of SIMs available for each order.

---

## Lines dashboard

Overview of the health of your M2M brand. Key questions answered:

- How many lines are active?
- How many activations/deactivations over time?
- Is my brand growing as expected?
- How are lines geographically distributed?

### Widgets
- **Lines by status** - Distribution of lines across different statuses.
- **Activations over time** - Maps number of activations over time.
- **Deactivations over time** - Maps number of deactivations over time.
- **Consuming lines** - Number of consuming lines over measurement period.
- **Line distribution by state** - Active lines displayed on a map and bar graph.

---

## Consumption dashboard

Overview of daily data consumption, plan utilization and consumption patterns.

### Widgets
- **Daily consumption** - Daily MBs consumed in the selected period.
- **Hourly Consumption** - A heat map showing consumption distribution per hour of the week.

---

## Malicious Use dashboard

Overview of lines consuming data maliciously.

### Widgets
- **Lines connected by device manufacturer** - Number of lines per device manufacturer.
- **Lines connected by device model** - Number of lines per device model.
- **ICCID details** - List of Lines with maliciously consumed data.

---

## Line Consumption Monitoring

Periodic consuming Lines monitoring (hourly by default, configurable via OXIO_LINE_SYNC_INTERVAL_MINUTES).

### Widgets
- **Consuming Lines per 15-Minute Timeslot** - Number of consuming Lines per interval.
- **Consuming Lines by Top 10 States** - Today's consuming Lines of the Top 10 states.

---

## Reporting

Dashboards include two types of report generating buttons:
- **Widget reports** - Generate a report reflecting data displayed in a widget.
- **Dashboard reports** - Independent reports available for download as CSV files.

| Dashboard | Report | Description |
|-----------|--------|-------------|
| Lines | All Lines | Detailed information on all lines within your brand |
| Lines | Line activations | All lines with activation dates and current status |
| Lines | Line deactivations | All lines with deactivation dates and current status |
| Consumption | Monthly consumption per Line | MB consumed per plan, per month for each ICCID |
| Consumption | Lines exceeding 90% utilization | Lines over 90% utilization on current plan |

Each report has a limit of 10,000 entries.`,
      es: `Los dashboards M2M están diseñados principalmente para especialistas, coordinadores y gerentes, y proporcionan una visión general operativa y estratégica de su marca M2M. Le permiten analizar la salud y el crecimiento de su negocio, y facilitan la toma de decisiones efectivas.

Los casos de uso incluyen actualizaciones semanales de crecimiento del negocio, historial de activación y desactivación de Líneas, análisis de monitoreo de consumo, utilización de Planes y más.

Para encontrar los dashboards M2M, inicie sesión en el portal, haga clic en **Analítica** y en **Dashboards** seleccione **M2M**.

---

## Navegando los dashboards

### Pestañas del dashboard
En la parte superior de la página, encontrará cinco pestañas: Resumen, Líneas, Consumo, Uso Malicioso y Monitoreo de consumo de datos.

### Glosario de términos
En la esquina superior derecha encontrará un botón etiquetado **Glosario de términos** con definiciones para cada métrica o KPI.

### Filtros de fecha
Ajustando el filtro de fecha, todos los widgets se actualizarán para mostrar datos solo del período seleccionado.

### Filtrado cruzado
El filtrado cruzado permite hacer clic en un punto de datos dentro de un gráfico para filtrar los gráficos circundantes.

---

## Dashboard de Resumen

Visión general de la disponibilidad de SIMs, pedidos, activaciones, vencimientos de planes y estado de Líneas.

### Widgets
- **Líneas por estado** - Distribución de todas las líneas existentes.
- **Datos consumidos vs disponibles** - Comparación entre datos consumidos y disponibles para planes activos.
- **Disponibilidad de SIM por pedido** - Gráfico de pedidos de SIM con SIMs disponibles.

---

## Dashboard de Líneas

Visión general de la salud de su marca M2M.

### Widgets
- **Líneas por estado** - Distribución de líneas por estado.
- **Activaciones en el tiempo** - Número de activaciones en el tiempo.
- **Desactivaciones en el tiempo** - Número de desactivaciones en el tiempo.
- **Líneas consumidoras** - Número de líneas consumidoras en el período.
- **Distribución de líneas por estado** - Líneas activas en mapa y gráfico de barras.

---

## Dashboard de Consumo

Visión general del consumo diario de datos y patrones de consumo.

### Widgets
- **Consumo diario** - MBs consumidos diariamente en el período seleccionado.
- **Consumo por hora** - Mapa de calor mostrando distribución de consumo por hora.

---

## Dashboard de Uso Malicioso

Visión general de líneas con consumo malicioso de datos.

### Widgets
- **Líneas conectadas por fabricante** - Número de líneas por fabricante.
- **Líneas conectadas por modelo** - Número de líneas por modelo.
- **Detalles ICCID** - Lista de líneas con datos consumidos maliciosamente.

---

## Monitoreo de Consumo de Líneas

Monitoreo en tiempo casi real de Líneas consumidoras cada 15 minutos.

---

## Reportes

Los dashboards incluyen dos tipos de botones de generación de reportes. Los reportes se pueden descargar como archivos CSV. Cada reporte tiene un límite de 10,000 entradas.`
    },
    status: "published",
    order: 1,
    channel: "both",
    sourceUrl: {
      en: "https://help.brandvno.com/en/articles/10984812-m2m-dashboards",
      es: "https://help.brandvno.com/es/articles/10984812-m2m-dashboards"
    },
    updatedAt: "2025-08-01T00:00:00Z",
    createdAt: "2025-04-01T00:00:00Z"
  },
  {
    id: "ha-6",
    slug: "end-user-notifications",
    category: "notifications",
    categorySlug: "notifications",
    categoryIcon: "send",
    title: {
      en: "End-user Notifications",
      es: "Notificaciones de Usuario Final"
    },
    summary: {
      en: "Manage SMS and multi-channel messages to keep users informed about activity on their Line or account.",
      es: "Gestiona los mensajes SMS y multicanal para mantener informados a los usuarios sobre la actividad en su Línea o cuenta."
    },
    content: {
      en: `BrandVNO provides Brands the ability to manage certain aspects of notifications sent to their End Users, so they can be notified of events happening on their Line or account. There are currently two types of notifications available: *SMS* and *Multi-channel*.

---

## Multi-channel notifications

These end-user notifications are based on various available triggers (line activation, portability failure, etc.). They are configured for either SMS and email channels (or both), and by country and language. Brands are able to enable or disable notifications as desired, except for those that are flagged as *Required* for legal or functioning reasons.

Currently, only pre-defined templates are available and their content cannot be edited. A future release will allow Brands to customize templates for each trigger.

---

## SMS notifications

These notifications are only sent via SMS to End Users for the available triggers, and are agnostic to country (i.e., the same notification is sent regardless of country or language). The templates can be defined directly from the BrandVNO portal.

In the future, functionality found on this page will be migrated to the *Multi-channel* page and framework.`,
      es: `BrandVNO proporciona a las Marcas la capacidad de gestionar ciertos aspectos de las notificaciones enviadas a sus Usuarios Finales, para que puedan ser notificados de eventos que ocurren en su Línea o cuenta. Actualmente hay dos tipos de notificaciones disponibles: *SMS* y *Multi-canal*.

---

## Notificaciones multi-canal

Estas notificaciones de usuario final se basan en varios disparadores disponibles (activación de línea, fallo de portabilidad, etc.). Se configuran para canales de SMS y correo electrónico (o ambos), y por país e idioma. Las Marcas pueden habilitar o deshabilitar las notificaciones según lo deseen, excepto aquellas marcadas como *Requeridas* por razones legales o de funcionamiento.

Actualmente, solo están disponibles plantillas predefinidas y su contenido no puede ser editado. Una versión futura permitirá a las Marcas personalizar plantillas para cada disparador.

---

## Notificaciones SMS

Estas notificaciones solo se envían por SMS a los Usuarios Finales para los disparadores disponibles, y son agnósticas al país (es decir, se envía la misma notificación independientemente del país o idioma). Las plantillas se pueden definir directamente desde el portal de BrandVNO.

En el futuro, la funcionalidad encontrada en esta página se migrará a la página y marco *Multi-canal*.`
    },
    status: "published",
    order: 1,
    channel: "both",
    sourceUrl: {
      en: "https://help.brandvno.com/en/articles/11951269-end-user-notifications",
      es: "https://help.brandvno.com/es/articles/11951269-notificaciones-de-usuario-final"
    },
    updatedAt: "2025-08-01T00:00:00Z",
    createdAt: "2025-08-01T00:00:00Z"
  },
  {
    id: "ha-7",
    slug: "how-to-view-enable-disable-end-user-notifications",
    category: "notifications",
    categorySlug: "notifications",
    categoryIcon: "send",
    title: {
      en: "How to view and enable/disable End-user notifications",
      es: "Cómo ver y activar/desactivar las notificaciones para el Usuario Final"
    },
    summary: {
      en: "Instructions for viewing and managing your end user messaging",
      es: "Instrucciones para ver y administrar la mensajería de Usuario Final"
    },
    content: {
      en: `## 1. Go to Notifications page > Multi-channel section

Notifications are grouped by category and named according to the event that triggers them. Each notification card also displays the logic for what triggers the notification, the channel it is sent through, who receives it and the flag of the countries for which it is configured.

Search bar or filters can be used to refine the list.

## 2. Click a notification title or the 'View notification details' action to open the details drawer

Click on any notification to see its detailed configuration.

## 3. View more details of the notification

From the drawer, you will be able to view the different properties of the notification, such as:

- Name/trigger
- Countries for which it is enabled
- Channels for which it is setup
- Recipients list
- Preview of the notification template per country/language (includes Brand logo and relevant content)

Currently, only pre-defined templates are available and their content cannot be edited. A future release will allow Brands to customize templates for each trigger.

## 4. Click the toggle to enable/disable the notification (Manager role only)

Once Brand assets are properly configured, eligible notifications can be turned on or off for a given country.

> Brand assets such as logo and URLs for links found in notifications must be configured prior to the enabling of notifications. Please contact your Customer Success Manager for details on setup.

Some notifications are flagged as *Required* for legal or functional reasons, and cannot be disabled as a result.`,
      es: `## 1. Ir a la página de Notificaciones > sección Multi-canal

Las notificaciones están agrupadas por categoría y nombradas según el evento que las activa. Cada tarjeta de notificación también muestra la lógica de lo que activa la notificación, el canal por el que se envía, quién la recibe y la bandera de los países para los que está configurada.

Se puede usar la barra de búsqueda o los filtros para refinar la lista.

## 2. Haz clic en el título de una notificación o en la acción 'Ver detalles de notificación' para abrir el panel de detalles

Haz clic en cualquier notificación para ver su configuración detallada.

## 3. Ver más detalles de la notificación

Desde el panel, podrás ver las diferentes propiedades de la notificación, como:

- Nombre/disparador
- Países para los que está habilitada
- Canales para los que está configurada
- Lista de destinatarios
- Vista previa de la plantilla de notificación por país/idioma (incluye logo de Marca y contenido relevante)

Actualmente, solo están disponibles plantillas predefinidas y su contenido no puede ser editado. Una versión futura permitirá a las Marcas personalizar plantillas para cada disparador.

## 4. Haz clic en el interruptor para activar/desactivar la notificación (solo rol de Gerente)

Una vez que los activos de la Marca estén correctamente configurados, las notificaciones elegibles se pueden activar o desactivar para un país determinado.

> Los activos de la Marca como el logo y las URLs para los enlaces encontrados en las notificaciones deben configurarse antes de la habilitación de las notificaciones. Contacta a tu Gerente de Éxito del Cliente para detalles sobre la configuración.

Algunas notificaciones están marcadas como *Requeridas* por razones legales o funcionales, y como resultado no pueden ser deshabilitadas.`
    },
    status: "published",
    order: 2,
    channel: "both",
    sourceUrl: {
      en: "https://help.brandvno.com/en/articles/11951673-how-to-view-and-enable-disable-end-user-notifications",
      es: "https://help.brandvno.com/es/articles/11951673-como-ver-y-activar-desactivar-las-notificaciones-para-el-usuario-final"
    },
    updatedAt: "2025-08-01T00:00:00Z",
    createdAt: "2025-08-01T00:00:00Z"
  },
  ...oxioSupportArticles
];

const knowledgeDocChannels = new Map<string, "internal" | "external" | "both">();
const activeKnowledgeDocs = new Set<string>();
function initKnowledgeDocs() {
  const dir = path.join(process.cwd(), "attached_assets");
  if (fs.existsSync(dir)) {
    const files = fs.readdirSync(dir);
    const textExts = ['.yaml', '.yml', '.json', '.txt', '.csv', '.md'];
    files.forEach(f => {
      const ext = path.extname(f).toLowerCase();
      if (textExts.includes(ext) && !isPrivateKnowledgeFilename(f)) {
        activeKnowledgeDocs.add(f);
        knowledgeDocChannels.set(f, "internal");
      }
    });
  }
}
initKnowledgeDocs();

// Task #325: expose the "Active (Feeding AI)" knowledge-doc registry so the
// RFI/RFQ tender workspace can default its per-tender knowledge sources to the
// same set the CMS Docs panel manages, and read the underlying text for
// answer generation. These are intentionally read-only getters — global
// Feeding-AI management stays owned by this module.
const KNOWLEDGE_TEXT_EXTS = ['.yaml', '.yml', '.json', '.txt', '.csv', '.md'];
// Binary doc formats whose text we can extract on demand (product guides,
// presentations exported to pdf, API-doc decks, spreadsheets). These are not
// plain-text but are still usable as AI knowledge sources via server-side
// extractors (mammoth/xlsx) or inline-PDF extraction.
const KNOWLEDGE_EXTRACTABLE_EXTS = [...KNOWLEDGE_TEXT_EXTS, '.pdf', '.docx', '.doc', '.xlsx', '.xls'];

export function isAssetExtractable(filename: string): boolean {
  return !isPrivateKnowledgeFilename(filename) &&
    KNOWLEDGE_EXTRACTABLE_EXTS.includes(path.extname(filename).toLowerCase());
}

export function getActiveKnowledgeDocNames(): string[] {
  return Array.from(activeKnowledgeDocs).filter((filename) => !isPrivateKnowledgeFilename(filename));
}

export function isKnowledgeDocActive(filename: string): boolean {
  return !isPrivateKnowledgeFilename(filename) && activeKnowledgeDocs.has(filename);
}

export function listAttachedAssetFiles(): Array<{ filename: string; size: number; type: string; active: boolean; textReadable: boolean; extractable: boolean }> {
  const dir = path.join(process.cwd(), "attached_assets");
  if (!fs.existsSync(dir)) return [];
  const extTypeMap: Record<string, string> = {
    '.pdf': 'pdf', '.yaml': 'yaml', '.yml': 'yaml', '.json': 'json',
    '.xlsx': 'xlsx', '.png': 'png', '.jpg': 'jpg', '.jpeg': 'jpg',
    '.md': 'md', '.txt': 'txt', '.csv': 'csv',
  };
  return fs.readdirSync(dir).filter((filename) => !isPrivateKnowledgeFilename(filename)).map((filename) => {
    const ext = path.extname(filename).toLowerCase();
    let size = 0;
    try { size = fs.statSync(path.join(dir, filename)).size; } catch {}
    return {
      filename,
      size,
      type: extTypeMap[ext] || 'other',
      active: activeKnowledgeDocs.has(filename),
      textReadable: KNOWLEDGE_TEXT_EXTS.includes(ext),
      extractable: KNOWLEDGE_EXTRACTABLE_EXTS.includes(ext),
    };
  });
}

export function readAttachedAssetText(filename: string, maxChars = 200_000): string | null {
  // Guard against path traversal: only a bare filename inside attached_assets.
  if (!filename || filename.includes("/") || filename.includes("\\") || filename.includes("..")) return null;
  if (isPrivateKnowledgeFilename(filename)) return null;
  const ext = path.extname(filename).toLowerCase();
  if (!KNOWLEDGE_TEXT_EXTS.includes(ext)) return null;
  const filePath = path.join(process.cwd(), "attached_assets", filename);
  if (!fs.existsSync(filePath)) return null;
  try {
    return fs.readFileSync(filePath, "utf-8").slice(0, maxChars);
  } catch {
    return null;
  }
}

const helpCategories: HelpCategory[] = [
  { id: "cat-1", slug: "sims", name: { en: "SIMs", es: "SIMs" }, icon: "sim-card", articleCount: 3, order: 1 },
  { id: "cat-2", slug: "end-users", name: { en: "End Users", es: "Usuarios Finales" }, icon: "users", articleCount: 1, order: 2 },
  { id: "cat-3", slug: "analytics", name: { en: "Analytics", es: "Reportes" }, icon: "trending-up", articleCount: 1, order: 3 },
  { id: "cat-4", slug: "notifications", name: { en: "Notifications", es: "Notificaciones" }, icon: "send", articleCount: 2, order: 4 },
  ...oxioSupportCategories
];

export const helpArticlesRouter = Router();

// Explicit adapter for editorial import; does not grant anonymous access to
// the Help Center or its authenticated metadata and operations.
export function getWebsiteHelpSource(id: string) {
  return helpArticles.find(article => article.id === id) || null;
}

function canReadHelpArticle(req: any, article: HelpArticle): boolean {
  return !isOwnerOnlyCmsArticle(article) || getEffectiveRole(req) === "owner";
}

helpArticlesRouter.get("/public/categories", requireBasicAuth, async (_req, res) => {
  try {
    const publishedSupport = helpArticles.filter(a => !isOwnerOnlyCmsArticle(a) && a.status === "published" && (a.channel === "support_page" || a.channel === "both"));
    const cats = helpCategories.map(c => ({
      ...c,
      articleCount: publishedSupport.filter(a => a.categorySlug === c.slug).length
    })).filter(c => c.articleCount > 0);
    res.json(cats);
  } catch (error: any) {
    res.status(500).json({ error: "Failed to fetch categories", message: error.message });
  }
});

helpArticlesRouter.get("/public/articles", requireBasicAuth, async (req, res) => {
  try {
    const { category, lang, search } = req.query;
    let filtered = helpArticles.filter(a => !isOwnerOnlyCmsArticle(a) && a.status === "published" && (a.channel === "support_page" || a.channel === "both"));
    if (category && category !== "all") {
      filtered = filtered.filter(a => a.categorySlug === category);
    }
    if (search && typeof search === "string" && search.trim()) {
      const q = search.toLowerCase();
      const l = (lang as string) || "en";
      filtered = filtered.filter(a =>
        a.title[l as "en" | "es"]?.toLowerCase().includes(q) ||
        a.summary[l as "en" | "es"]?.toLowerCase().includes(q) ||
        a.slug.toLowerCase().includes(q)
      );
    }
    res.json(filtered);
  } catch (error: any) {
    res.status(500).json({ error: "Failed to fetch articles", message: error.message });
  }
});

helpArticlesRouter.get("/public/articles/:id", requireBasicAuth, async (req, res) => {
  try {
    const article = helpArticles.find(a => !isOwnerOnlyCmsArticle(a) && a.id === req.params.id && a.status === "published" && (a.channel === "support_page" || a.channel === "both"));
    if (!article) {
      return res.status(404).json({ error: "Article not found" });
    }
    res.json(article);
  } catch (error: any) {
    res.status(500).json({ error: "Failed to fetch article", message: error.message });
  }
});

helpArticlesRouter.post("/public/ask-ai", requireBasicAuth, async (req, res) => {
  try {
    const { question, lang = "en" } = req.body;
    if (!question || typeof question !== "string" || question.trim().length < 3) {
      return res.status(400).json({ error: "Please provide a question (at least 3 characters)" });
    }

    const sanitizedQuestion = question.trim().slice(0, 1000);
    const result = await askTaasAssistant(sanitizedQuestion);
    res.json({ answer: result.answer, threadId: result.threadId, source: "taas-assistant" });
  } catch (error: any) {
    console.error("Support page AI error:", error);
    res.status(500).json({ error: "Failed to generate answer", message: error.message });
  }
});

// ---------------------------------------------------------------------------
// Task #767: surface published walkthrough-generated CMS articles in the
// Help Center. The CMS holds the canonical draft→review→publish workflow;
// once a walkthrough article is published (and its channel targets the Help
// Center) we merge it into the help article list with role-based visibility.
// ---------------------------------------------------------------------------

interface WalkthroughCmsRow {
  id: string;
  title: string;
  summary: string | null;
  content: string;
  audience_role: string;
  category: string | null;
  channel: string | null;
  created_at: string;
  updated_at: string;
  // Task #768: route/feature provenance joined from the source scenario/run
  feature_area: string | null;
  scenario_slug: string | null;
  run_routes: string[] | null;
  scenario_steps: Array<{ path?: string }> | null;
  video_asset_id: string | null;
}

// Task #768: walkthrough help-articles carry route mapping + deep-link info.
export interface WalkthroughHelpArticle extends HelpArticle {
  walkthrough: true;
  featureArea: string | null;
  routes: string[];
  videoAssetId: string | null;
  /** Role-gated "Try it now" target — null when the reader can't open any documented route. */
  tryItPath: string | null;
}

function walkthroughAudienceVisible(audienceRole: string, effectiveRole: string): boolean {
  return walkthroughCatalogAudienceVisible(audienceRole, effectiveRole);
}

/**
 * Reader-facing audience targeting is intentionally separate from route
 * authorization. A reader may be allowed to read a guide but still be unable
 * to launch one or more of the documented routes.
 */
export function walkthroughCatalogAudienceVisible(audienceRole: string, effectiveRole: string): boolean {
  return roleCanViewWalkthroughAudience(effectiveRole, audienceRole);
}

interface WalkthroughCatalogRow {
  scenario_id: string;
  slug: string;
  scenario_title: string;
  description: string | null;
  role: string;
  feature_area: string;
  steps: Array<{ label?: string; path?: string; caption?: string }> | null;
  is_active: boolean;
  run_id: string | null;
  run_status: string | null;
  run_version: number | null;
  superseded: boolean | null;
  video_asset_id: string | null;
  screenshot_asset_ids: string[] | null;
  routes: string[] | null;
  finished_at: string | null;
  article_id: string | null;
  article_title: string | null;
  summary: string | null;
  content: string | null;
  audience_role: string | null;
  article_status: string | null;
  article_updated_at: string | null;
  source_run_id: string | null;
  source_run_status: string | null;
  source_run_version: number | null;
  source_video_asset_id: string | null;
  source_screenshot_asset_ids: string[] | null;
  source_routes: string[] | null;
  source_finished_at: string | null;
}

// Dedicated catalog. Admins/owners receive every scenario and lifecycle state;
// other readers receive only active, published, audience-authorized entries.
helpArticlesRouter.get("/walkthroughs", requireAuth, async (req, res) => {
  try {
    const role = getEffectiveRole(req as any) || "user";
    const isAdmin = role === "admin" || role === "owner";
    const { sessionPool } = await import("@shared/db");
    const result = await sessionPool.query<WalkthroughCatalogRow>(
      `SELECT s.id AS scenario_id, s.slug, s.title AS scenario_title, s.description,
              s.role, s.feature_area, s.steps, s.is_active,
              latest_r.id AS run_id, latest_r.status AS run_status, latest_r.version AS run_version,
              latest_r.superseded, latest_r.video_asset_id, latest_r.screenshot_asset_ids, latest_r.routes,
              latest_r.finished_at::text AS finished_at,
              a.id AS article_id, a.title AS article_title, a.summary, a.content,
              a.audience_role, a.status AS article_status,
              a.updated_at::text AS article_updated_at, a.source_run_id,
              source_r.status AS source_run_status, source_r.version AS source_run_version,
              source_r.video_asset_id AS source_video_asset_id,
              source_r.screenshot_asset_ids AS source_screenshot_asset_ids,
              source_r.routes AS source_routes,
              source_r.finished_at::text AS source_finished_at
         FROM walkthrough_scenarios s
         LEFT JOIN LATERAL (
           SELECT * FROM walkthrough_runs wr
            WHERE wr.scenario_id = s.id
            ORDER BY wr.version DESC, wr.created_at DESC LIMIT 1
          ) latest_r ON true
         LEFT JOIN LATERAL (
           SELECT * FROM cms_articles ca
            WHERE ca.origin = 'walkthrough' AND ca.source_scenario_id = s.id
              AND ($1::boolean OR ca.status = 'published')
            ORDER BY ca.updated_at DESC LIMIT 1
         ) a ON true
         LEFT JOIN walkthrough_runs source_r ON source_r.id = a.source_run_id
        ORDER BY s.sort_order, s.title`,
      [isAdmin],
    );
    const now = Date.now();
    const items = result.rows
      .filter((row) => isAdmin || (
        row.is_active &&
        row.article_status === "published" &&
        walkthroughCatalogAudienceVisible(row.audience_role || "all", role)
      ))
      .map((row) => {
        const steps = Array.isArray(row.steps) ? row.steps : [];
        // Admin catalog entries intentionally describe the latest lifecycle
        // run. Reader entries are pinned to the capture used by the currently
        // published canonical article, even when a newer run exists.
        const capture = selectWalkthroughCatalogCapture(
          isAdmin,
          {
            routes: row.routes,
            finishedAt: row.finished_at,
            videoAssetId: row.video_asset_id,
            screenshotAssetIds: row.screenshot_asset_ids,
          },
          {
            routes: row.source_routes,
            finishedAt: row.source_finished_at,
            videoAssetId: row.source_video_asset_id,
            screenshotAssetIds: row.source_screenshot_asset_ids,
          },
        );
        const captureRoutes = capture.routes;
        const captureFinishedAt = capture.finishedAt;
        const captureVideoAssetId = capture.videoAssetId;
        const captureScreenshotAssetIds = capture.screenshotAssetIds;
        const rawRoutes = Array.isArray(captureRoutes) ? captureRoutes : [];
        const routes = Array.from(new Set(rawRoutes.map(normalizeAppPath)));
        const captureAgeDays = captureFinishedAt
          ? Math.floor((now - new Date(captureFinishedAt).getTime()) / 86_400_000)
          : null;
        const outOfDate = !!row.run_id && !!row.source_run_id && row.run_id !== row.source_run_id;
        const freshness = outOfDate || (captureAgeDays !== null && captureAgeDays > 90)
          ? "stale"
          : row.finished_at ? "fresh" : "uncaptured";
        const lifecycle = row.article_status || (row.run_status === "ready" ? "unpublished" : row.run_status || "not_captured");
        return {
          id: row.article_id ? `cms-${row.article_id}` : `scenario-${row.scenario_id}`,
          cmsArticleId: row.article_id,
          scenarioId: row.scenario_id,
          slug: row.slug,
          title: { en: row.article_title || row.scenario_title, es: row.article_title || row.scenario_title },
          summary: { en: row.summary || row.description || "", es: row.summary || row.description || "" },
          content: { en: row.content || "", es: row.content || "" },
          category: "Walkthroughs",
          categorySlug: "walkthroughs",
          categoryIcon: "clapperboard",
          status: row.article_status || "draft",
          order: 0,
          sourceUrl: { en: "", es: "" },
          createdAt: captureFinishedAt || row.article_updated_at || new Date(0).toISOString(),
          updatedAt: row.article_updated_at || captureFinishedAt || new Date(0).toISOString(),
          walkthrough: true,
          featureArea: row.feature_area,
          audience: row.audience_role || "all",
          isActive: row.is_active,
          videoAssetId: captureVideoAssetId,
          screenshotAssetIds: Array.isArray(captureScreenshotAssetIds) ? captureScreenshotAssetIds : [],
          routes,
          tryItPath: pickTryItPath(role, routes),
          steps: steps.map((step, index) => {
            const route = normalizeAppPath(step.path || "/");
            const launchAuthorized = roleCanAccessPath(role, route);
            return {
              label: step.label || `Step ${index + 1}`,
              caption: step.caption || "",
              path: route,
              screenshotAssetId: captureScreenshotAssetIds?.[index] || null,
              launchAuthorized,
              restrictedReason: launchAuthorized
                ? null
                : `Your ${role} role can read this walkthrough but cannot open ${route}. Ask an administrator for the required application role.`,
            };
          }),
          adminActions: isAdmin ? {
            capture: `/admin/walkthroughs`,
            regenerate: `/admin/walkthroughs`,
            review: row.article_id ? `/admin/cms/edit/${row.article_id}` : null,
            publish: row.article_id ? `/admin/cms/edit/${row.article_id}` : null,
          } : null,
          ...(isAdmin ? {
            lifecycle,
            freshness,
            captureAgeDays,
            runStatus: row.run_status,
            runVersion: row.run_version,
            superseded: !!row.superseded || outOfDate,
          } : {}),
        };
      });
    res.json(items);
  } catch (error: any) {
    res.status(500).json({ error: "Failed to fetch walkthrough catalog", message: error.message });
  }
});

async function getPublishedWalkthroughHelpArticles(effectiveRole: string): Promise<WalkthroughHelpArticle[]> {
  const { sessionPool } = await import("@shared/db");
  const r = await sessionPool.query<WalkthroughCmsRow>(
    `SELECT a.id, a.title, a.summary, a.content, a.audience_role, a.category, a.channel,
            a.created_at::text AS created_at, a.updated_at::text AS updated_at,
            s.feature_area, s.slug AS scenario_slug, s.steps AS scenario_steps,
            r.routes AS run_routes, r.video_asset_id
       FROM cms_articles a
       LEFT JOIN walkthrough_scenarios s ON s.id = a.source_scenario_id
       LEFT JOIN walkthrough_runs r ON r.id = a.source_run_id
      WHERE a.origin = 'walkthrough' AND a.status = 'published'
        AND COALESCE(a.channel, 'help_center') IN ('help_center', 'both')
      ORDER BY a.updated_at DESC`,
  );
  return r.rows
    .filter((a) => walkthroughAudienceVisible(a.audience_role, effectiveRole))
    .map((a, idx) => {
      const text = { en: a.content, es: a.content, fr: a.content } as any;
      const title = { en: a.title, es: a.title, fr: a.title } as any;
      const summary = { en: a.summary || "", es: a.summary || "", fr: a.summary || "" } as any;
      // Route provenance: prefer the run's captured routes, fall back to the
      // scenario's step paths (covers legacy runs recorded before routes were stored).
      const rawRoutes = Array.isArray(a.run_routes) && a.run_routes.length > 0
        ? a.run_routes
        : (Array.isArray(a.scenario_steps) ? a.scenario_steps.map((st) => st?.path).filter((p): p is string => typeof p === "string" && !!p) : []);
      const routes = Array.from(new Set(rawRoutes.map(normalizeAppPath)));
      return {
        id: `cms-${a.id}`,
        slug: a.scenario_slug || a.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
        category: "Walkthroughs",
        categorySlug: "walkthroughs",
        categoryIcon: "clapperboard",
        title,
        summary,
        content: text,
        status: "published" as const,
        order: 1000 + idx,
        channel: (a.channel === "both" ? "both" : "help_center") as HelpArticle["channel"],
        sourceUrl: { en: "", es: "" },
        updatedAt: a.updated_at,
        createdAt: a.created_at,
        walkthrough: true as const,
        featureArea: a.feature_area,
        routes,
        videoAssetId: a.video_asset_id,
        tryItPath: pickTryItPath(effectiveRole, routes),
      };
    });
}

// ---------------------------------------------------------------------------
// Task #768: route → walkthrough-article mapping.
// GET /api/help/walkthroughs/for-route?path=/admin/line-management
// Returns published walkthrough articles whose captured routes match the
// given app route, already filtered by the requester's effective role. Used
// by the contextual "Watch how this works" hint and the TaaS help pill.
// ---------------------------------------------------------------------------
helpArticlesRouter.get("/walkthroughs/for-route", requireAuth, async (req, res) => {
  try {
    const rawPath = typeof req.query.path === "string" ? req.query.path : "/";
    const currentPath = normalizeAppPath(rawPath);
    const role = getEffectiveRole(req as any) || "user";
    let all: WalkthroughHelpArticle[] = [];
    try {
      all = await getPublishedWalkthroughHelpArticles(role);
    } catch (err: any) {
      console.warn("[help] walkthrough for-route lookup failed:", err?.message ?? err);
    }
    const matches = all
      .filter((a) => a.routes.some((r) => pathMatchesRoute(currentPath, r)))
      .map((a) => ({
        id: a.id,
        slug: a.slug,
        title: a.title,
        summary: a.summary,
        featureArea: a.featureArea,
        videoAssetId: a.videoAssetId,
        tryItPath: a.tryItPath,
        routes: a.routes,
        articlePath: `/help-center?article=${encodeURIComponent(a.id)}`,
        updatedAt: a.updatedAt,
      }));
    res.json({ path: currentPath, matches });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to map route to walkthroughs", message: error.message });
  }
});

helpArticlesRouter.get("/categories", requireAuth, async (req, res) => {
  try {
      const cats = helpCategories.map(c => ({
      ...c,
        articleCount: helpArticles.filter(a => canReadHelpArticle(req, a) && a.categorySlug === c.slug && a.status === "published").length
    }));
    try {
      const wt = await getPublishedWalkthroughHelpArticles(getEffectiveRole(req as any) || "user");
      if (wt.length > 0) {
        cats.push({
          id: "walkthroughs",
          slug: "walkthroughs",
          name: { en: "Walkthroughs", es: "Guías paso a paso" },
          icon: "clapperboard",
          articleCount: wt.length,
          order: 99,
        });
      }
    } catch (err: any) {
      console.warn("[help] walkthrough category merge failed:", err?.message ?? err);
    }
    res.json(cats);
  } catch (error: any) {
    res.status(500).json({ error: "Failed to fetch help categories", message: error.message });
  }
});

helpArticlesRouter.post("/articles", requireAdmin, async (req, res) => {
  try {
    const article = req.body;
    const newArticle: HelpArticle = {
      ...article,
      id: `ha-${helpArticles.length + 1}`,
      category: article.categorySlug || "general",
      categoryIcon: "file-text",
      order: helpArticles.length + 1,
      channel: article.channel || "help_center",
      sourceUrl: { en: "", es: "" },
      updatedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    };
    helpArticles.push(newArticle);
    res.status(201).json(newArticle);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
});

helpArticlesRouter.get("/articles", requireAuth, async (req, res) => {
  try {
    const { category, status, lang, search } = req.query;
    let filtered = helpArticles.filter((article) => canReadHelpArticle(req, article));
    try {
      filtered = filtered.concat(await getPublishedWalkthroughHelpArticles(getEffectiveRole(req as any) || "user"));
    } catch (err: any) {
      console.warn("[help] walkthrough article merge failed:", err?.message ?? err);
    }
    if (category && category !== "all") {
      filtered = filtered.filter(a => a.categorySlug === category);
    }
    if (status && status !== "all") {
      filtered = filtered.filter(a => a.status === status);
    }
    if (req.query.channel && req.query.channel !== "all") {
      const ch = req.query.channel as string;
      filtered = filtered.filter(a => a.channel === ch || a.channel === "both");
    }
    if (search && typeof search === "string" && search.trim()) {
      const q = search.toLowerCase();
      const l = (lang as string) || "en";
      filtered = filtered.filter(a =>
        a.title[l as "en" | "es"]?.toLowerCase().includes(q) ||
        a.summary[l as "en" | "es"]?.toLowerCase().includes(q) ||
        a.slug.toLowerCase().includes(q)
      );
    }
    res.json(filtered);
  } catch (error: any) {
    res.status(500).json({ error: "Failed to fetch help articles", message: error.message });
  }
});

helpArticlesRouter.get("/articles/:id", requireAuth, async (req, res) => {
  try {
    let article = helpArticles.find(a => a.id === req.params.id);
    if (!article && req.params.id.startsWith("cms-")) {
      const wt = await getPublishedWalkthroughHelpArticles(getEffectiveRole(req as any) || "user");
      article = wt.find(a => a.id === req.params.id);
    }
    if (!article) {
      return res.status(404).json({ error: "Article not found" });
    }
    if (!canReadHelpArticle(req, article)) {
      return res.status(403).json({ error: "You are not authorized to view this article" });
    }
    res.json(article);
  } catch (error: any) {
    res.status(500).json({ error: "Failed to fetch help article", message: error.message });
  }
});

helpArticlesRouter.patch("/articles/:id", requireAdmin, async (req, res) => {
  try {
    const idx = helpArticles.findIndex(a => a.id === req.params.id);
    if (idx === -1) {
      return res.status(404).json({ error: "Article not found" });
    }
    const { title, summary, content, status, category, order } = req.body;
    const mergedClassification = {
      ...helpArticles[idx],
      ...req.body,
      category: category ?? helpArticles[idx].category,
      categorySlug: category ?? helpArticles[idx].categorySlug,
    };
    if (isOwnerOnlyCmsArticle(mergedClassification) && getEffectiveRole(req) !== "owner") {
      return res.status(403).json({ error: "BOSS documentation is owner-only" });
    }
    if (title) helpArticles[idx].title = { ...helpArticles[idx].title, ...title };
    if (summary) helpArticles[idx].summary = { ...helpArticles[idx].summary, ...summary };
    if (content) helpArticles[idx].content = { ...helpArticles[idx].content, ...content };
    if (status) helpArticles[idx].status = status;
    if (category) {
      helpArticles[idx].category = category;
      helpArticles[idx].categorySlug = category;
    }
    if (order !== undefined) helpArticles[idx].order = order;
    if (req.body.channel) helpArticles[idx].channel = req.body.channel;
    helpArticles[idx].updatedAt = new Date().toISOString();
    res.json(helpArticles[idx]);
  } catch (error: any) {
    res.status(500).json({ error: "Failed to update help article", message: error.message });
  }
});

helpArticlesRouter.post("/articles", requireAdmin, async (req, res) => {
  try {
    const { title, summary, content, category, status, order } = req.body;
    if (isOwnerOnlyCmsArticle(req.body) && getEffectiveRole(req) !== "owner") {
      return res.status(403).json({ error: "BOSS documentation is owner-only" });
    }
    const newArticle: HelpArticle = {
      id: `ha-${Date.now()}`,
      slug: (title?.en || "untitled").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
      category: category || "general",
      categorySlug: category || "general",
      categoryIcon: helpCategories.find(c => c.slug === category)?.icon || "file-text",
      title: title || { en: "", es: "" },
      summary: summary || { en: "", es: "" },
      content: content || { en: "", es: "" },
      status: status || "draft",
      order: order || helpArticles.length + 1,
      channel: req.body.channel || "help_center",
      sourceUrl: { en: "", es: "" },
      updatedAt: new Date().toISOString(),
      createdAt: new Date().toISOString()
    };
    helpArticles.push(newArticle);
    res.status(201).json(newArticle);
  } catch (error: any) {
    res.status(500).json({ error: "Failed to create help article", message: error.message });
  }
});

helpArticlesRouter.delete("/articles/:id", requireAdmin, async (req, res) => {
  try {
    const idx = helpArticles.findIndex(a => a.id === req.params.id);
    if (idx === -1) {
      return res.status(404).json({ error: "Article not found" });
    }
    helpArticles.splice(idx, 1);
    res.status(204).send();
  } catch (error: any) {
    res.status(500).json({ error: "Failed to delete help article", message: error.message });
  }
});

function getExternalDocumentContext(): string {
  const dir = path.join(process.cwd(), "attached_assets");
  const textExts = ['.yaml', '.yml', '.json', '.txt', '.csv', '.md'];
  let context = "";
  for (const filename of Array.from(activeKnowledgeDocs)) {
    if (isPrivateKnowledgeFilename(filename)) continue;
    const channel = knowledgeDocChannels.get(filename) || "internal";
    if (channel !== "external" && channel !== "both") continue;
    const ext = path.extname(filename).toLowerCase();
    if (!textExts.includes(ext)) continue;
    const filePath = path.join(dir, filename);
    if (!fs.existsSync(filePath)) continue;
    try {
      const content = fs.readFileSync(filePath, "utf-8");
      context += `\n\n--- Document: ${filename} ---\n${content.slice(0, 3000)}`;
    } catch {}
  }
  return context;
}

function getActiveDocumentContext(): string {
  const dir = path.join(process.cwd(), "attached_assets");
  const textExts = ['.yaml', '.yml', '.json', '.txt', '.csv', '.md'];
  let context = "";
  for (const filename of Array.from(activeKnowledgeDocs)) {
    if (isPrivateKnowledgeFilename(filename)) continue;
    const ext = path.extname(filename).toLowerCase();
    if (!textExts.includes(ext)) continue;
    const filePath = path.join(dir, filename);
    if (!fs.existsSync(filePath)) continue;
    try {
      const content = fs.readFileSync(filePath, "utf-8");
      context += `\n\n--- Document: ${filename} ---\n${content.slice(0, 3000)}`;
    } catch {}
  }
  return context;
}

helpArticlesRouter.post("/ask-ai", requireAuth, async (req, res) => {
  try {
    const { question, lang = "en", threadId } = req.body;
    if (!question || typeof question !== "string" || question.trim().length < 3) {
      return res.status(400).json({ error: "Please provide a question (at least 3 characters)" });
    }

    const sanitizedQuestion = question.trim().slice(0, 1000);
    const cleanQuestion = sanitizedQuestion.replace("[OXIOTAAS EXPERT MODE] ", "");

    const callerUser = (req.user as { id?: string; role?: string } | undefined) ?? undefined;
    const role = (getEffectiveRole(req) || callerUser?.role || "user") as AssistantRole;
    const userId = callerUser?.id || "anonymous";

    // Tool-calling planner step (Task #266): instead of stuffing a static
    // WNOC blob and regex-scraping for a lookup intent, we let Gemini decide
    // — using the shared registry — which tools (if any) to invoke. Every
    // invocation is role-gated and audited inside `executeTool`. The TaaS
    // Assistant then answers the user's free-form question with the gathered
    // tool output as live context.
    const tools = getAvailableTools(role, "global", "help-center");
    const functionDeclarations = toGeminiFunctionDeclarations(tools);
    const plannerSystem = `You are the planner for the Dot Help Center AI. Decide which tools (if any) to call so the downstream assistant can answer the user's question with real data. Call ONLY the tools that are strictly needed. Do NOT respond with prose. Available tools:\n${getToolsCatalogSummary(role, "global", "help-center")}`;

    const plannerContents: any[] = [
      { role: "user", parts: [{ text: cleanQuestion }] },
    ];

    let lookup: AssistantUserLookup | null = null;
    let topUsers: { tool: string; data: any } | null = null;
    const toolSummaries: string[] = [];
    const toolInvocations: Array<{
      name: string;
      success: boolean;
      message: string;
      needsConfirmation?: boolean;
      summary?: string;
    }> = [];

    if (functionDeclarations.length > 0) {
      const MAX_ITER = 2;
      for (let iter = 0; iter < MAX_ITER; iter++) {
        let planResp: any;
        try {
          planResp = await geminiPlanner.models.generateContent({
            model: "gemini-2.5-flash",
            contents: plannerContents,
            config: {
              systemInstruction: plannerSystem,
              tools: [{ functionDeclarations }],
            },
          });
        } catch (err: any) {
          console.warn("[Help AI] Planner call failed:", err?.message || err);
          break;
        }
        const fcalls: any[] = Array.isArray(planResp.functionCalls) ? planResp.functionCalls : [];
        if (fcalls.length === 0) break;
        plannerContents.push({
          role: "model",
          parts: fcalls.map((fc) => ({ functionCall: { name: fc.name, args: fc.args || {} } })),
        });
        const respParts: any[] = [];
        for (const fc of fcalls) {
          const result = await executeTool(
            fc.name,
            fc.args || {},
            { req, userId, role, userMessage: cleanQuestion },
            "help-center",
          );
          toolInvocations.push({
            name: fc.name,
            success: result.success,
            message: result.message,
            needsConfirmation: !!result.needsConfirmation,
            summary:
              result.needsConfirmation && result.data && typeof result.data === "object"
                ? ((result.data as any).summary as string | undefined)
                : undefined,
          });
          if (fc.name === "find_user" && result.data) {
            lookup = result.data as AssistantUserLookup;
            toolSummaries.push(summarizeLookupForPrompt(lookup));
          } else if (
            (fc.name === "top_platform_users" ||
              fc.name === "top_api_consumers" ||
              fc.name === "top_api_error_users") &&
            result.data
          ) {
            topUsers = { tool: fc.name, data: result.data };
            const dataStr = JSON.stringify(result.data, null, 2).slice(0, 4000);
            toolSummaries.push(`[Tool: ${fc.name}] ${result.message}\n${dataStr}`);
          } else {
            const dataStr = result.data
              ? JSON.stringify(result.data, null, 2).slice(0, 4000)
              : "(no data)";
            toolSummaries.push(
              `[Tool: ${fc.name}] ${result.message}\n${dataStr}`,
            );
          }
          respParts.push({
            functionResponse: {
              name: fc.name,
              response: {
                success: result.success,
                message: result.message,
                data: result.data ?? null,
                needsConfirmation: !!result.needsConfirmation,
              },
            },
          });
        }
        plannerContents.push({ role: "user", parts: respParts });
      }
    }

    const liveContext = toolSummaries.length > 0 ? toolSummaries.join("\n\n") : undefined;
    const result = await askTaasAssistant(
      cleanQuestion,
      threadId,
      undefined,
      liveContext,
    );
    res.json({
      answer: result.answer,
      threadId: result.threadId,
      source: "taas-assistant",
      lookup: lookup || undefined,
      topUsers: topUsers || undefined,
      toolInvocations,
    });
  } catch (error: any) {
    console.error("Help center AI Q&A error:", error);
    res.status(500).json({ error: "Failed to generate answer", message: error.message });
  }
});

// CPNI acknowledgement for the Help Center OXIOTAAS Expert (mirrors
// /api/ai-assistant/cpni-ack so the Reveal button works in both surfaces).
helpArticlesRouter.post("/cpni-ack", requireAuth, async (req, res) => {
  try {
    const callerUser = (req.user as { id?: string; role?: string } | undefined) ?? undefined;
    const role = (getEffectiveRole(req) || callerUser?.role || "user") as AssistantRole;
    if (role !== "agent" && role !== "admin" && role !== "owner") {
      return res.status(403).json({ error: "CPNI acknowledgement is not available for your role." });
    }
    const { targetUserId } = req.body || {};
    if (!targetUserId || typeof targetUserId !== "string") {
      return res.status(400).json({ error: "targetUserId is required" });
    }
    const expiresAt = setAssistantCpniAck(req, targetUserId);
    try {
      await logUserActivity(
        callerUser?.id || "anonymous",
        "ai_assistant_cpni_ack",
        "security",
        `Help Center CPNI ack granted for target user ${targetUserId}`,
        req,
        "user",
        targetUserId,
        { source: "help-center", targetUserId, expiresAt },
      );
    } catch { /* audit best-effort */ }
    await recordCpniAccess({
      req,
      actorId: callerUser?.id,
      actorType: "ai_assistant",
      targetSubscriberId: targetUserId,
      surface: "help-center-assistant",
    });
    res.json({ ok: true, targetUserId, expiresAt });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to record acknowledgement" });
  }
});

helpArticlesRouter.post("/cpni-clear", requireAuth, async (req, res) => {
  try {
    const { targetUserId } = req.body || {};
    clearAssistantCpniAck(req, typeof targetUserId === "string" ? targetUserId : undefined);
    res.json({ ok: true });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to clear acknowledgement" });
  }
});

helpArticlesRouter.get("/knowledge-docs", requireAdmin, async (_req, res) => {
  try {
    const dir = path.join(process.cwd(), "attached_assets");
    if (!fs.existsSync(dir)) {
      return res.json({ documents: [], activeCount: 0, totalCount: 0 });
    }
    const files = fs.readdirSync(dir);
    const extTypeMap: Record<string, string> = {
      '.pdf': 'pdf', '.yaml': 'yaml', '.yml': 'yaml', '.json': 'json',
      '.xlsx': 'xlsx', '.png': 'png', '.jpg': 'jpg', '.jpeg': 'jpg',
      '.md': 'md', '.txt': 'txt', '.csv': 'csv'
    };
    const documents = files.filter(filename => !isPrivateKnowledgeFilename(filename)).map(filename => {
      const filePath = path.join(dir, filename);
      const stats = fs.statSync(filePath);
      const ext = path.extname(filename).toLowerCase();
      return {
        filename,
        size: stats.size,
        type: extTypeMap[ext] || 'other',
        lastModified: stats.mtime.toISOString(),
        active: activeKnowledgeDocs.has(filename),
        channel: knowledgeDocChannels.get(filename) || "both"
      };
    });
    res.json({
      documents,
      activeCount: activeKnowledgeDocs.size,
      totalCount: documents.length
    });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to list knowledge documents", message: error.message });
  }
});

helpArticlesRouter.post("/knowledge-docs/toggle", requireAdmin, async (req, res) => {
  try {
    const { filename, active } = req.body;
    if (!filename || typeof filename !== "string") {
      return res.status(400).json({ error: "filename is required" });
    }
    if (isPrivateKnowledgeFilename(filename)) {
      return res.status(403).json({ error: "BOSS/Kloudville source files are quarantined from generic knowledge ingestion" });
    }
    if (active) {
      activeKnowledgeDocs.add(filename);
    } else {
      activeKnowledgeDocs.delete(filename);
    }
    if (req.body.channel) {
      knowledgeDocChannels.set(filename, req.body.channel);
    }
    res.json({ success: true, filename, active: !!active });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to toggle knowledge document", message: error.message });
  }
});

helpArticlesRouter.get("/knowledge-docs/context", requireAuth, async (_req, res) => {
  try {
    const dir = path.join(process.cwd(), "attached_assets");
    const textExts = ['.yaml', '.yml', '.json', '.txt', '.csv', '.md'];
    let context = "";
    let documentCount = 0;
    for (const filename of Array.from(activeKnowledgeDocs)) {
      if (isPrivateKnowledgeFilename(filename)) continue;
      const ext = path.extname(filename).toLowerCase();
      if (!textExts.includes(ext)) continue;
      const filePath = path.join(dir, filename);
      if (!fs.existsSync(filePath)) continue;
      try {
        const content = fs.readFileSync(filePath, "utf-8");
        const truncated = content.slice(0, 3000);
        context += `\n\n--- Document: ${filename} ---\n${truncated}`;
        documentCount++;
      } catch {
      }
    }
    res.json({ context: context.trim(), documentCount });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to get knowledge document context", message: error.message });
  }
});

helpArticlesRouter.get("/export", requireAdmin, async (req, res) => {
  try {
    const exportData = {
      exportedAt: new Date().toISOString(),
      version: "1.0",
      categories: helpCategories,
      articles: helpArticles.map(a => ({
        title: a.title,
        category: a.category,
        summary: a.summary,
        content: a.content,
        slug: a.slug,
        status: a.status
      }))
    };

    res.setHeader("Content-Type", "application/json");
    res.setHeader("Content-Disposition", `attachment; filename="oxionaas-knowledge-base-${new Date().toISOString().split('T')[0]}.json"`);
    res.json(exportData);
  } catch (error: any) {
    res.status(500).json({ error: "Failed to export knowledge base", message: error.message });
  }
});

// Log a help center search — returns { id } so the frontend can submit a rating later
helpArticlesRouter.post("/log-search", async (req: any, res) => {
  try {
    const { query, lang = "en", resultsCount = 0, aiAnswered = false, aiAnswer, sessionId } = req.body;
    if (!query || typeof query !== "string" || query.trim().length < 2) {
      return res.status(400).json({ error: "Invalid query" });
    }
    const userId = req.user?.id || null;
    const log = await storage.logHelpSearch({
      query: query.trim().slice(0, 500),
      lang,
      resultsCount: Number(resultsCount) || 0,
      aiAnswered: Boolean(aiAnswered),
      aiAnswer: aiAnswer ? String(aiAnswer).slice(0, 4000) : null,
      sessionId: sessionId || null,
      userId,
    });
    res.json({ ok: true, id: log.id });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to log search" });
  }
});

// Submit a satisfaction rating for a logged search
helpArticlesRouter.patch("/log-search/:id/rate", async (req: any, res) => {
  try {
    const id = parseInt(req.params.id);
    const { rating } = req.body;
    if (!id || isNaN(id)) return res.status(400).json({ error: "Invalid id" });
    if (!rating || rating < 1 || rating > 5) return res.status(400).json({ error: "Rating must be 1–5" });
    await storage.rateHelpSearch(id, rating);
    res.json({ ok: true });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to submit rating" });
  }
});

// Admin: search analytics
helpArticlesRouter.get("/search-analytics", requireAdmin, async (req, res) => {
  try {
    const days = parseInt(req.query.days as string) || 30;
    const analytics = await storage.getHelpSearchAnalytics(days);
    res.json(analytics);
  } catch (error: any) {
    res.status(500).json({ error: "Failed to fetch search analytics", message: error.message });
  }
});
