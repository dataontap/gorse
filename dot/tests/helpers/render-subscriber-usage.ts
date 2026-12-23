import { build } from "esbuild";
import { mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider, type QueryKey } from "@tanstack/react-query";
import { DOMParser, type Element } from "@xmldom/xmldom";

export interface QueryCall {
  queryKey: QueryKey;
  enabled?: boolean;
}

export interface QueryResponse {
  queryKey: QueryKey;
  data?: unknown;
  error?: Error;
}

// Bundle the actual pages (including their usage logic, meters, cards and
// notices). Only unrelated shell/context dependencies are replaced. Keeping
// React and React Query external ensures one shared hook runtime/provider.
const stubs: Record<string, string> = {
  "@/components/communications/communications-settings": "export default () => null;",
  "@/components/coverage/NetworkCoverageOverview": "export const NetworkCoverageOverview = () => null;",
  "@/components/wnoc/satellite-orbit-map": "export const SatelliteOrbitMap = () => null;",
  "@/components/my-network360": "export const Network360ConnectivityCard = () => null; export const Network360CarriersCard = () => null; export const Network360ObservabilityCard = () => null;",
  "@/components/scoped-agents": "export const MyNetworkAgentChat = () => null;",
  "@/components/tester-network-beta": "export const TesterNetworkBeta = () => null;",
  "@/components/SubscriberLayout": "export const SubscriberLayout = ({children}) => children;",
  "@/components/LanguageProvider": `
    const labels = {
      "subscriber.usage.data": "Data",
      "subscriber.usage.voice": "Voice",
      "subscriber.usage.sms": "SMS",
      "subscriber.usage.noHistory": "No usage history yet",
      "subscriber.usage.noData": "No usage data",
      "subscriber.plans.historyCount": "{count} past allocations",
    };
    export const useLanguage = () => ({
      language: "en",
      t: (key, params = {}) => Object.entries(params).reduce(
        (label, [name, value]) => label.replaceAll("{" + name + "}", String(value)),
        labels[key] ?? key,
      ),
    });
  `,
  "@/components/metric-info": "export const MetricInfo = () => null;",
  "@/components/FeedbackPrompts": "export const NpsPrompt = () => null;",
  "@/components/CheckinCard": "export const CheckinCard = () => null;",
  "@/components/PaygOfferBanner": "export const PaygOfferBanner = () => null;",
  "@/components/connectivity-event-tiles": "export const ConnectivityEventTiles = () => null;",
  "@/hooks/use-toast": "export const useToast = () => ({toast: () => { throw new Error('Unexpected toast'); }});",
  wouter: `
    export const useLocation = () => ["/me/network", () => {}];
    export const useSearch = () => "tab=settings";
    export const Redirect = () => null;
    export const useRoute = () => [false, null];
    import {createElement} from "react";
    export const Link = ({to, href, children, ...props}) =>
      createElement("a", {...props, href: to ?? href}, children);
  `,
  "@tanstack/react-query": `
    import {useQuery as actualUseQuery} from "@tanstack/react-query";
    export * from "@tanstack/react-query";
    export const queryCalls = [];
    export function useQuery(options) {
      queryCalls.push({queryKey: options.queryKey, enabled: options.enabled});
      return actualUseQuery(options);
    }
  `,
};

export async function createUsageRenderer() {
  const root = resolve(import.meta.dirname, "../..");
  const directory = await mkdtemp(resolve(root, "tests/.usage-render-"));
  const outfile = resolve(directory, "pages.mjs");
  try {
    await build({
      stdin: {
        contents: `
          export {default as Home} from "./client/src/pages/me-home";
          export {default as Usage} from "./client/src/pages/me-usage";
          export {default as Plans} from "./client/src/pages/me-plans";
          export {default as Network} from "./client/src/pages/me-network";
          export {queryCalls} from "@tanstack/react-query";
        `,
        resolveDir: root,
      },
      outfile,
      bundle: true,
      platform: "node",
      // Match the ESM test runner: React Query's import/require exports own
      // different context objects even when React itself is shared.
      format: "esm",
      packages: "external",
      jsx: "automatic",
      logLevel: "silent",
      plugins: [{
        name: "subscriber-shell-stubs",
        setup(plugin) {
          plugin.onResolve({ filter: /.*/ }, (args) => {
            if (args.namespace === "usage-stub") {
              return { path: args.path, external: true };
            }
            if (args.path in stubs) {
              return { path: args.path, namespace: "usage-stub" };
            }
          });
          plugin.onLoad({ filter: /.*/, namespace: "usage-stub" }, (args) => ({
            contents: stubs[args.path],
            loader: "js",
          }));
        },
      }],
    });
    const pages = await import(pathToFileURL(outfile).href) as {
      Home: ComponentType;
      Usage: ComponentType;
      Plans: ComponentType;
      Network: ComponentType;
      queryCalls: QueryCall[];
    };
    return {
      render(page: "Home" | "Usage" | "Plans" | "Network", responses: QueryResponse[]) {
        const client = new QueryClient({
          defaultOptions: {
            queries: {
              retry: false,
              retryOnMount: false,
              staleTime: Infinity,
              gcTime: Infinity,
              queryFn: () => { throw new Error("Rendered tests must not fetch"); },
            },
          },
        });
        try {
          client.setQueryData(["/api/portal/context"], { preview: false });
          for (const { queryKey, data, error } of responses) {
            if (data !== undefined) client.setQueryData(queryKey, data);
            if (error) {
              // Model a rejected HTTP/application request, optionally with
              // data retained from an earlier successful request.
              client.getQueryCache().build(client, { queryKey }).setState({
                status: "error",
                fetchStatus: "idle",
                error,
                errorUpdatedAt: Date.now(),
              });
            }
          }
          pages.queryCalls.length = 0;
          const html = renderToStaticMarkup(
            createElement(QueryClientProvider, { client }, createElement(pages[page])),
          );
          const document = new DOMParser().parseFromString(html, "text/html");
          return {
            html,
            queryCalls: [...pages.queryCalls],
            elements: Array.from(document.getElementsByTagName("*")),
          };
        } finally {
          client.clear();
        }
      },
      async dispose() {
        await rm(directory, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

export type RenderedPage = ReturnType<Awaited<ReturnType<typeof createUsageRenderer>>["render"]>;

export function byTestId(root: RenderedPage | Element, testId: string): Element | undefined {
  const elements = "elements" in root
    ? root.elements
    : Array.from(root.getElementsByTagName("*"));
  return elements.find((element) => element.getAttribute("data-testid") === testId);
}

export function text(element: Element): string {
  return (element.textContent ?? "").replace(/\s+/g, " ").trim();
}