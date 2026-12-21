// Do not require optional provider credentials until the feature is requested.
export function optionalClient<T extends object>(create: () => T): T {
  let client: T | undefined;
  return new Proxy({} as T, {get(_target, prop) {
    client ??= create();
    const member = Reflect.get(client,prop);
    return typeof member === 'function' ? member.bind(client) : member;
  }});
}
