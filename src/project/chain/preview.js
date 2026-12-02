/*
 * YOUR CODE (on-chain, read only). Loads what a purchase or sign-up preview needs and runs it.
 * The rules live in simulate.js; this file only reads the contract, packed through Multicall3 (multiRead.js),
 * a few requests per preview: the plan (cached), then the parts of the boards the preview walks into.
 */

import { cachedRead } from "../../engine/chain/cache";
import { box, readRpc } from "../../engine/chain/connect";
import { metered } from "../../engine/chain/rpcMeter";
import { ApexContract } from "../../generated/contracts/apexmatrix";
import { toPlanView } from "./viewParse";
import { multiRead } from "./multiRead";
import { emptyState, runPreview, NeedData } from "./simulate";

// Small views of ApexMatrix the page views do not cover (they are in the deployed contract)
const VIEWS = {
    address: ApexContract.address,
    abi: [
        "function getSettings() view returns (uint256 referralBps, uint256 rankCount, uint256 stepsPerTx, bool rebirthUnderSelf)",
        "function queueLength() view returns (uint256)",
        "function getPosition(uint256 rank, uint256 index) view returns ((uint64 member, uint64 createdAt, uint8 filled, uint8 openDepth, uint8 from, uint64 parent, uint64 left, uint64 right))",
        "function getMember(uint256 id) view returns ((address account, uint64 sponsor, uint64 joinedAt, uint32 directs, uint32 positions, uint32 cycles, uint256 referralEarned, uint256 boardEarned))",
        "function balancesOf(uint256 id) view returns (uint256[] list)",
        "function positionsOf(uint256 id, uint256 rank) view returns (uint256[] list)",
    ],
};

const MAX_ROUNDS = 120;
// Read everything up front when it stays small: the whole Rank 1 tree, every member, and the boards the next
// IDs of every rank land on. About 3 calls per member; above this many calls the preview reads in rounds instead.
const BULK_LIMIT = 9000;
const BULK_CHUNK = 800;         // getPosition / getMember / balancesOf are small: 800 per eth_call is ~300 kB
const AHEAD = 64;               // IDs ahead per rank (the contract places at most stepsPerTx per transaction)      // a long chain of move-ups (a Rank 15 cycle makes 13 IDs) needs many small rounds
const matrix = () => metered(box.createWeb3Contract(ApexContract, readRpc()), "ApexMatrix");

/** One packed read of state keys ("pos:2:5", "member:7", "bal:7", "first:7", "settings") into `state` */
const load = async (state, keys, options) => {
    const list = [ ...new Set(keys) ].filter((key) => !has(state, key));
    if (!list.length) return [];
    const calls = list.map((key) => {
        const [ kind, a, b ] = key.split(":");
        if (kind === "settings") return [ "getSettings", [] ];
        if (kind === "queue") return [ "queueLength", [] ];
        if (kind === "pos") return [ "getPosition", [ BigInt(a), BigInt(b) ] ];
        if (kind === "member") return [ "getMember", [ BigInt(a) ] ];
        if (kind === "bal") return [ "balancesOf", [ BigInt(a) ] ];
        if (kind === "first") return [ "positionsOf", [ BigInt(a), 1n ] ];
        throw new Error(`Unknown preview key ${key}`);
    });
    const answers = await withRetry(() => multiRead(VIEWS, calls, options));
    const found = [];
    answers.forEach((v, i) => {
        const [ kind, a, b ] = list[i].split(":");
        if (kind === "settings") state.settings = { stepsPerTx: Number(v.stepsPerTx), rebirthUnderSelf: Boolean(v.rebirthUnderSelf) };
        else if (kind === "queue") { state.queue = Number(v); state.queueLoaded = true; }
        else if (kind === "pos") {
            const p = { member: Number(v.member), filled: Number(v.filled), openDepth: Number(v.openDepth), from: Number(v.from), parent: Number(v.parent), left: Number(v.left), right: Number(v.right) };
            state.positions.set(`${a}:${b}`, p);
            found.push({ rank: Number(a), ...p });
        } else if (kind === "member") state.members.set(Number(a), { account: String(v.account), sponsor: Number(v.sponsor) });
        else if (kind === "bal") state.balances.set(Number(a), [ ...v ].map((x) => BigInt(x)));
        else if (kind === "first") state.firstIds.set(Number(a), v.length ? Number(v[0]) : null);
    });
    return found;
};

const has = (state, key) => {
    const [ kind, a, b ] = key.split(":");
    if (kind === "settings") return Boolean(state.settings);
    if (kind === "queue") return state.queueLoaded;
    if (kind === "pos") return state.positions.has(`${a}:${b}`);
    if (kind === "member") return state.members.has(Number(a));
    if (kind === "bal") return state.balances.has(Number(a));
    if (kind === "first") return state.firstIds.has(Number(a));
    return false;
};

/**
 * Reads keys, then in the same round: in Rank 1 the path _openSlotUnder takes down from every ID read (one level per
 * request, both IDs below a full one), and the owner (member + balances) of every ID read on the way.
 */
const loadRound = async (state, keys) => {
    await load(state, keys);
    const touched = keys.filter((key) => key.startsWith("pos:")).map((key) => key.split(":").slice(1).map(Number));
    let walk = touched.filter(([ rank ]) => rank === 1).map(([ , index ]) => index);
    for (let depth = 0; depth < 48 && walk.length; depth++) {
        const missingKids = [];
        const next = [];
        for (const index of walk) {
            const p = state.positions.get(`1:${index}`);
            if (!p || p.filled < 2) continue;
            const left = state.positions.get(`1:${p.left}`);
            const right = state.positions.get(`1:${p.right}`);
            if (!left || !right) { missingKids.push(`pos:1:${p.left}`, `pos:1:${p.right}`); next.push(index); continue; }
            const down = left.openDepth <= right.openDepth ? p.left : p.right;
            touched.push([ 1, down ]);
            next.push(down);
        }
        if (missingKids.length) await load(state, missingKids);
        walk = next;
    }
    const owners = touched.map(([ rank, index ]) => state.positions.get(`${rank}:${index}`)?.member).filter((m) => m !== undefined);
    await load(state, owners.flatMap((m) => [ `member:${m}`, `bal:${m}` ]));
};

/** Public RPCs refuse bursts; a refused read is tried again after a short wait */
const withRetry = async (read, tries = 5) => {
    for (let n = 1; ; n++) {
        try { return await read(); } catch (error) {
            if (n >= tries) throw error;
            await new Promise((resolve) => setTimeout(resolve, 600 * 2 ** (n - 1)));
        }
    }
};

/**
 * Preview of a purchase or a sign-up for the contract as it is now.
 *
 * @param {object} wallet
 * @param {object} action  { kind: "buy", memberId, rank, count } or { kind: "join", sponsorId, account }
 */
export async function getPreview(wallet, action) {
    const plan = toPlanView(await withRetry(() => cachedRead("plan", () => matrix().methods.getPlanView().call(), { ttl: 60_000 })));
    const state = emptyState();
    for (const r of plan.ranks) {
        state.rules[r.rank] = { cost: r.cost, inflow: r.inflow, firstPayout: r.firstPayout, fee: r.fee, upgradeCost: r.upgradeCost, next: r.next, rebirths: r.rebirths };
        state.counts[r.rank] = r.positions;
    }
    state.memberCount = plan.memberCount;

    // Everything at once (a few big packed reads sent together) while the tree is small enough
    const rank1 = plan.ranks.find((r) => r.rank === 1)?.positions ?? 0;
    const bulk = [ "settings", "queue" ];
    for (let i = 0; i < rank1; i++) bulk.push(`pos:1:${i}`);
    for (const r of plan.ranks) {
        if (r.rank === 1 || r.positions === 0) continue;
        for (let i = r.positions; i < r.positions + AHEAD; i++) bulk.push(`pos:${r.rank}:${Math.floor((i - 1) / 2)}`);
    }
    for (let id = 1; id <= plan.memberCount; id++) bulk.push(`member:${id}`, `bal:${id}`, `first:${id}`);
    if (bulk.length <= BULK_LIMIT) {
        try { await load(state, bulk, { chunk: BULK_CHUNK, parallel: 3 }); } catch (error) { console.warn("Preview: the big read was refused, reading in rounds instead.", error); }
    }

    // Round mode (also fills anything the big read did not cover): settings, queue, the boards the next IDs land on,
    // and the people this is about
    const first = [ "settings", "queue" ];
    // the boards the next few IDs of every rank land on (rank 2 and up fill in index order)
    for (const r of plan.ranks) {
        if (r.rank === 1 || r.positions === 0) continue;
        for (let i = r.positions; i < r.positions + 6; i++) first.push(`pos:${r.rank}:${Math.floor((i - 1) / 2)}`);
    }
    if (action.kind === "buy") first.push(`member:${action.memberId}`, `bal:${action.memberId}`, `first:${action.memberId}`);
    else first.push(`member:${action.sponsorId}`, `first:${action.sponsorId}`);
    await loadRound(state, first);

    for (let round = 0; round < MAX_ROUNDS; round++) {
        try {
            const result = runPreview(state, action);
            return {
                wallet, action, ...result,
                tokenSymbol: plan.tokenSymbol, tokenDecimals: plan.tokenDecimals,
                tiers: plan.ranks.map((r) => r.tier), rules: state.rules, stepsPerTx: state.settings.stepsPerTx,
            };
        } catch (error) {
            if (!(error instanceof NeedData)) throw error;
            await loadRound(state, error.keys.flatMap((key) => (key.startsWith("first:") ? [ key, `member:${key.split(":")[1]}` ] : [ key ])));
        }
    }
    throw new Error("The preview needed too much data. Try again.");
}
