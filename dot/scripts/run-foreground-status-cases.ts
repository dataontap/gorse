/**
 * Task #738: behavioral cases for foregroundStatusFromRefresh — only a
 * refresh run that reconciled a current eligible line onto the user mirror
 * may be reported as carrier-verified ("refreshed"). Prints a JSON array as
 * the last line for scripts/check-esim-swap-fault.mjs.
 */
import { foregroundStatusFromRefresh } from "../server/oxio-line-refresh";

const cases = [
  { name: "mirrored_line_is_refreshed", result: { upserted: 1, total: 1, phoneNumber: "+15550001111", mirrored: true } },
  { name: "zero_lines_not_verified", result: { upserted: 0, total: 0, phoneNumber: null, mirrored: false } },
  { name: "lines_but_none_eligible_not_verified", result: { upserted: 2, total: 2, phoneNumber: null, mirrored: false } },
  { name: "mirrored_without_phone_still_refreshed", result: { upserted: 1, total: 1, phoneNumber: null, mirrored: true } },
];

console.log(JSON.stringify(cases.map((c) => ({ name: c.name, got: foregroundStatusFromRefresh(c.result) }))));
