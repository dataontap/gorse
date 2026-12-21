import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import type { WebsitePage, WebsiteRecord, WebsiteAsset, WebsiteInventoryEntry } from "@shared/public-website";

export type DeveloperSection = { slug: string; title: string; summary: string; content: string; accessPath: string };
export async function websiteRequest<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await apiRequest(method, `/api/website${path}`, body);
  return response.json();
}
export function useWebsitePages() {
  return useQuery<WebsitePage[]>({ queryKey: ["/api/website/pages"], queryFn: () => websiteRequest("/pages") });
}
export function useWebsiteInventory(enabled = true) {
  return useQuery<WebsiteInventoryEntry[]>({ queryKey: ["/api/website/inventory"], queryFn: () => websiteRequest("/inventory"), enabled });
}
export function useWebsiteCapabilities() {
  return useQuery<{ canManage: boolean }>({ queryKey: ["/api/website/capabilities"], queryFn: () => websiteRequest("/capabilities"), retry: false });
}
export function useWebsiteRecord(id?: string) {
  return useQuery<WebsiteRecord>({ queryKey: [`/api/website/manage/${id}`], queryFn: () => websiteRequest(`/manage/${id}`), enabled: !!id });
}
export function useWebsiteAssets(enabled: boolean) {
  return useQuery<WebsiteAsset[]>({ queryKey: ["/api/website/manage-assets"], queryFn: () => websiteRequest("/manage-assets"), enabled });
}
