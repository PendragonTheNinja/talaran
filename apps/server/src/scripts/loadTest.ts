/**
 * Load test (Nathan, 2026-11-30): how many players can the server carry
 * before it bends? Run it BEFORE launch, against a copy of the game's content
 * on a machine like the live one, never against the live database.
 *
 *   LOADTEST_DATABASE_URL=postgres://.../talaran_loadtest pnpm load:test
 *   pnpm load:test -- --levels 50,200,500,1000 --minutes 3
 *
 * The database name must contain "loadtest", as race:check's must contain
 * "racecheck": the script makes and deletes players in it. It must hold the
 * game's content (locations, nodes, items): build one as CLAUDE.md §3 "Fresh
 * database" says, or restore a copy of a live dump into it.
 *
 * It starts the real server itself (a child process on LOADTEST_PORT, 3999),
 * makes the players straight in the database through the same set-up a new
 * account gets, and drives each over real HTTP and a real socket as the page
 * would: one woodcutting action kept running at Lanaivale; after every action
 * completes, the four reloads App.tsx does (player, pack, location, veins); an
 * activity ping every 20 seconds and a click summary every minute; a line of
 * world chat now and then; and each bot check answered after a pause.
 *
 * It raises the number of players in stages and, at each, holds them for the
 * stage's minutes while it reads the admin Health tab every 10 seconds. The
 * report gives, per stage, how fast requests were answered (middle, slow, worst),
 * failures, the game tick's timing, overdue actions, the event loop, the
 * database pool, and errors logged; and says which stage first bent. Written
 * to the terminal and to loadtest-report.md. Every player it made is deleted
 * at the end, even after a failure.
 */
import { spawn, type ChildProcess } from 'child_process';
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import knexLib, { type Knex } from 'knex';

const args = process.argv.slice(2);
const arg = (name: string, fallback: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const LEVELS = arg('levels', '50,200,500,1000').split(',').map(n => Math.max(1, Math.floor(Number(n)))).filter(Boolean);
const STAGE_MINUTES = Number(arg('minutes', '3'));
const CHATS_PER_PLAYER_PER_HOUR = Number(arg('chat', '6'));
const DB_URL = process.env.LOADTEST_DATABASE_URL ?? '';
const PORT = Number(process.env.LOADTEST_PORT ?? 3999);
const BASE = `http://localhost:${PORT}`;
const JWT_SECRET = process.env.JWT_SECRET ?? 'loadtest-secret-loadtest-secret-loadtest';
const PREFIX = 'Loadbot';

// The page's own socket client, from the client package (the server does not depend on it).
const clientRequire = createRequire(path.resolve(__dirname, '../../../client/package.json'));
const { io: ioc } = clientRequire('socket.io-client');

if (!/loadtest/i.test(new URL(DB_URL || 'postgres://x/none').pathname)) {
    console.error('Set LOADTEST_DATABASE_URL to a database whose name contains "loadtest" (never the live one).');
    process.exit(1);
}

// ── Measuring ────────────────────────────────────────────────────────────────

interface Sample { group: string; ms: number; status: number }
let samples: Sample[] = [];
let socketDrops = 0;
let completions = 0;
let botChecks = 0;

function groupOf(p: string): string {
    if (p.startsWith('/api/actions/woodcutting')) return 'start action';
    if (p.startsWith('/api/actions/bot-check')) return 'bot check';
    if (p.startsWith('/api/chat')) return 'chat';
    if (p.startsWith('/api/player/me')) return 'player';
    if (p.startsWith('/api/inventory')) return 'pack';
    if (p.startsWith('/api/location') || p.startsWith('/api/mining')) return 'location';
    return 'other';
}

async function call(token: string, method: 'GET' | 'POST', p: string, body?: unknown): Promise<{ status: number; json: any }> {
    const t = performance.now();
    let status = 0;
    let json: any = null;
    try {
        const res = await fetch(BASE + p, {
            method,
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Talaran-Input': '800' },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: AbortSignal.timeout(30_000),
        });
        status = res.status;
        json = await res.json().catch(() => null);
    } catch {
        status = -1;   // no answer in 30 seconds, or the connection failed
    }
    samples.push({ group: groupOf(p), ms: performance.now() - t, status });
    return { status, json };
}

const pct = (sorted: number[], p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : 0);

// ── The server ───────────────────────────────────────────────────────────────

function startServer(): Promise<ChildProcess> {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ['-r', 'ts-node/register/transpile-only', 'src/index.ts'], {
            cwd: path.resolve(__dirname, '../..'),
            env: { ...process.env, DATABASE_URL: DB_URL, PORT: String(PORT), JWT_SECRET, NODE_ENV: 'loadtest', RESEND_API_KEY: '' },
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        const log = fs.createWriteStream(path.resolve(__dirname, '../../loadtest-server.log'));
        child.stdout!.pipe(log); child.stderr!.pipe(log);
        const timer = setTimeout(() => reject(new Error('the server did not start in 120 seconds (see loadtest-server.log)')), 120_000);
        child.stdout!.on('data', (d: Buffer) => {
            if (d.toString().includes('running on port')) { clearTimeout(timer); resolve(child); }
        });
        child.on('exit', code => { clearTimeout(timer); reject(new Error(`the server exited (${code}); see loadtest-server.log`)); });
    });
}

// ── Players ──────────────────────────────────────────────────────────────────

interface World { locationId: number; nodeId: number; hatchetId: number }

async function findWorld(db: Knex): Promise<World> {
    const node = await db('resource_nodes as n').join('locations as l', 'l.id', 'n.location_id')
        .where({ 'n.skill': 'woodcutting', 'n.required_level': 1, 'n.required_tool_tier': 1 }).first('n.id', 'n.location_id');
    const hatchet = await db('items').where({ name: 'Ambren Hatchet' }).first('id');
    if (!node || !hatchet) throw new Error('This database has no level 1 woodcutting node or no Ambren Hatchet: it needs the game content.');
    return { locationId: node.location_id, nodeId: node.id, hatchetId: hatchet.id };
}

async function makePlayers(db: Knex, from: number, count: number, world: World): Promise<number[]> {
    // The set-up every new account gets, so the bots are real characters.
    const { setUpNewPlayerWithin } = await import('../services/newPlayer');
    const ids: number[] = [];
    for (let i = from; i < from + count; i++) {
        const id = await db.transaction(async trx => {
            const [row] = await trx('players').insert({
                username: `${PREFIX}${i}`, email: `loadbot${i}@loadtest.invalid`, password_hash: 'x',
                current_location_id: world.locationId, has_seen_welcome: true, email_verified_at: trx.fn.now(),
            }).returning('id');
            const pid = Number(row.id ?? row);
            await setUpNewPlayerWithin(trx, pid, { noteArrival: false });
            await trx('player_equipment').insert({ player_id: pid, mainhand_item_id: world.hatchetId })
                .onConflict('player_id').merge(['mainhand_item_id']);
            return pid;
        });
        ids.push(id);
    }
    return ids;
}

async function token(db: Knex, playerId: number): Promise<string> {
    const { issueSession } = await import('../lib/sessions');
    void db;
    return issueSession(playerId);
}

// ── One simulated player ─────────────────────────────────────────────────────

class Bot {
    private socket: any;
    private timers: NodeJS.Timeout[] = [];
    private stopped = false;
    constructor(private id: number, private token: string, private world: World, private db: Knex) {}

    async start(): Promise<void> {
        this.socket = ioc(BASE, { auth: { token: this.token, device: `loadbot-device-${this.id}` }, transports: ['websocket'], reconnection: true });
        this.socket.on('connect', () => this.socket.emit('join', this.id));
        this.socket.on('disconnect', (why: string) => { if (!this.stopped && why !== 'io client disconnect') socketDrops++; });
        this.socket.on('action_complete', () => { completions++; void this.reload(); });
        this.socket.on('bot_check_required', () => { void this.answerCheck(); });
        await this.reload();
        await this.startWork();
        this.timers.push(setInterval(() => this.socket.emit('activity'), 20_000 + Math.random() * 2000));
        this.timers.push(setInterval(() => this.socket.emit('telemetry', {
            clicks: 3, untrusted: 0, mouseClicks: 3, stillClicks: 0, sameSpot: 0, keys: 2,
            ivN: 2, ivSum: 40_000, ivSumSq: 9e8, ivMin: 12_000,
        }), 60_000));
        const chatEveryMs = 3_600_000 / Math.max(0.01, CHATS_PER_PLAYER_PER_HOUR);
        this.timers.push(setInterval(() => {
            void call(this.token, 'POST', '/api/chat/send', { channel: 'world', message: `Load test line from bot ${this.id}` });
        }, chatEveryMs * (0.5 + Math.random())));
    }

    private async startWork(): Promise<void> {
        const r = await call(this.token, 'POST', '/api/actions/woodcutting/start', { nodeId: this.world.nodeId });
        if (r.status === 423) void this.answerCheck();
    }

    /** What App.tsx does on every action_complete. */
    private async reload(): Promise<void> {
        await Promise.all([
            call(this.token, 'GET', '/api/player/me'),
            call(this.token, 'GET', '/api/inventory'),
            call(this.token, 'GET', '/api/location/current'),
            call(this.token, 'GET', '/api/mining/veins'),
        ]);
    }

    private async answerCheck(): Promise<void> {
        await new Promise(r => setTimeout(r, 2000 + Math.random() * 4000));
        const row = await this.db('players').where({ id: this.id }).first('bot_check_answer');
        if (row?.bot_check_answer === null || row?.bot_check_answer === undefined) return;
        botChecks++;
        await call(this.token, 'POST', '/api/actions/bot-check', { answer: row.bot_check_answer });
        const action = await this.db('player_actions').where({ player_id: this.id }).first('id');
        if (!action) await this.startWork();
    }

    stop(): void {
        this.stopped = true;
        for (const t of this.timers) clearInterval(t);
        this.socket?.disconnect();
    }
}

// ── The run ──────────────────────────────────────────────────────────────────

interface StageResult {
    players: number; requests: number; perSecond: number; failures: number; timeouts: number;
    byGroup: { group: string; n: number; p50: number; p95: number; p99: number; max: number }[];
    completionsPerMinute: number; expectedPerMinute: number; socketDrops: number; botChecks: number;
    tick: { p95: number; max: number; skipped: number }; overdueMax: number; loopP99Max: number;
    dbWaitingMax: number; dbUsedMax: number; errorsLogged: number; rssMax: number;
}

async function main(): Promise<void> {
    const db = knexLib({ client: 'pg', connection: DB_URL, pool: { min: 1, max: 4 } });
    process.env.DATABASE_URL = DB_URL;
    process.env.JWT_SECRET = JWT_SECRET;
    let server: ChildProcess | null = null;
    const bots: Bot[] = [];
    const report: StageResult[] = [];
    try {
        await db(`players`).where('username', 'like', `${PREFIX}%`).delete();
        const world = await findWorld(db);
        console.log(`Starting the server on port ${PORT} against ${new URL(DB_URL).pathname.slice(1)}...`);
        server = await startServer();

        const [admin] = await makePlayers(db, 0, 1, world);
        await db('players').where({ id: admin }).update({ is_admin: true });
        const adminToken = await token(db, admin);

        let made = 1;
        for (const level of LEVELS) {
            const want = level - bots.length;
            if (want > 0) {
                console.log(`\nStage: ${level} players. Making ${want} more...`);
                const ids = await makePlayers(db, made, want, world);
                made += want;
                // Arrive over about a minute, not all in the same instant.
                const gap = Math.min(250, 60_000 / want);
                for (const id of ids) {
                    const bot = new Bot(id, await token(db, id), world, db);
                    bots.push(bot);
                    void bot.start();
                    await new Promise(r => setTimeout(r, gap));
                }
            }
            // Measure only once everyone is working: one action's length (a level 1
            // Lanai chop is 45 seconds) for the newest arrivals' first to finish.
            console.log('  settling for a minute before measuring...');
            await new Promise(r => setTimeout(r, 60_000));
            samples = []; completions = 0; socketDrops = 0; botChecks = 0;
            const health: any[] = [];
            const started = Date.now();
            const healthTimer = setInterval(async () => {
                const r = await fetch(`${BASE}/api/admin/staff/health`, { headers: { Authorization: `Bearer ${adminToken}` } }).then(x => x.json()).catch(() => null);
                if (r) health.push(r);
            }, 10_000);
            console.log(`  holding ${level} players for ${STAGE_MINUTES} minutes...`);
            await new Promise(r => setTimeout(r, STAGE_MINUTES * 60_000));
            clearInterval(healthTimer);
            const seconds = (Date.now() - started) / 1000;
            // What the players' own timers say they should finish in a minute.
            const timers: { t: string }[] = await db('player_actions as a').join('players as p', 'p.id', 'a.player_id')
                .where('p.username', 'like', `${PREFIX}%`).select('a.last_timer_seconds as t');
            const expected = Math.round(timers.reduce((n, r) => n + 60 / Math.max(1, Number(r.t) || 45), 0));

            const groups = [...new Set(samples.map(s => s.group))].sort();
            const byGroup = groups.map(g => {
                const ms = samples.filter(s => s.group === g).map(s => s.ms).sort((a, b) => a - b);
                return { group: g, n: ms.length, p50: Math.round(pct(ms, 0.5)), p95: Math.round(pct(ms, 0.95)), p99: Math.round(pct(ms, 0.99)), max: Math.round(ms[ms.length - 1] ?? 0) };
            });
            const max = (f: (h: any) => number) => health.reduce((m, h) => Math.max(m, Number(f(h)) || 0), 0);
            const lastHealth = health[health.length - 1];
            const firstHealth = health[0];
            report.push({
                players: level,
                requests: samples.length,
                perSecond: Math.round(samples.length / seconds),
                failures: samples.filter(s => s.status >= 500 || s.status === 429).length,
                timeouts: samples.filter(s => s.status === -1).length,
                byGroup,
                completionsPerMinute: Math.round(completions / (seconds / 60)),
                expectedPerMinute: expected,
                socketDrops, botChecks,
                tick: { p95: max(h => h.tick.p95Ms), max: max(h => h.tick.maxMs), skipped: (lastHealth?.tick.skipped ?? 0) - (firstHealth?.tick.skipped ?? 0) },
                overdueMax: max(h => h.tick.overdueActions),
                loopP99Max: max(h => h.eventLoopMs.p99),
                dbWaitingMax: max(h => h.database?.waiting),
                dbUsedMax: max(h => h.database?.used),
                errorsLogged: (lastHealth?.errors.lastHour ?? 0) - (firstHealth?.errors.lastHour ?? 0),
                rssMax: max(h => h.memoryMb.rss),
            });
            const r = report[report.length - 1];
            console.log(`  ${r.perSecond} requests a second; slowest group's slow answers ${Math.max(...byGroup.map(g => g.p95))} ms; failures ${r.failures}, timeouts ${r.timeouts}; tick p95 ${r.tick.p95} ms; overdue at most ${r.overdueMax}; database waiting at most ${r.dbWaitingMax}`);
        }
    } finally {
        for (const b of bots) b.stop();
        if (report.length) writeReport(report);
        server?.kill('SIGTERM');
        const gone = await db('players').where('username', 'like', `${PREFIX}%`).delete().catch(() => 0);
        console.log(`\nDeleted ${gone} load-test players.`);
        await db.destroy();
    }
}

/** A stage "bends" when answers slow past a person's patience or the tick falls behind. */
function bent(r: StageResult): string[] {
    const why: string[] = [];
    const slow = Math.max(...r.byGroup.map(g => g.p95));
    if (slow > 1000) why.push(`slow answers (${slow} ms at the 95th percentile)`);
    if (r.failures + r.timeouts > r.requests * 0.01) why.push(`${r.failures + r.timeouts} failed requests`);
    if (r.overdueMax > 50) why.push(`${r.overdueMax} actions overdue`);
    if (r.tick.skipped > 5) why.push(`the tick skipped ${r.tick.skipped} times`);
    if (r.dbWaitingMax > 5) why.push(`${r.dbWaitingMax} requests waiting for a database connection`);
    if (r.completionsPerMinute < r.expectedPerMinute * 0.8) why.push(`only ${r.completionsPerMinute} of about ${r.expectedPerMinute} completions a minute`);
    return why;
}

function writeReport(stages: StageResult[]): void {
    const lines: string[] = [];
    lines.push(`# Load test, ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`, '');
    lines.push(`Stages of ${STAGE_MINUTES} minutes; every player chopping Lanai at level 1 and reloading as the page does. Times in ms.`, '');
    lines.push('| Players | Requests/s | Slowest p95 | Failed | Timed out | Completions/min (expected) | Tick p95 / max | Tick skips | Overdue max | Loop p99 | DB used / waiting | Errors | Memory MB | Verdict |');
    lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
    for (const r of stages) {
        const why = bent(r);
        lines.push(`| ${r.players} | ${r.perSecond} | ${Math.max(...r.byGroup.map(g => g.p95))} | ${r.failures} | ${r.timeouts} | ${r.completionsPerMinute} (${r.expectedPerMinute}) | ${r.tick.p95} / ${r.tick.max} | ${r.tick.skipped} | ${r.overdueMax} | ${r.loopP99Max} | ${r.dbUsedMax} / ${r.dbWaitingMax} | ${r.errorsLogged} | ${r.rssMax} | ${why.length ? `**bent:** ${why.join('; ')}` : 'held'} |`);
    }
    lines.push('', '## Answers by kind of request', '');
    for (const r of stages) {
        lines.push(`### ${r.players} players`, '', '| Request | Count | p50 | p95 | p99 | Max |', '|---|---|---|---|---|---|');
        for (const g of r.byGroup) lines.push(`| ${g.group} | ${g.n} | ${g.p50} | ${g.p95} | ${g.p99} | ${g.max} |`);
        lines.push('');
    }
    const firstBent = stages.find(r => bent(r).length);
    lines.push(firstBent ? `**First stage to bend: ${firstBent.players} players.**` : '**Every stage held.** Run larger levels to find the limit.');
    const text = lines.join('\n');
    console.log('\n' + text);
    fs.writeFileSync(path.resolve(__dirname, '../../loadtest-report.md'), text + '\n');
}

main().then(() => process.exit(0)).catch(err => { console.error(`\nLoad test failed: ${err?.message ?? err}`); process.exit(1); });
