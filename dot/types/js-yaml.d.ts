declare module "js-yaml" {
  export function load(input: string, options?: any): any;
  export function loadAll(input: string, iterator?: any, options?: any): any;
  export function dump(obj: any, options?: any): string;
  export function safeLoad(input: string, options?: any): any;
  export function safeDump(obj: any, options?: any): string;
  const _default: {
    load: typeof load;
    loadAll: typeof loadAll;
    dump: typeof dump;
    safeLoad: typeof safeLoad;
    safeDump: typeof safeDump;
  };
  export default _default;
}
