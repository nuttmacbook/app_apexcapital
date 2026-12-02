/*
 * YOUR CODE (on-chain rules, no wallet needed). Preview of a purchase (buyRank) or a sign-up (register):
 * which IDs it creates, where each one lands, who is paid what, and which automatic move-ups it sets off.
 *
 * This file mirrors ApexMatrix exactly (register, buyRank, _process, _place, _addBalance, _upgrade,
 * _entryPoint, _openSlotUnder, _refreshOpenDepth, _payReferral) on a copy of the contract's state, so nothing is
 * sent and nothing is signed. The copy is read lazily: `runPreview` stops with NeedData when it meets a value it
 * does not have yet, the loader (src/project/chain/preview.js) reads those values in one packed request and runs
 * it again. The result is for the contract as it is at the moment of reading.
 *
 * All amounts are BigInt in token units.
 */

/** Thrown when the copy of the state misses something; `keys` says what to read */
export class NeedData extends Error {
    constructor(keys) {
        super("More contract data is needed for the preview.");
        this.keys = keys;
    }
}

/**
 * The state the preview starts from. Filled by the loader; every map can be partial.
 *   rules      { [rank]: { cost, inflow, firstPayout, fee, upgradeCost, next, rebirths: [{ rank, count }] } }
 *   counts     { [rank]: number of IDs in the rank }  (the next ID gets this index)
 *   settings   { stepsPerTx, rebirthUnderSelf }
 *   queue      IDs already waiting in the contract's queue
 *   memberCount
 *   positions  Map "rank:index" -> { member, filled, openDepth, from, parent, left, right }
 *   members    Map id -> { account, sponsor }
 *   balances   Map id -> [ balance of rank 1, rank 2, … ]
 *   firstIds   Map id -> index of the member's first Rank 1 ID (null when none)
 */
export const emptyState = () => ({
    rules: {}, counts: {}, settings: null, queue: 0, memberCount: 0,
    positions: new Map(), members: new Map(), balances: new Map(), firstIds: new Map(),
});

/**
 * Runs one sign-up or purchase on a copy of `base`.
 *
 * @param {object} base     from emptyState(), filled by the loader
 * @param {object} action   { kind: "join", sponsorId, account } or { kind: "buy", memberId, rank, count }
 * @returns {object}        { me, pay, events, queued, balancesAfter, stepsUsed, queueAhead }
 * @throws {NeedData}       when base misses a value; read `keys` and run again
 */
export function runPreview(base, action) {
    const need = new Set();
    const missing = (key) => { need.add(key); throw new NeedData([ ...need ]); };

    // Changes made by this preview sit on top of the base state
    const positions = new Map();
    const members = new Map();
    const balances = new Map();
    const firstIds = new Map();
    const counts = {};

    const rule = (rank) => base.rules[rank] ?? missing(`rules`);
    const pos = (rank, index) => positions.get(`${rank}:${index}`) ?? base.positions.get(`${rank}:${index}`) ?? missing(`pos:${rank}:${index}`);
    const setPos = (rank, index, value) => positions.set(`${rank}:${index}`, value);
    const member = (id) => members.get(id) ?? base.members.get(id) ?? missing(`member:${id}`);
    const balance = (id, rank) => {
        if (balances.has(`${id}:${rank}`)) return balances.get(`${id}:${rank}`);
        const list = base.balances.get(id) ?? missing(`bal:${id}`);
        return list[rank - 1] ?? 0n;
    };
    const setBalance = (id, rank, value) => balances.set(`${id}:${rank}`, value);
    const firstId = (id) => (firstIds.has(id) ? firstIds.get(id) : (base.firstIds.has(id) ? base.firstIds.get(id) : missing(`first:${id}`)));
    const count = (rank) => counts[rank] ?? base.counts[rank] ?? missing(`rules`);
    if (!base.settings) missing("settings");

    const events = [];
    const jobs = [];
    let me = 0;
    let pay = null;

    /* _upgrade: an ID in the next rank, the rebirth IDs, the company remainder */
    const upgrade = (id, rank, bought) => {
        const r = rule(rank);
        const made = [];
        if (r.next) { jobs.push({ rank: r.next, member: id, from: rank }); made.push(r.next); }
        for (const { rank: to, count: n } of r.rebirths ?? []) for (let k = 0; k < n; k++) { jobs.push({ rank: to, member: id, from: rank }); made.push(to); }
        events.push({ type: "upgrade", member: id, rank, bought, fee: r.fee ?? 0n, ranks: made });
    };

    /* _addBalance: at most one upgrade per addition */
    const addBalance = (id, rank, amount) => {
        const price = rule(rank).upgradeCost;
        const before = balance(id, rank);
        let after = before + amount;
        let upgraded = false;
        if (price > 0n && after >= price) { after -= price; upgraded = true; }
        setBalance(id, rank, after);
        return { before, added: amount, price, after, upgraded, finish: () => upgraded && upgrade(id, rank, false) };
    };

    /* _entryPoint: the Rank 1 ID a new Rank 1 ID goes under */
    const entryPoint = (id, from) => {
        const sponsor = member(id).sponsor;
        const owner = (sponsor === 0 || (from !== 0 && base.settings.rebirthUnderSelf)) ? id : sponsor;
        const first = firstId(owner);
        return first ?? 0;
    };

    /* _openSlotUnder: shallowest open slot, left first */
    const openSlotUnder = (node) => {
        while (pos(1, node).filled === 2) {
            const p = pos(1, node);
            node = pos(1, p.left).openDepth <= pos(1, p.right).openDepth ? p.left : p.right;
        }
        return node;
    };

    /* _refreshOpenDepth */
    const refreshOpenDepth = (start) => {
        let node = start;
        for (;;) {
            const p = pos(1, node);
            let depth = 0;
            if (p.filled === 2) {
                const l = pos(1, p.left).openDepth;
                const r = pos(1, p.right).openDepth;
                depth = Math.min(l, r) + 1;
            }
            if (depth === p.openDepth) return;
            setPos(1, node, { ...p, openDepth: depth });
            if (node === 0) return;
            node = p.parent;
        }
    };

    /* _place */
    const place = (rank, id, from, step) => {
        const r = rule(rank);
        const index = count(rank);
        counts[rank] = index + 1;
        const above = rank === 1 ? openSlotUnder(entryPoint(id, from)) : Math.floor((index - 1) / 2);
        setPos(rank, index, { member: id, filled: 0, openDepth: 0, from, parent: above, left: 0, right: 0 });
        if (rank === 1 && firstId(id) === null) firstIds.set(id, index);

        const board = pos(rank, above);
        const slot = board.filled === 0 ? "left" : "right";
        setPos(rank, above, { ...board, filled: board.filled + 1, left: slot === "left" ? index : board.left, right: slot === "right" ? index : board.right });
        if (rank === 1) refreshOpenDepth(above);

        const event = { type: "place", step, rank, index, member: id, from, above, owner: board.member, slot, cash: 0n, referral: null };
        if (r.cost > r.inflow) event.referral = { sponsor: member(id).sponsor, amount: r.cost - r.inflow };
        let toBalance = r.inflow;
        if (slot === "left") { event.cash = r.firstPayout; toBalance -= r.firstPayout; }
        event.balance = toBalance > 0n ? addBalance(board.member, rank, toBalance) : null;
        events.push(event);
        event.balance?.finish();
        if (event.balance) delete event.balance.finish;
    };

    /* register / buyRank */
    if (action.kind === "join") {
        me = base.memberCount + 1;
        if (!(action.sponsorId > 0 && action.sponsorId <= base.memberCount)) throw new Error("There is no member with that ID.");
        members.set(me, { account: action.account ?? "", sponsor: action.sponsorId });
        firstIds.set(me, null);
        pay = { total: rule(1).cost, fromBalance: 0n, fromWallet: rule(1).cost };
        events.push({ type: "pay", ...pay });
        jobs.push({ rank: 1, member: me, from: 0 });
    } else {
        me = action.memberId;
        const below = action.rank - 1;
        const have = balance(me, below);
        const total = rule(below).upgradeCost * BigInt(action.count);
        pay = { total, fromBalance: have, fromWallet: total - have, rank: action.rank, count: action.count };
        setBalance(me, below, 0n);
        events.push({ type: "pay", ...pay });
        for (let n = 0; n < action.count; n++) upgrade(me, below, true);
    }

    /* _process: IDs already in the queue go first and use steps; their own effects are unknown here */
    const queueAhead = base.queue;
    let steps = Math.max(0, base.settings.stepsPerTx - queueAhead);
    let step = 0;
    while (steps > 0 && jobs.length) {
        const job = jobs.shift();
        place(job.rank, job.member, job.from, ++step);
        steps -= 1;
    }

    // Upgrade balances that changed, per member and rank
    const balancesAfter = [ ...balances.entries() ].map(([ key, after ]) => {
        const [ id, rank ] = key.split(":").map(Number);
        return { member: id, rank, after, price: rule(rank).upgradeCost };
    });

    return { me, pay, events, queued: jobs, balancesAfter, stepsUsed: step, queueAhead };
}
