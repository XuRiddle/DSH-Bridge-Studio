const peers = new WeakMap();

// Cordis 4.2 exposes the shared root through Context.root. Reading a
// non-injected string property on a plugin context throws before fallback.
export function harnessRoot(ctx) {
  return ctx?.[Symbol.for('cordis.root')] ?? ctx?.root ?? ctx;
}

/** One caller identity shared by the Host's session and command gateways. */
export function harnessPeer(ctx) {
  const scope = harnessRoot(ctx);
  const cached = peers.get(scope);
  if (cached) return cached;
  const connection = ctx?.connection;
  if (typeof connection?.createPeer !== 'function') return undefined;
  // IM approvals and questions have their own listeners and response routing.
  const peer = connection.createPeer({ principal: { kind: 'owner' }, interactions: 'none' });
  peers.set(scope, peer);
  ctx.effect?.(() => () => {
    if (peers.get(scope) === peer) peers.delete(scope);
    return peer.dispose();
  }, 'dsh-im: shared Harness caller');
  return peer;
}
