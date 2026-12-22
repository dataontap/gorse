/** Every purchase earns 10.33% of its US dollar price in DOTM, at 1 DOTM per US$1. */
export const rewardUnits=(cents:number)=>BigInt(cents)*1033n*10n**12n;
/** For display: 100 cents is "0.1033" and 2000 cents is "2.066". */
export const rewardAmount=(cents:number)=>String(cents*1033/1e6);
export const DOTM_TOKEN='0xF57ab8DEE7ebE3686DB8Bf89E8aCc15E94B97A8D';
