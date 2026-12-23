import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { WorkspaceBrand } from "@/hooks/use-brand-workspace";

export interface PortalContext {
  brand: WorkspaceBrand | null;
  features: { network: boolean; user360: boolean };
  preview: boolean;
  checkoutStatus: string;
}
export interface PortalSettings {
  builtin?: "oxio" | "dot" | null;
  launched: boolean;
  features: { network: boolean; user360: boolean };
  templateIds: string[] | null;
  checkoutMode: "off" | "test" | "live";
  checkoutStatus: string;
  templates: { id: string; name: string; available: boolean; reason: string }[];
}
export type PortalSettingsInput = Pick<PortalSettings, "launched" | "features" | "templateIds" | "checkoutMode">;
export type BrandSuggestions = Partial<Pick<WorkspaceBrand, "logoUrl" | "primaryColor" | "secondaryColor" | "fontFamily">>;
export const PORTAL_RETURN_KEY = "portal-preview-return";
export const PORTAL_PREVIEW_KEY = "portal-preview-active";
export const PORTAL_EVENT = "subscriber-portal-session";
export function broadcastPortalSession(action: "preview" | "exit" | "logout") {
  try { localStorage.setItem(PORTAL_EVENT, JSON.stringify({ action, at: Date.now(), nonce: Math.random() })); } catch { /* Cross-tab synchronization is best effort without storage. */ }
}
export function clearPortalStorage() {
  try {
    sessionStorage.removeItem(PORTAL_PREVIEW_KEY);
    sessionStorage.removeItem(PORTAL_RETURN_KEY);
    sessionStorage.removeItem("brand-workspace-return");
  } catch { /* Optional storage. */ }
}
export function usePortalTabSync() {
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== PORTAL_EVENT || !event.newValue) return;
      let action: string;
      try { action = JSON.parse(event.newValue).action; } catch { return; }
      if (!["preview", "exit", "logout"].includes(action)) return;
      let target = location.pathname + location.search + location.hash;
      if (action === "preview") {
        try {
          if (!isPortalPreviewSession()) sessionStorage.setItem(PORTAL_RETURN_KEY, target);
          sessionStorage.setItem(PORTAL_PREVIEW_KEY, "true");
        } catch { /* Server session is authoritative. */ }
        if (!location.pathname.startsWith("/me")) target = "/me";
      } else if (action === "exit") {
        target = portalReturnPath();
      } else {
        clearPortalStorage();
        target = "/";
      }
      // Drop all private responses before re-entering the new server session.
      void queryClient.cancelQueries();
      queryClient.clear();
      window.location.replace(target);
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
}
export function isPortalPreviewSession() {
  try { return sessionStorage.getItem(PORTAL_PREVIEW_KEY) === "true"; } catch { return false; }
}
export function usePortalContext(enabled = true) {
  const query = useQuery<PortalContext>({
    queryKey: ["/api/portal/context"], enabled, retry: false,
    staleTime: 30_000, refetchOnWindowFocus: true,
  });
  useEffect(() => {
    if (!enabled || !query.data) return;
    try {
      if (query.data.preview) sessionStorage.setItem(PORTAL_PREVIEW_KEY, "true");
      else sessionStorage.removeItem(PORTAL_PREVIEW_KEY);
    } catch { /* Context data still protects the current tab. */ }
  }, [enabled, query.data?.preview]);
  return query;
}
// Wait for the server context even in a fresh tab without a preview marker.
export function useNetworkSections(enabled = true) {
  const portal = usePortalContext(enabled);
  const preview = portal.data?.preview ?? isPortalPreviewSession();
  const pending = portal.isPending;
  const overview = !pending && (!preview || portal.data?.features?.user360 === true);
  const settings = !pending && (!preview || portal.data?.features?.network === true);
  return { portal, preview, pending, overview, settings, available: overview || settings };
}

export function usePortalSettings(brandId: string) {
  const queryKey = [`/api/portal/settings/${encodeURIComponent(brandId)}`];
  const query = useQuery<PortalSettings>({ queryKey, enabled: !!brandId });
  const save = useMutation({
    mutationFn: async (data: PortalSettingsInput) =>
      (await apiRequest("PUT", queryKey[0], {
        launched: data.launched, features: data.features,
        templateIds: data.templateIds, checkoutMode: data.checkoutMode,
      })).json() as Promise<PortalSettings>,
    onSuccess: data => {
      queryClient.setQueryData(queryKey, data);
      void queryClient.invalidateQueries({ queryKey: ["/api/portal/context"] });
    },
  });
  return { query, save };
}
export function usePortalImport() {
  return useMutation({
    mutationFn: async (url: string) =>
      (await apiRequest("POST", "/api/portal/import", { url, authorized: true })).json() as Promise<BrandSuggestions>,
  });
}
export function usePortalPreviewBrands(enabled = true) {
  return useQuery<{ id: string; name: string }[]>({
    queryKey: ["/api/portal/preview"], enabled, retry: false,
  });
}
export function usePortalPreview(switching = false) {
  return useMutation({
    mutationFn: async (brandId: string) => {
      await queryClient.cancelQueries();
      await apiRequest("POST", "/api/portal/preview", { brandId });
      try {
        if (!switching) sessionStorage.setItem(PORTAL_RETURN_KEY, location.pathname + location.search + location.hash);
        sessionStorage.setItem(PORTAL_PREVIEW_KEY, "true");
      } catch { /* The server session remains authoritative without browser storage. */ }
      broadcastPortalSession("preview");
      queryClient.clear();
      window.location.assign(switching ? location.pathname + location.search + location.hash : "/me");
    },
  });
}
export function useOwnerSelectedBrand(ownerId?: string) {
  const key = ownerId ? `portal-selected-brand:${ownerId}` : null;
  const [selection, setSelection] = useState({ key: null as string | null, id: "" });
  useEffect(() => {
    let id = "";
    try { if (key) id = localStorage.getItem(key) ?? ""; } catch { /* Optional persistence. */ }
    setSelection({ key, id });
  }, [key]);
  const select = (id: string) => {
    setSelection({ key, id });
    try { if (key) localStorage.setItem(key, id); } catch { /* Optional persistence. */ }
  };
  return [selection.key === key ? selection.id : "", select] as const;
}
export function portalReturnPath() {
  let path = "/admin";
  try {
    const saved = sessionStorage.getItem(PORTAL_RETURN_KEY);
    if (saved?.startsWith("/") && !saved.startsWith("//")) path = saved;
    sessionStorage.removeItem(PORTAL_RETURN_KEY);
    sessionStorage.removeItem(PORTAL_PREVIEW_KEY);
  } catch { /* Use the safe administrative landing page. */ }
  return path;
}
