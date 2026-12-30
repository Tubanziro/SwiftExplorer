use std::collections::{HashMap, HashSet, VecDeque};
use std::fmt::Debug;
use std::hash::Hash;

pub type Invariant<W> = (&'static str, fn(&W) -> bool);
pub type TransitionInvariant<W, E> = (&'static str, fn(&W, &E, &W) -> bool);
pub type EffectInvariant<W, E, F> = (&'static str, fn(&W, &E, &W, &F) -> bool);

pub struct Graph<W, E> {
    pub states: HashMap<W, Option<(W, E)>>,
    pub edges: Vec<(W, E, W)>,
}

pub struct Violation<W, E> {
    pub name: &'static str,
    pub trace: Vec<(Option<E>, W)>,
}

impl<W: Debug, E: Debug> Violation<W, E> {
    pub fn describe(&self) -> String {
        let steps: Vec<String> = self
            .trace
            .iter()
            .map(|(via, w)| format!("{via:?}\n    -> {w:?}"))
            .collect();
        format!("{}\n{}", self.name, steps.join("\n"))
    }
}

const STATE_LIMIT: usize = 500_000;

#[allow(dead_code)]
pub fn explore<W, E>(
    inits: &[W],
    events: impl Fn(&W) -> Vec<E>,
    step: impl Fn(&W, &E) -> W,
    invariants: &[Invariant<W>],
    transition_invariants: &[TransitionInvariant<W, E>],
) -> Result<Graph<W, E>, Violation<W, E>>
where
    W: Clone + Eq + Hash,
    E: Clone,
{
    walk(
        true,
        inits,
        events,
        |w, e| (step(w, e), ()),
        invariants,
        |w, e, n, _| {
            transition_invariants
                .iter()
                .find(|(_, holds)| !holds(w, e, n))
                .map(|(name, _)| *name)
        },
    )
}

pub fn explore_with_effects<W, E, F>(
    inits: &[W],
    events: impl Fn(&W) -> Vec<E>,
    step: impl Fn(&W, &E) -> (W, F),
    invariants: &[Invariant<W>],
    effect_invariants: &[EffectInvariant<W, E, F>],
) -> Result<Graph<W, E>, Violation<W, E>>
where
    W: Clone + Eq + Hash,
    E: Clone,
{
    walk(true, inits, events, step, invariants, |w, e, n, fx| {
        effect_invariants
            .iter()
            .find(|(_, holds)| !holds(w, e, n, fx))
            .map(|(name, _)| *name)
    })
}

fn walk<W, E, F>(
    retain_edges: bool,
    inits: &[W],
    events: impl Fn(&W) -> Vec<E>,
    step: impl Fn(&W, &E) -> (W, F),
    invariants: &[Invariant<W>],
    broken_transition: impl Fn(&W, &E, &W, &F) -> Option<&'static str>,
) -> Result<Graph<W, E>, Violation<W, E>>
where
    W: Clone + Eq + Hash,
    E: Clone,
{
    let mut graph = Graph {
        states: HashMap::new(),
        edges: Vec::new(),
    };
    let mut queue = VecDeque::new();
    for w in inits {
        for (name, holds) in invariants {
            if !holds(w) {
                return Err(Violation {
                    name,
                    trace: vec![(None, w.clone())],
                });
            }
        }
        if graph.states.insert(w.clone(), None).is_none() {
            queue.push_back(w.clone());
        }
    }
    while let Some(world) = queue.pop_front() {
        for ev in events(&world) {
            let (next, fx) = step(&world, &ev);
            if retain_edges {
                graph.edges.push((world.clone(), ev.clone(), next.clone()));
            }
            if let Some(name) = broken_transition(&world, &ev, &next, &fx) {
                let mut trace = trace_to(&graph.states, &world);
                trace.push((Some(ev.clone()), next.clone()));
                return Err(Violation { name, trace });
            }
            if graph.states.contains_key(&next) {
                continue;
            }
            graph
                .states
                .insert(next.clone(), Some((world.clone(), ev.clone())));
            for (name, holds) in invariants {
                if !holds(&next) {
                    return Err(Violation {
                        name,
                        trace: trace_to(&graph.states, &next),
                    });
                }
            }
            assert!(
                graph.states.len() <= STATE_LIMIT,
                "more than {STATE_LIMIT} states"
            );
            queue.push_back(next);
        }
    }
    Ok(graph)
}

pub fn trace_to<W: Clone + Eq + Hash, E: Clone>(
    states: &HashMap<W, Option<(W, E)>>,
    end: &W,
) -> Vec<(Option<E>, W)> {
    let mut out = Vec::new();
    let mut cur = end.clone();
    loop {
        match states.get(&cur) {
            Some(Some((parent, via))) => {
                out.push((Some(via.clone()), cur.clone()));
                cur = parent.clone();
            }
            _ => {
                out.push((None, cur));
                break;
            }
        }
    }
    out.reverse();
    out
}

pub fn unreachable_goal<W, E>(
    graph: &Graph<W, E>,
    from: impl Fn(&W) -> bool,
    goal: impl Fn(&W) -> bool,
    using: impl Fn(&E) -> bool,
) -> Vec<Vec<(Option<E>, W)>>
where
    W: Clone + Eq + Hash,
    E: Clone,
{
    let mut back: HashMap<&W, Vec<&W>> = HashMap::new();
    for (a, ev, b) in &graph.edges {
        if using(ev) {
            back.entry(b).or_default().push(a);
        }
    }
    let mut good: HashSet<&W> = graph.states.keys().filter(|w| goal(w)).collect();
    let mut queue: VecDeque<&W> = good.iter().copied().collect();
    while let Some(w) = queue.pop_front() {
        for prev in back.get(w).into_iter().flatten() {
            if good.insert(prev) {
                queue.push_back(prev);
            }
        }
    }
    graph
        .states
        .keys()
        .filter(|w| from(w) && !good.contains(w))
        .map(|w| trace_to(&graph.states, w))
        .collect()
}
