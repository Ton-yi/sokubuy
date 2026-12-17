// DOM doubles attach their node fields to a native EventTarget. Expose the
// same keys as a structural object so they can be passed to record-based DOM
// helpers without giving EventTarget itself an open string index signature.
interface ObjectConstructor {
  assign<T extends EventTarget, U extends { nodeType: number; ownerDocument: EventTarget }>(
    target: T, source: U,
  ): { [K in keyof (T & U)]: (T & U)[K] };
}
