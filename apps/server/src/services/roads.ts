// The land roads as a graph, and the shortest way over them (Nathan,
// 2026-12-03). One search for everything that asks how far a place is by road:
// errands' time limits (services/errands.ts) and multi-stop journeys
// (routes/travel.ts /route). Sea roads and ferries are left out: a planned
// journey never crosses water, and an errand is walked.
//
// Read fresh each call: the roads are a few dozen rows, and a road added or
// retimed in the content browser counts at once.

export interface RoadEdge { to: number; seconds: number }

export async function landGraph(x: any, opts: { crossings?: boolean } = {}): Promise<Map<number, RoadEdge[]>> {
    // With `crossings`, the sea roads between islands count too, at their base
    // time (Daily Step, services/spells.ts). Islets are never on it: they are
    // reached by voyage (services/voyages.ts), not by a connection.
    const q = x('location_connections');
    if (!opts.crossings) q.whereNotIn(x.raw("coalesce(travel_type, '')"), ['ferry', 'sea']);
    const rows = await q.select('from_location_id', 'to_location_id', 'base_travel_time', 'is_bidirectional');
    const graph = new Map<number, RoadEdge[]>();
    const add = (a: number, b: number, s: number) => { if (!graph.has(a)) graph.set(a, []); graph.get(a)!.push({ to: b, seconds: s }); };
    for (const r of rows) {
        add(Number(r.from_location_id), Number(r.to_location_id), Number(r.base_travel_time));
        if (r.is_bidirectional) add(Number(r.to_location_id), Number(r.from_location_id), Number(r.base_travel_time));
    }
    return graph;
}

export interface Route {
    /** Base seconds of road, before any speed. */
    seconds: number
    /** The places passed through, ending at the destination; the start is not in it. */
    path: number[]
    /** Each road's base seconds, in order. */
    legs: number[]
}

/** The shortest way by base time from `fromId` to every place a road reaches. */
export function routesFrom(graph: Map<number, RoadEdge[]>, fromId: number): Map<number, Route> {
    const dist = new Map<number, number>([[fromId, 0]]);
    const prev = new Map<number, { from: number; seconds: number }>();
    const open = new Set<number>([fromId]);
    const done = new Set<number>();
    while (open.size) {
        let u = -1, best = Infinity;
        for (const n of open) { const d = dist.get(n)!; if (d < best) { best = d; u = n; } }
        open.delete(u);
        done.add(u);
        for (const e of graph.get(u) ?? []) {
            if (done.has(e.to)) continue;
            const d = best + e.seconds;
            if (d < (dist.get(e.to) ?? Infinity)) { dist.set(e.to, d); prev.set(e.to, { from: u, seconds: e.seconds }); open.add(e.to); }
        }
    }
    const out = new Map<number, Route>();
    for (const [id, seconds] of dist) {
        if (id === fromId) continue;
        const path: number[] = [];
        const legs: number[] = [];
        for (let at = id; at !== fromId;) {
            const p = prev.get(at)!;
            path.unshift(at);
            legs.unshift(p.seconds);
            at = p.from;
        }
        out.set(id, { seconds, path, legs });
    }
    return out;
}

/** The shortest way from one place to another over land, or null if no road leads there. */
export async function planRoute(x: any, fromId: number, toId: number): Promise<Route | null> {
    if (fromId === toId) return { seconds: 0, path: [], legs: [] };
    return routesFrom(await landGraph(x), fromId).get(toId) ?? null;
}
