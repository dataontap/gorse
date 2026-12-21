import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { apiRequest, queryClient } from "@/lib/queryClient";

export interface WorkspaceBrand {
  id: string;
  name: string;
  logoUrl?: string | null;
  primaryColor?: string | null;
  secondaryColor?: string | null;
  fontFamily?: string | null;
  networkDisplayName?: string | null;
}
export interface WorkspaceUser {
  id: string;
  role: string;
  realRole?: string | null;
  brandWorkspace?: { blocked: true } | { brand: WorkspaceBrand; contextKey: string };
}
export interface BrandOption { id: string; name: string; status?: string | null }
export interface WorkspaceContext { brand: WorkspaceBrand; contextKey: string; ownerMode: boolean }
export interface WorkspaceOverview {
  brand: WorkspaceBrand;
  contracts: { id: string; name: string; status: string }[];
  offerings: { id: string; name: string; status: string }[];
  capabilities: string[];
}
export interface AgentMessages { messages: { role: string; content: string }[] }
export interface BrandNotification {
  id:string; kind:string; message:string; createdAt:string; isRead:boolean;
}
export function useBrandNotifications(key:string) {
  const queryKey = ["/api/brand-workspace/notifications",key];
  const query = useQuery<{notifications:BrandNotification[]}>({
    queryKey,
    queryFn:({signal}) => workspaceRequest(key,"notifications","GET",undefined,signal),
    refetchInterval:15000, retry:false,
  });
  useEffect(() => {
    let socket:WebSocket | undefined;
    let timer:ReturnType<typeof setTimeout>;
    let stopped=false;
    const connect = () => {
      if (stopped || isWorkspaceTransitioning()) return;
      socket=new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws`);
      socket.onopen=() => socket?.send(JSON.stringify({type:"subscribe",topic:"brand-notifications",contextKey:key}));
      socket.onmessage=event => {
        try {
          if (JSON.parse(event.data).type === "brand_notifications_changed") {
            void queryClient.invalidateQueries({queryKey:["/api/brand-workspace/notifications",key]});
          }
        } catch { /* Ignore malformed frames; HTTP polling remains available. */ }
      };
      socket.onclose=event => {
        if (stopped) return;
        if (event.code === 1008) { reloadWorkspace("/brand-workspace",false); return; }
        timer=setTimeout(connect,5000);
      };
    };
    connect();
    return () => {stopped=true;clearTimeout(timer);socket?.close();};
  },[key]);
  const markRead=useMutation({
    mutationFn:(id:string) => workspaceRequest(key,"notifications","PATCH",{id}),
    onSuccess:() => queryClient.invalidateQueries({queryKey}),
  });
  return {query,markRead};
}
export const WORKSPACE_EVENT = "brand-workspace-context-change";
let transitioning = false;
export const isWorkspaceTransitioning = () => transitioning;

// Announce a neutral state before cache removal, so no global/old-brand UI can flash.
export function neutralizeWorkspace() {
  transitioning = true;
  window.dispatchEvent(new Event(WORKSPACE_EVENT));
  void queryClient.cancelQueries();
  queryClient.clear();
}
export function reloadWorkspace(path: string, broadcast = true) {
  neutralizeWorkspace();
  if (broadcast) {
    try { localStorage.setItem(WORKSPACE_EVENT, `${path === "/sign-in" ? "logout:" : ""}${Date.now()}-${Math.random()}`); } catch { /* storage can be disabled */ }
  }
  window.location.replace(path);
}
/** Tell the other tabs that this workspace signed out (they reload to sign-in). */
export function broadcastWorkspaceLogout() {
  neutralizeWorkspace();
  try { localStorage.setItem(WORKSPACE_EVENT, `logout:${Date.now()}-${Math.random()}`); } catch { /* storage can be disabled */ }
}
export function useWorkspaceTabSync() {
  useEffect(() => {
    const listener = (event: StorageEvent) => {
      if (event.key === WORKSPACE_EVENT) reloadWorkspace(event.newValue?.startsWith("logout:") ? "/sign-in" : "/brand-workspace", false);
    };
    window.addEventListener("storage", listener);
    return () => window.removeEventListener("storage", listener);
  }, []);
}
export function useWorkspaceSwitch(returnTo?: string) {
  return useMutation({
    mutationFn: async (brandId: string | null) => {
      // Cancel old context requests before asking the server to change session scope.
      await queryClient.cancelQueries();
      await apiRequest(brandId ? "POST" : "DELETE", "/api/brand-workspace/switch", brandId ? { brandId } : undefined);
      let ownerPath = "/admin/brand-management";
      try {
        if (brandId) {
          if (returnTo?.startsWith("/") && !returnTo.startsWith("//")) sessionStorage.setItem("brand-workspace-return", returnTo);
          else sessionStorage.removeItem("brand-workspace-return");
        }
        if (!brandId) {
          const stored = sessionStorage.getItem("brand-workspace-return");
          if (stored?.startsWith("/") && !stored.startsWith("//")) ownerPath = stored;
          sessionStorage.removeItem("brand-workspace-return");
        }
      } catch { /* Fall back to the Owner home when storage is unavailable. */ }
      reloadWorkspace(brandId ? "/brand-workspace" : ownerPath);
    },
  });
}
export function useWorkspaceBrands(enabled: boolean) {
  return useQuery<BrandOption[]>({ queryKey: ["/api/brand-workspace/brands"], enabled });
}
export function useActiveAdminBrands(enabled = true) {
  const query = useQuery<BrandOption[]>({ queryKey: ["/api/admin/brands"], enabled });
  return { ...query, data: query.data?.filter(brand => brand.status === "active") };
}
// apiRequest did not support headers originally. Extend that shared client rather
// than creating a second fetch/error-handling implementation.
export async function workspaceRequest<T>(contextKey: string, path: string, method = "GET", data?: unknown, signal?: AbortSignal): Promise<T> {
  if (transitioning) throw new Error("Workspace is changing. Please wait.");
  const response = await apiRequest(method, `/api/brand-workspace/${path}`, data, {
    headers: { "X-Brand-Context": contextKey }, signal,
  });
  return response.json();
}
export function useWorkspaceContext() {
  return useQuery<WorkspaceContext>({
    queryKey: ["/api/brand-workspace/context"], retry: false,
    refetchInterval: 15_000, refetchIntervalInBackground: true,
    refetchOnWindowFocus: true, refetchOnMount: "always",
  });
}
export function useWorkspaceOverview(key: string) {
  return useQuery<WorkspaceOverview>({
    queryKey: ["/api/brand-workspace/overview", key],
    queryFn: ({ signal }) => workspaceRequest(key, "overview", "GET", undefined, signal),
  });
}
export function useWorkspaceAgent(key: string) {
  const queryKey = ["/api/brand-workspace/agent", key];
  const query = useQuery<AgentMessages>({
    queryKey, queryFn: ({ signal }) => workspaceRequest(key, "agent", "GET", undefined, signal),
  });
  const mutation = useMutation({
    mutationFn: ({ message, clear }: { message?: string; clear?: boolean }) =>
      workspaceRequest<AgentMessages>(key, "agent", clear ? "DELETE" : "POST", clear ? undefined : { message }),
    onSuccess: data => queryClient.setQueryData(queryKey, data),
  });
  return { query, mutation };
}
export const WORKSPACE_FONTS = ["Figtree", "Inter", "Arial", "Roboto", "Open Sans", "Lato", "Montserrat", "Poppins", "system-ui", "Georgia", "Verdana", "Trebuchet MS", "Nunito", "Raleway", "Source Sans Pro", "Ubuntu", "Oswald", "Playfair Display"] as const;
export function safeWorkspaceColor(value: string | null | undefined, fallback: string) {
  return value && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
}
export function contrastInk(hex: string) {
  const relativeLuminance = (color: string) => {
    const rgb = [1, 3, 5].map(start => parseInt(color.slice(start, start + 2), 16) / 255)
      .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
    return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
  };
  const luminance = relativeLuminance(hex);
  const darkContrast = (luminance + .05) / (relativeLuminance("#15202b") + .05);
  const lightContrast = (relativeLuminance("#fafbfd") + .05) / (luminance + .05);
  if (darkContrast >= 4.5) return "#15202b";
  if (lightContrast >= 4.5) return "#fafbfd";
  // Mid-luminance brand colors need absolute contrast rather than tinted ink.
  return luminance > .179 ? "#000000" : "#ffffff";
}
