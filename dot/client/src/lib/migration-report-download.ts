/** Read a freshly generated private attachment, never a public/static URL. */
export async function requestMigrationReport(projectId: string, fetcher: typeof fetch = fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90_000);
  try {
    const response = await fetcher(`/api/admin/migration/projects/${encodeURIComponent(projectId)}/report.pdf`, {
      method: "POST", credentials: "include", cache: "no-store", signal: controller.signal,
      headers: { Accept: "application/pdf" },
    });
    if (!response.ok) {
      let message = "The project report could not be generated. Please try again.";
      try {
        const body = await response.json();
        if (typeof body.error === "string") message = body.error;
      } catch { /* Do not display arbitrary proxy HTML or response bodies. */ }
      throw new Error(message);
    }
    if (!response.headers.get("Content-Type")?.toLowerCase().startsWith("application/pdf")) {
      throw new Error("The server did not return a PDF. Your session may have expired.");
    }
    const blob = await response.blob();
    if (blob.size < 5 || await blob.slice(0, 5).text() !== "%PDF-") {
      throw new Error("The generated report was invalid. Please try again.");
    }
    const candidate = response.headers.get("Content-Disposition")?.match(/filename="([^"]+)"/)?.[1];
    const filename = candidate && /^[a-zA-Z0-9._-]+\.pdf$/.test(candidate)
      ? candidate : "migration-project-report.pdf";
    return { blob, filename };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error("Report generation timed out. Please try again.");
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}