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

const MAX_ROUNDS = 40;
const matrix = () => metered(box.createWeb3Contract(ApexContract, readRpc()), "ApexMatrix");

/** One packed read of state keys ("pos:2:5", "member:7", "bal:7", "first:7", "settings") into `state` */
const load = async (state, keys) => {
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
    const answers = await multiRead(VIEWS, calls);
    const found = [];
    answers.forEach((v, i) => {
        const [ kind, a, b ] = list[i].split(":");
        if (kind === "settings") state.settings = { stepsPerTx: Number(v.stepsPerTx), rebirthUnderSelf: Boolean(v.rebirthUnderSelf) };
        else if (kind === "queue") state.queue = Number(v);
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

/** Reads keys, then (same round) the owner of every board read and, in Rank 1, the two IDs below a full board */
const loadRound = async (state, keys) => {
    const boards = await load(state, keys);
    const more = boards.flatMap((p) => [
        `member:${p.member}`, `bal:${p.member}`,
        ...(p.rank === 1 && p.filled === 2 ? [ `pos:1:${p.left}`, `pos:1:${p.right}` ] : []),
    ]);
    const deeper = await load(state, more);
    // A Rank 1 walk goes down one more level from the children just read
    await load(state, deeper.flatMap((p) => [ `member:${p.member}`, `bal:${p.member}` ]));
};

/**
 * Preview of a purchase or a sign-up for the contract as it is now.
 *
 * @param {object} wallet
 * @param {object} action  { kind: "buy", memberId, rank, count } or { kind: "join", sponsorId, account }
 */
export async function getPreview(wallet, action) {
    const plan = toPlanView(await cachedRead("plan", () => matrix().methods.getPlanView().call(), { ttl: 60_000 }));
    const state = emptyState();
    for (const r of plan.ranks) {
        state.rules[r.rank] = { cost: r.cost, inflow: r.inflow, firstPayout: r.firstPayout, fee: r.fee, upgradeCost: r.upgradeCost, next: r.next, rebirths: r.rebirths };
        state.counts[r.rank] = r.positions;
    }
    state.memberCount = plan.memberCount;

    // First round: settings, queue, the boards the next ID of every rank lands on, and the people this is about
    const first = [ "settings", "queue" ];
    for (const r of plan.ranks) if (r.rank > 1 && r.positions > 0) first.push(`pos:${r.rank}:${Math.floor((r.positions - 1) / 2)}`, `pos:${r.rank}:${Math.floor(r.positions / 2)}`);
    if (action.kind === "buy") first.push(`member:${action.memberId}`, `bal:${action.memberId}`, `first:${action.memberId}`);
    else first.push(`member:${action.sponsorId}`, `first:${action.sponsorId}`);
    await loadRound(state, first);
    state.queueLoaded = true;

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
