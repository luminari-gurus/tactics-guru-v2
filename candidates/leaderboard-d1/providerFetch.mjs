// esbuild inject for the local provider bundle only. workerd rejects redirect: 'error'.
// Return the unfollowed 3xx to the shared verifier, which rejects non-OK responses.
export function fetch(url, init) {
  if (init?.redirect !== 'error') throw new Error('Expected a no-redirect provider lookup');
  return globalThis.fetch(url, { ...init, redirect: 'manual' });
}
