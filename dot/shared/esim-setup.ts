/** Phone settings every Dot eSIM needs after it is installed. Used by the app and the eSIM emails. */
export const ESIM_APN = "internet.oxio.com";

export const ESIM_SETUP_EMAIL = {
  heading: "After you add the eSIM: two settings to check",
  intro: `Set the APN to ${ESIM_APN} and turn on data roaming. Your Dot eSIM may not connect without them.`,
  iphone: `Open Settings > Cellular (or Mobile Data) and choose your Dot line. Turn on Data Roaming. Then open Cellular Data Network (or Mobile Data Network) and enter ${ESIM_APN} as the APN under Cellular Data.`,
  android: `Open Settings > Network & internet > SIMs (on Samsung: Connections > Mobile networks) and choose your Dot line. Turn on Roaming. Then open Access Point Names, add a new APN with the name Dot and the APN ${ESIM_APN}, save it and select it.`,
  finish: "If you use two SIMs, choose Dot for mobile data. If it still doesn't connect, restart your phone.",
};

const escapeHtml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function esimSetupText(): string {
  const s = ESIM_SETUP_EMAIL;
  return `${s.heading}\n${s.intro}\n\niPhone: ${s.iphone}\n\nAndroid: ${s.android}\n\n${s.finish}`;
}

export function esimSetupHtml(): string {
  const s = ESIM_SETUP_EMAIL;
  return `<h2 style="font-size:20px">${escapeHtml(s.heading)}</h2>
<p>APN: <strong>${ESIM_APN}</strong><br>Data roaming: <strong>On</strong></p>
<p>Your Dot eSIM may not connect without these settings.</p>
<p><strong>iPhone:</strong> ${escapeHtml(s.iphone)}</p>
<p><strong>Android:</strong> ${escapeHtml(s.android)}</p>
<p>${escapeHtml(s.finish)}</p>`;
}
