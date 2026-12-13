// Unit tests never reach the network. A test that needs `fetch` stubs it (`vi.stubGlobal`), and
// the config puts this back after each test. A test that forgot would otherwise pass on a computer
// where a dev server happens to answer, and fail in CI, where none does.
const offline: typeof fetch = (input) => {
  const url = input instanceof Request ? input.url : input.toString();
  return Promise.reject(new Error(`Unit tests don't use the network: stub fetch for ${url}`));
};
globalThis.fetch = offline;
