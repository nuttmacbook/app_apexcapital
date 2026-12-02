import { moneyText } from "./parts";
import { t } from "../../lang";
import { memberLabel, positionLabel } from "./ids";

/*
 * YOUR CODE (off-chain). "See what happens" panel for a purchase (Move up a rank) or a sign-up (Join):
 * what is paid, every ID it creates and where it lands, who is paid what, and the automatic move-ups it sets off.
 * `data` comes from getPreview() in src/project/chain (worked out from the contract as it is now; nothing is sent).
 */

const isMe = (data, id) => id === data.me;
const who = (data, id) => (isMe(data, id) ? t("You") : t("Member {member}", { member: memberLabel(id) }));
const whose = (data, id) => (isMe(data, id) ? t("Your") : t("{member}'s", { member: t("Member {member}", { member: memberLabel(id) }) }));
const idName = (rank, index) => `R${rank} ${positionLabel(rank, index)}`;

const tile = (label, value, look = "text-text") => /*html*/`
    <div class="min-w-0 rounded-xl border border-edge bg-card px-3 py-2.5">
        <dt class="truncate text-[11px] text-soft">${label}</dt>
        <dd class="figure mt-0.5 truncate text-[15px] font-bold ${look}">${value}</dd>
    </div>
`;

const line = (label, value, look = "text-text") => /*html*/`
    <div class="flex items-baseline justify-between gap-3 text-[13px]">
        <span class="text-soft">${label}</span>
        <span class="figure shrink-0 font-semibold ${look}">${value}</span>
    </div>
`;

/** What is paid, and where it goes first */
const paySection = (data) => {
    const p = data.pay;
    if (data.action.kind === "join") {
        const rule = data.rules[1];
        return /*html*/`
            <section class="flex flex-col gap-2 rounded-xl border border-edge bg-card px-4 py-3">
                ${line(t("Sign-up"), moneyText(data, p.total), "text-gold-200")}
                ${rule.cost > rule.inflow ? line(t("Invite reward to your sponsor"), moneyText(data, rule.cost - rule.inflow), "text-soft") : ""}
                ${line(t("Into the board above your new ID"), moneyText(data, rule.inflow), "text-mint-300")}
            </section>
        `;
    }
    const below = p.rank - 1;
    return /*html*/`
        <section class="flex flex-col gap-2 rounded-xl border border-edge bg-card px-4 py-3">
            ${line(t("Price ({count} × {each})", { count: p.count, each: moneyText(data, data.rules[below].upgradeCost) }), moneyText(data, p.total))}
            ${line(t("From your Rank {rank} upgrade balance", { rank: below }), `− ${moneyText(data, p.fromBalance)}`, "text-mint-300")}
            <div class="border-t border-edge pt-2">${line(t("You pay now"), moneyText(data, p.fromWallet), "text-gold-200")}</div>
        </section>
    `;
};

/** One step: an ID placed, or a move-up it set off */
const stepRow = (data, e) => {
    if (e.type === "upgrade") {
        const made = e.ranks.map((r) => `Rank ${r}`).join(", ") + (e.times > 1 ? ` (× ${e.times})` : "");
        return /*html*/`
            <li class="ml-10 rounded-xl ${e.bought ? "border border-edge" : "bg-mint-900/60"} px-3 py-2 text-[12px]">
                <p class="font-semibold ${e.bought ? "text-text" : "text-mint-200"}">${e.bought
                    ? (e.times > 1 ? t("Your purchase: {count} move-ups out of Rank {rank}", { count: e.times, rank: e.rank }) : t("Your purchase: one move-up out of Rank {rank}", { rank: e.rank }))
                    : t("{who} moves up out of Rank {rank} automatically", { who: who(data, e.member), rank: e.rank })}</p>
                <p class="mt-0.5 text-soft">${t("New IDs to place: {ranks}", { ranks: made })}${e.fee > 0n ? ` · ${t("company {amount}", { amount: moneyText(data, e.fee * BigInt(e.times ?? 1)) })}` : ""}</p>
            </li>
        `;
    }
    const b = e.balance;
    const left = e.slot === "left";
    return /*html*/`
        <li class="flex gap-3">
            <span class="figure flex size-7 shrink-0 items-center justify-center rounded-full ${isMe(data, e.member) ? "bg-gold-300/15 text-gold-200" : "border border-edge-hi text-soft"} text-[12px] font-bold">${e.step}</span>
            <div class="flex min-w-0 flex-1 flex-col gap-1">
                <p class="text-[14px] font-semibold text-text">${t("New ID {id} ({who}) goes under {above}", { id: `<span class="${isMe(data, e.member) ? "text-gold-200" : "text-mint-200"}">${idName(e.rank, e.index)}</span>`, who: who(data, e.member), above: idName(e.rank, e.above) })}</p>
                <p class="text-[12px] text-soft">${who(data, e.owner)} · ${left ? t("left slot (first)") : t("right slot (second)")}</p>
                ${e.referral ? line(t("Invite reward to {who}", { who: e.referral.sponsor ? who(data, e.referral.sponsor) : t("the company") }), moneyText(data, e.referral.amount), "text-soft") : ""}
                ${e.cash > 0n ? line(t("Paid to {who}", { who: who(data, e.owner) }), `+${moneyText(data, e.cash)}`, "text-gold-200") : ""}
                ${b ? /*html*/`
                    <div class="flex items-baseline justify-between gap-3 text-[13px]">
                        <span class="text-soft">${t("{whose} Rank {rank} balance", { whose: whose(data, e.owner), rank: e.rank })}</span>
                        <span class="figure shrink-0">${moneyText(data, b.before)} + ${moneyText(data, b.added)} → <b class="${b.upgraded ? "text-mint-300" : "text-text"}">${b.upgraded ? moneyText(data, b.price) : moneyText(data, b.after)}</b> / ${moneyText(data, b.price)}</span>
                    </div>
                ` : ""}
            </div>
        </li>
    `;
};

/** Events to list: the purchase's move-ups (all alike) shown once with a count */
const steps = (data) => data.events.filter((e) => e.type !== "pay").reduce((list, e) => {
    const last = list.at(-1);
    if (e.type === "upgrade" && e.bought && last?.type === "upgrade" && last.bought && last.rank === e.rank) last.times += 1;
    else list.push(e.type === "upgrade" ? { ...e, times: 1 } : e);
    return list;
}, []);

const mine = (data) => {
    const ids = data.events.filter((e) => e.type === "place" && isMe(data, e.member));
    const balances = data.balancesAfter.filter((b) => isMe(data, b.member)).sort((a, b) => a.rank - b.rank);
    if (!ids.length && !balances.length) return "";
    return /*html*/`
        <section class="flex flex-col gap-2">
            <h3 class="text-[12px] font-semibold uppercase tracking-[0.06em] text-soft">${t("Yours after this")}</h3>
            ${ids.map((e) => {
                const fp = data.rules[e.rank].firstPayout;
                return /*html*/`
                    <div class="flex items-center justify-between gap-3 rounded-xl border border-edge bg-card px-3 py-2.5 text-[13px]">
                        <span><b class="figure">${idName(e.rank, e.index)}</b> <span class="text-soft">· 0/2</span></span>
                        <span class="text-right text-soft">${fp > 0n ? t("next ID below pays you {amount}", { amount: `<b class="figure text-gold-200">${moneyText(data, fp)}</b>` }) : t("both slots go to your balance")}</span>
                    </div>
                `;
            }).join("")}
            ${balances.length ? /*html*/`<p class="text-[12px] text-soft">${t("Upgrade balances after")}: ${balances.map((b) => `Rank ${b.rank} <b class="figure text-text">${moneyText(data, b.after)}</b> / ${moneyText(data, b.price)}`).join(" · ")}</p>` : ""}
        </section>
    `;
};

const buyOrWait = (data) => {
    if (data.action.kind !== "buy" || data.pay.count !== 1) return "";
    const below = data.pay.rank - 1;
    const price = data.rules[below].upgradeCost;
    const still = price - data.pay.fromBalance;
    return /*html*/`
        <section class="flex flex-col gap-2">
            <h3 class="text-[12px] font-semibold uppercase tracking-[0.06em] text-soft">${t("Buy now or wait")}</h3>
            <div class="grid grid-cols-2 gap-2">
                <div class="flex flex-col gap-1 rounded-xl border border-gold-500/60 bg-gold-300/[0.04] p-3">
                    <span class="text-[13px] font-bold text-text">${t("Buy now")}</span>
                    <span class="text-[12px] text-soft">${t("Pay {amount} and get the Rank {rank} ID today.", { amount: `<b class="figure text-gold-200">${moneyText(data, data.pay.fromWallet)}</b>`, rank: data.pay.rank })}</span>
                </div>
                <div class="flex flex-col gap-1 rounded-xl border border-edge-hi p-3">
                    <span class="text-[13px] font-bold text-text">${t("Wait")}</span>
                    <span class="text-[12px] text-soft">${t("Pay nothing. You move up on your own once {amount} more reaches your Rank {rank} balance from the IDs below yours.", { amount: `<b class="figure text-text">${moneyText(data, still)}</b>`, rank: below })}</span>
                </div>
            </div>
        </section>
    `;
};

const notes = (data) => [
    data.queueAhead > 0 ? t("{count} IDs were already waiting in the contract's queue. They are placed first, and what they set off is not in this preview, so the result can differ.", { count: data.queueAhead }) : "",
    data.queued.length ? t("The contract places up to {steps} IDs per transaction. {count} more from this one wait in the queue and are placed by the next sign-up, purchase or queue run.", { steps: data.stepsPerTx, count: data.queued.length }) : "",
].filter(Boolean).map((text) => /*html*/`<p class="rounded-xl border border-gold-500/50 bg-gold-300/[0.05] px-3 py-2 text-[12px] leading-relaxed text-gold-200">${text}</p>`).join("");

/** The whole panel body */
const previewBody = (data) => {
    const placed = data.events.filter((e) => e.type === "place");
    const mineCount = placed.filter((e) => isMe(data, e.member)).length;
    const cashToMe = placed.filter((e) => isMe(data, e.owner)).reduce((s, e) => s + e.cash, 0n);
    const moveUps = data.events.filter((e) => e.type === "upgrade" && !e.bought).length;
    const title = data.action.kind === "join"
        ? t("If you join under {member}", { member: t("Member {member}", { member: memberLabel(data.action.sponsorId) }) })
        : t("If you buy Rank {rank} × {count}", { rank: data.pay.rank, count: data.pay.count });
    return /*html*/`
        <header class="flex flex-col gap-1">
            <h2 id="preview-title" class="text-xl font-bold text-text">${title}</h2>
            <p class="text-[12px] text-soft">${t("Worked out from the contract as it is right now. Nothing is sent.")}</p>
        </header>
        <dl class="grid grid-cols-3 gap-2">
            ${tile(t("You pay"), moneyText(data, data.pay.fromWallet), "text-gold-200")}
            ${tile(t("New IDs for you"), String(mineCount))}
            ${tile(t("Cash to you now"), moneyText(data, cashToMe), cashToMe > 0n ? "text-gold-200" : "text-text")}
        </dl>
        ${paySection(data)}
        ${notes(data)}
        <section class="flex flex-col gap-3">
            <h3 class="text-[12px] font-semibold uppercase tracking-[0.06em] text-soft">${t("What happens, step by step")}${moveUps ? ` · <span class="text-mint-300">${moveUps === 1 ? t("1 automatic move-up") : t("{count} automatic move-ups", { count: moveUps })}</span>` : ""}</h3>
            <ol class="flex flex-col gap-3">${steps(data).map((e) => stepRow(data, e)).join("")}</ol>
        </section>
        ${mine(data)}
        ${buyOrWait(data)}
    `;
};

const loading = /*html*/`
    <div class="flex flex-col gap-4" aria-busy="true">
        <div class="skeleton h-7 w-48 rounded-lg"></div>
        <div class="grid grid-cols-3 gap-2"><div class="skeleton h-14 rounded-xl"></div><div class="skeleton h-14 rounded-xl"></div><div class="skeleton h-14 rounded-xl"></div></div>
        <div class="skeleton h-24 rounded-xl"></div>
        <div class="skeleton h-48 rounded-xl"></div>
    </div>
`;

const failed = (err) => /*html*/`
    <div class="flex flex-col gap-3" role="alert">
        <p class="font-semibold text-text">${t("The preview could not be worked out.")}</p>
        <p class="text-sm text-soft">${t(err?.message && !/fetch|network/i.test(err.message) ? err.message : "The network did not answer. Check your connection and try again.")}</p>
    </div>
`;

/* ------------------------------------ the panel (bottom sheet on phones, centred on wide screens) */

let panel = null;
let lastFocus = null;
const onKey = (event) => { if (event.key === "Escape") closePreview(); };

function closePreview() {
    if (!panel) return;
    panel.remove();
    panel = null;
    document.removeEventListener("keydown", onKey);
    document.documentElement.classList.remove("overflow-hidden");
    lastFocus?.focus?.({ preventScroll: true });
}

/**
 * Opens the panel and runs the preview.
 * @param {Function} load       () => Promise<data>
 * @param {object} options      confirmLabel + confirmOnclick: the real action ("Approve and buy" → doBuyRank())
 */
function openPreview(load, { confirmLabel = "", confirmOnclick = "" } = {}) {
    closePreview();
    lastFocus = document.activeElement;
    panel = document.createElement("div");
    panel.className = "fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6";
    panel.innerHTML = /*html*/`
        <div class="absolute inset-0 bg-black/70 backdrop-blur-[2px]" data-preview-close></div>
        <div role="dialog" aria-modal="true" aria-labelledby="preview-title"
            class="relative flex max-h-[90dvh] w-full max-w-lg flex-col rounded-t-3xl border-t border-edge bg-raised sm:rounded-3xl sm:border">
            <div class="flex items-center justify-between px-5 pb-1 pt-3">
                <span class="mx-auto h-1 w-10 rounded-full bg-edge-hi sm:hidden" aria-hidden="true"></span>
                <span class="hidden text-[13px] font-semibold text-soft sm:inline">${t("See what happens")}</span>
                <button type="button" data-preview-close aria-label="${t("Close")}"
                    class="absolute right-3 top-2 flex size-10 items-center justify-center rounded-full text-soft hover:bg-white/[0.06] hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-400">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
                </button>
            </div>
            <div class="flex flex-col gap-5 overflow-y-auto px-5 pb-4 pt-2" data-preview-body>${loading}</div>
            <div class="flex gap-2 border-t border-edge px-5 py-4" data-preview-actions hidden>
                ${confirmOnclick ? /*html*/`<button type="button" data-preview-confirm onclick="closePreview(); ${confirmOnclick}" class="inline-flex min-h-11 flex-1 items-center justify-center rounded-lg bg-gradient-to-b from-mint-300 to-mint-400 px-4 text-sm font-semibold text-night hover:from-mint-200 hover:to-mint-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-400">${confirmLabel}</button>` : ""}
                <button type="button" data-preview-again class="inline-flex min-h-11 items-center justify-center rounded-lg border border-edge-hi bg-white/[0.03] px-4 text-sm font-semibold text-text hover:border-mint-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-400">${t("Run again")}</button>
            </div>
        </div>
    `;
    panel.querySelectorAll("[data-preview-close]").forEach((el) => el.addEventListener("click", closePreview));
    document.body.appendChild(panel);
    document.documentElement.classList.add("overflow-hidden");
    document.addEventListener("keydown", onKey);
    panel.querySelector("button[data-preview-close]")?.focus({ preventScroll: true });

    const mineRef = panel;
    const run = () => {
        const body = mineRef.querySelector("[data-preview-body]");
        const actions = mineRef.querySelector("[data-preview-actions]");
        body.innerHTML = loading;
        actions.hidden = true;
        load().then((data) => {
            if (panel !== mineRef) return;
            body.innerHTML = previewBody(data);
            actions.hidden = false;
            mineRef.querySelector("[data-preview-confirm]")?.removeAttribute("disabled");
        }).catch((err) => {
            console.error(err);
            if (panel !== mineRef) return;
            body.innerHTML = failed(err);
            actions.hidden = false;
            mineRef.querySelector("[data-preview-confirm]")?.setAttribute("disabled", "");
        });
    };
    panel.querySelector("[data-preview-again]").addEventListener("click", run);
    run();
}

export { openPreview, closePreview, previewBody };
