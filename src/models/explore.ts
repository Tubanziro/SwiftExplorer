export type StateInvariant<S> = {
  name: string;
  holds: (state: S) => boolean;
};

export type TransitionInvariant<S, E, F> = {
  name: string;
  holds: (prev: S, event: E, next: S, effects: F) => boolean;
};

export interface ExploreGraph<S, E> {
  states: Map<string, { state: S; parentKey: string | null; via: E | null }>;
  edges: Array<{ fromKey: string; event: E; toKey: string }>;
}

export interface ExploreViolation<S, E> {
  name: string;
  trace: Array<{ via: E | null; state: S }>;
}

export function formatViolation<S, E>(v: ExploreViolation<S, E>): string {
  const lines = v.trace.map(
    (step) => `${JSON.stringify(step.via)}\n    -> ${JSON.stringify(step.state)}`
  );
  return `${v.name}\n${lines.join("\n")}`;
}

function buildTrace<S, E>(
  states: Map<string, { state: S; parentKey: string | null; via: E | null }>,
  endKey: string
): Array<{ via: E | null; state: S }> {
  const out: Array<{ via: E | null; state: S }> = [];
  let curKey: string | null = endKey;
  while (curKey !== null) {
    const node = states.get(curKey);
    if (!node) break;
    out.push({ via: node.via, state: node.state });
    curKey = node.parentKey;
  }
  out.reverse();
  return out;
}

export function exploreStateSpace<S, E, F>(opts: {
  inits: readonly S[];
  keyOf: (state: S) => string;
  events: (state: S) => readonly E[];
  step: (state: S, event: E) => { state: S; effects: F };
  invariants: readonly StateInvariant<S>[];
  transitionInvariants: readonly TransitionInvariant<S, E, F>[];
  stateLimit?: number;
}): { ok: true; graph: ExploreGraph<S, E> } | { ok: false; violation: ExploreViolation<S, E> } {
  const limit = opts.stateLimit ?? 200_000;
  const states = new Map<string, { state: S; parentKey: string | null; via: E | null }>();
  const edges: Array<{ fromKey: string; event: E; toKey: string }> = [];
  const queue: string[] = [];

  for (const init of opts.inits) {
    for (const inv of opts.invariants) {
      if (!inv.holds(init)) {
        return {
          ok: false,
          violation: { name: inv.name, trace: [{ via: null, state: init }] },
        };
      }
    }
    const key = opts.keyOf(init);
    if (!states.has(key)) {
      states.set(key, { state: init, parentKey: null, via: null });
      queue.push(key);
    }
  }

  let head = 0;
  while (head < queue.length) {
    const curKey = queue[head++];
    const curNode = states.get(curKey)!;
    for (const ev of opts.events(curNode.state)) {
      const { state: next, effects } = opts.step(curNode.state, ev);
      const nextKey = opts.keyOf(next);
      edges.push({ fromKey: curKey, event: ev, toKey: nextKey });

      for (const tinv of opts.transitionInvariants) {
        if (!tinv.holds(curNode.state, ev, next, effects)) {
          const trace = buildTrace(states, curKey);
          trace.push({ via: ev, state: next });
          return { ok: false, violation: { name: tinv.name, trace } };
        }
      }

      if (states.has(nextKey)) continue;
      states.set(nextKey, { state: next, parentKey: curKey, via: ev });
      for (const inv of opts.invariants) {
        if (!inv.holds(next)) {
          return {
            ok: false,
            violation: { name: inv.name, trace: buildTrace(states, nextKey) },
          };
        }
      }
      if (states.size > limit) {
        throw new Error(`State space exceeded limit of ${limit} states`);
      }
      queue.push(nextKey);
    }
  }

  return { ok: true, graph: { states, edges } };
}

export function unreachableGoal<S, E>(
  graph: ExploreGraph<S, E>,
  from: (state: S) => boolean,
  goal: (state: S) => boolean,
  using: (event: E) => boolean
): Array<Array<{ via: E | null; state: S }>> {
  const back = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (!using(edge.event)) continue;
    let list = back.get(edge.toKey);
    if (!list) {
      list = [];
      back.set(edge.toKey, list);
    }
    list.push(edge.fromKey);
  }

  const good = new Set<string>();
  const queue: string[] = [];
  for (const [key, node] of graph.states) {
    if (goal(node.state)) {
      good.add(key);
      queue.push(key);
    }
  }

  let head = 0;
  while (head < queue.length) {
    const k = queue[head++];
    for (const prev of back.get(k) ?? []) {
      if (!good.has(prev)) {
        good.add(prev);
        queue.push(prev);
      }
    }
  }

  const stuck: Array<Array<{ via: E | null; state: S }>> = [];
  for (const [key, node] of graph.states) {
    if (from(node.state) && !good.has(key)) {
      stuck.push(buildTrace(graph.states, key));
    }
  }
  return stuck;
}
