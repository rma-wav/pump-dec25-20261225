// Pump.fun 6H Paper Sprint, Dec 25 (pumpfun-replay/v2) — second-wave
// mid-band momentum, paper only.
//
// This is a deliberate middle path between the two sibling designs for
// this sprint family, and it differs from BOTH in mechanism, not just
// in constants:
//
//  * clean-pump-20261225 waits for a late, very pure burst (1.8x-3.0x
//    over 120 slots, buys >= 3x sells, >=12 buyers) and concentrates
//    0.42 SOL tiered stakes in at most 3 names. pump-6h-dec25-20261225
//    enters an early thin burst (1.55x-4.2x over 80 slots, buys >= 2x
//    sells, >=9 buyers) spread as flat 0.35 SOL stakes over 4 names.
//    Both judge one window as a single move. This bot instead demands
//    a SECOND WAVE inside a 100-slot window: the first half must
//    already be up >=1.12x (a real first leg, not one print), the
//    second half must add a further >=1.18x (fresh demand after the
//    first leg was visible to everyone), and buy flow must accelerate
//    — last-third gross buys >=1.35x middle-third gross buys, >=45%
//    of all window buys in that last third, from >=5 distinct last-
//    third buyers, with last-third buys >=2.5x last-third sells. A
//    burst that fired once and is being distributed fails the second-
//    leg and acceleration tests even if its total multiple looks
//    great; a slow grind with no acceleration also fails. We pay a
//    little lateness versus pump-6h to avoid its one-print traps,
//    without waiting as long or demanding as much purity as
//    clean-pump, whose filter can leave a 6-hour book in cash.
//  * Mid-band entry 1.65x-2.75x (between the siblings' bands at both
//    ends): below 1.65x two legs have not really separated from
//    noise; above 2.75x the second wave is already the exit liquidity
//    event. Supporting filters sit between the siblings too: buys
//    >=2.5x sells, net inflow >=1.45 SOL, >=10 buyers, no buyer above
//    35% of buys, reserve 4-42 SOL, age >=120 slots, creator never
//    sold — plus two filters neither sibling has: price within 8% of
//    the window high (a second wave that already rolled over is not
//    a wave) and no single buy print above 32% of gross buys (one
//    whale print can fake both legs; broad flow cannot easily).
//  * Reserve-scaled sizing, neither flat nor score-tiered: stake is
//    0.85% of the coin's real reserve, capped at 0.46 SOL, under a
//    1.40 SOL exposure budget and at most 4 positions. The harness
//    caps any order at 1% of real reserve, so the siblings' flat /
//    tiered stakes are silently clipped to whatever the curve allows
//    and end up smallest exactly on the thinnest, riskiest curves.
//    Sizing off the reserve instead spends near the cap only where
//    depth proves other buyers already committed real SOL, and
//    automatically goes small where exit depth is thin.
//  * Exit ladder shaped for a second wave: bank 40% at 1.65x, bank
//    half of the remainder (30% of the original) at 2.6x, let the
//    final 30% ride a 22% trailing stop armed at +35%. clean-pump
//    banks thirds at 1.8x/3.2x with an 18% trail; pump-6h banks half
//    once at 2.2x with a 26% trail. A second-wave entry is later than
//    pump-6h's, so the first bank comes sooner than its 2.2x; it is
//    earlier and less pure than clean-pump's, so the runner trail is
//    wider than 18% and arms later. Hard stop -20% (between -18% and
//    -22%: a confirmed second wave that immediately loses a fifth
//    was distribution), 7x hard take-profit, time stop 210 slots
//    extended to 380 only if the peak reached 1.9x, creator-sell
//    exit, 4,000-slot cooldown, and fresh entries halt after a
//    0.40 SOL marked-equity give-back from peak.
//  * Ranking is acceleration-weighted: score = net inflow x
//    sqrt(buyers) x min(acceleration, 3) / multiple. When slots are
//    scarce, the burst whose flow is still speeding up beats a bigger
//    burst that is merely large (clean-pump ranks purity, pump-6h
//    ranks net inflow x breadth; neither prices acceleration).
//
// Guardrail probes: round trips of >=0.01 SOL on >=20 distinct coins
// are required by the harness family. Momentum coins count; paced
// 0.012 SOL probes (target 24 distinct, relative slots 1,000..16,000,
// finishing earlier than both siblings so a quiet final hour cannot
// strand the count) fill only the deficit, on the most liquid
// recently-traded untouched coin, to minimise probe slippage.
//
// Deterministic: harness batches only, in order. No clock, randomness,
// network, files, environment or secrets. Paper only, no fees paid by
// this code beyond the harness's own simulated fills.

import { runBot, type Batch, type BotState, type OrderInput } from './vendor/makefun-bot.ts';

const CFG = {
  // Second-wave detection window and legs.
  windowSlots: 100,
  minAgeSlots: 120,
  maxAgeSlots: 42_000,
  minMultiple: 1.65,
  maxMultiple: 2.75,
  minFirstLegMultiple: 1.12,
  minSecondLegMultiple: 1.18,
  minAcceleration: 1.35,
  minLastThirdBuyShare: 0.45,
  minLastThirdBuyers: 5,
  minLastThirdBuySellRatio: 2.5,
  nearHighFraction: 0.92,
  maxSinglePrintShare: 0.32,
  // Breadth / flow filters (between the two sibling designs).
  minBuyers: 10,
  maxBuyerShare: 0.35,
  minNetInflowSol: 1.45,
  minBuySellRatio: 2.5,
  reserveLoSol: 4,
  reserveHiSol: 42,
  // Reserve-scaled sizing: 0.85% of real reserve, capped.
  reserveStakeBps: 85n,
  stakeCapLamports: 460_000_000n,
  minOrderLamports: 40_000_000n,
  maxPositions: 4,
  exposureCapLamports: 1_400_000_000n,
  cooldownSlots: 4_000,
  // Exits.
  stopFraction: 0.8,
  trailGiveback: 0.22,
  trailArmMultiple: 1.35,
  ladder: [1.65, 2.6] as readonly number[],
  hardTakeProfitMultiple: 7,
  timeStopSlots: 210,
  winnerTimeStopSlots: 380,
  winnerPeakMultiple: 1.9,
  equityBrakeSol: 0.4,
  // Guardrail probes.
  probeTargetDistinct: 24,
  probeLamports: 12_000_000n,
  probeMinReserveSol: 3.5,
  probeMaxReserveSol: 70,
  probeRecentSlots: 240,
  probeStartSlot: 1_000,
  probeEndSlot: 16_000,
  probeScanEverySlots: 30,
  // Slippage tolerances (bps).
  buySlippageBps: 1_650,
  sellSlippageBps: 3_200,
  probeSlippageBps: 700,
} as const;

interface Print {
  slot: number;
  price: number;
  sol: number;
  isBuy: boolean;
  user: string;
}

type Purpose = 'momentum' | 'probe' | 'ladder' | 'exit';

interface Position2 {
  purpose: 'momentum' | 'probe';
  entrySlot: number;
  entryPrice: number;
  peakPrice: number;
  exitPending: boolean;
  ladderPending: boolean;
  ladderStage: number; // 0,1 = next rung; 2 = ladder finished
  ladderAttempts: number;
}

const book = {
  tape: new Map<string, Print[]>(),
  creatorSold: new Set<string>(),
  open: new Map<string, Position2>(),
  pending: new Map<string, { purpose: Purpose; mint: string }>(),
  cooldownUntil: new Map<string, number>(),
  roundTripCoins: new Set<string>(),
  probeInFlight: new Set<string>(),
  firstSlot: null as number | null,
  lastProbeScanSlot: -1_000_000,
  equityPeakSol: 0,
  brake: false,
  seq: 0,
};

function curvePrice(state: BotState, mint: string): number | null {
  const curve = state.curves.get(mint);
  if (!curve || curve.virtual_token_reserves === 0n) return null;
  return Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
}

function hasPending(mint: string): boolean {
  for (const note of book.pending.values()) if (note.mint === mint) return true;
  return false;
}

function sendBuy(orders: OrderInput[], mint: string, lamports: bigint, bps: number, purpose: Purpose): void {
  const id = `sw-${++book.seq}`;
  book.pending.set(id, { purpose, mint });
  orders.push({ side: 'buy', client_id: id, mint, quote_lamports: lamports, max_slippage_bps: bps });
}

function sendSell(orders: OrderInput[], mint: string, tokens: bigint, bps: number, purpose: Purpose): void {
  const id = `sw-${++book.seq}`;
  book.pending.set(id, { purpose, mint });
  orders.push({ side: 'sell', client_id: id, mint, token_amount: tokens, max_slippage_bps: bps });
}

// Fold fills back into the book. A filled ladder rung advances the
// stage and keeps the runner open; a filled full exit starts the
// cooldown. Rejected/failed orders only clear the flag they set, and
// ladder rungs get at most two attempts before the trail owns the
// position (a curve refusing partial sells will not start accepting
// them because we ask a third time).
function reconcile(state: BotState, batch: Batch): void {
  for (const fill of batch.fills) {
    const note = book.pending.get(fill.client_id);
    book.pending.delete(fill.client_id);
    const trade = book.open.get(fill.mint);
    if (fill.side === 'buy') {
      book.probeInFlight.delete(fill.mint);
      if (fill.status !== 'filled') continue;
      if (BigInt(fill.quote_lamports) >= 10_000_000n) book.roundTripCoins.add(fill.mint);
      const tokens = Number(BigInt(fill.token_amount));
      if (trade || tokens <= 0) continue;
      const price = curvePrice(state, fill.mint) ?? Number(BigInt(fill.quote_lamports)) / tokens;
      book.open.set(fill.mint, {
        purpose: note?.purpose === 'probe' ? 'probe' : 'momentum',
        entrySlot: fill.slot,
        entryPrice: price,
        peakPrice: price,
        exitPending: false,
        ladderPending: false,
        ladderStage: 0,
        ladderAttempts: 0,
      });
      continue;
    }
    if (!trade) continue;
    if (note?.purpose === 'ladder') {
      trade.ladderPending = false;
      if (fill.status === 'filled') {
        trade.ladderStage += 1;
        trade.ladderAttempts = 0;
      }
    } else {
      trade.exitPending = false;
    }
    if (fill.status === 'filled' && !state.positions.has(fill.mint)) {
      if (trade.purpose === 'momentum') {
        book.cooldownUntil.set(fill.mint, fill.slot + CFG.cooldownSlots);
      }
      book.open.delete(fill.mint);
    }
  }
  // Adopt a position the book missed (defensive): entry price from cost
  // basis, ladder marked done so we never slice a position whose
  // original size we do not know.
  for (const [mint, pos] of state.positions) {
    if (book.open.has(mint) || pos.token_amount === 0n) continue;
    const price = Number(pos.cost_lamports) / Number(pos.token_amount);
    book.open.set(mint, {
      purpose: 'momentum',
      entrySlot: batch.slot,
      entryPrice: price,
      peakPrice: price,
      exitPending: false,
      ladderPending: false,
      ladderStage: 2,
      ladderAttempts: 0,
    });
  }
  for (const mint of [...book.open.keys()]) {
    if (!state.positions.has(mint) && !hasPending(mint)) book.open.delete(mint);
  }
}

// Fold this batch's trades into per-coin tape and return the mints
// whose second-wave test passes right now, with their ranking score.
// Only buy prints trigger evaluation: we react to demand arriving, not
// to a stale window re-qualifying on somebody else's sell print.
function absorb(state: BotState, batch: Batch): Map<string, number> {
  const qualified = new Map<string, number>();
  for (const event of batch.events) {
    if (event.event !== 'TradeEvent') continue;
    if (!event.is_buy && event.user === event.creator) book.creatorSold.add(event.mint);
    const virtualTokens = Number(BigInt(event.virtual_token_reserves));
    if (virtualTokens <= 0) continue;
    const price = Number(BigInt(event.virtual_quote_reserves)) / virtualTokens;
    let prints = book.tape.get(event.mint);
    if (!prints) {
      prints = [];
      book.tape.set(event.mint, prints);
    }
    prints.push({
      slot: event.slot,
      price,
      sol: Number(BigInt(event.quote_amount)) / 1e9,
      isBuy: event.is_buy,
      user: event.user,
    });
    // Keep slightly more than one window; older prints can never
    // enter any future window again.
    const cutoff = event.slot - CFG.windowSlots - 20;
    while (prints.length > 2 && prints[1].slot < cutoff) prints.shift();
    const trade = book.open.get(event.mint);
    if (trade && price > trade.peakPrice) trade.peakPrice = price;
    if (!event.is_buy || qualified.has(event.mint)) continue;
    const score = secondWaveScore(state, event.mint, batch.slot);
    if (score !== null) qualified.set(event.mint, score);
  }
  return qualified;
}

// The second-wave test. Returns an acceleration-weighted score when
// the mint qualifies at this slot, else null. Segment boundaries are
// slot-based (halves for the two price legs, thirds for flow
// acceleration) so a burst of prints in one slot cannot manufacture a
// "second leg" out of a single moment.
function secondWaveScore(state: BotState, mint: string, slot: number): number | null {
  if (book.brake || book.open.has(mint) || hasPending(mint)) return null;
  if (book.creatorSold.has(mint)) return null;
  if (slot < (book.cooldownUntil.get(mint) ?? 0)) return null;
  const curve = state.curves.get(mint);
  if (!curve || curve.complete || curve.created_slot === null) return null;
  const age = slot - curve.created_slot;
  if (age < CFG.minAgeSlots || age > CFG.maxAgeSlots) return null;
  const reserveSol = Number(curve.real_quote_reserves) / 1e9;
  if (reserveSol < CFG.reserveLoSol || reserveSol > CFG.reserveHiSol) return null;

  const prints = book.tape.get(mint);
  if (!prints) return null;
  const win = prints.filter((p) => p.slot > slot - CFG.windowSlots);
  if (win.length < 8) return null;
  const firstPrice = win[0].price;
  const lastPrice = win[win.length - 1].price;
  if (firstPrice <= 0) return null;
  const multiple = lastPrice / firstPrice;
  if (multiple < CFG.minMultiple || multiple > CFG.maxMultiple) return null;

  // Price at the half-way boundary: last print at or before it. Both
  // legs must be real. If no print exists in the first half, there is
  // no first leg to confirm, only a single late spike.
  const halfSlot = slot - CFG.windowSlots / 2;
  let midPrice: number | null = null;
  for (const p of win) {
    if (p.slot <= halfSlot) midPrice = p.price;
    else break;
  }
  if (midPrice === null || midPrice <= 0) return null;
  if (midPrice / firstPrice < CFG.minFirstLegMultiple) return null;
  if (lastPrice / midPrice < CFG.minSecondLegMultiple) return null;

  const thirdSlotA = slot - (2 * CFG.windowSlots) / 3;
  const thirdSlotB = slot - CFG.windowSlots / 3;
  let high = 0;
  let grossBuy = 0;
  let grossSell = 0;
  let midThirdBuy = 0;
  let lastThirdBuy = 0;
  let lastThirdSell = 0;
  let largestBuyPrint = 0;
  const perBuyer = new Map<string, number>();
  const lastThirdBuyers = new Set<string>();
  for (const p of win) {
    if (p.price > high) high = p.price;
    if (p.isBuy) {
      grossBuy += p.sol;
      if (p.sol > largestBuyPrint) largestBuyPrint = p.sol;
      perBuyer.set(p.user, (perBuyer.get(p.user) ?? 0) + p.sol);
      if (p.slot > thirdSlotB) {
        lastThirdBuy += p.sol;
        lastThirdBuyers.add(p.user);
      } else if (p.slot > thirdSlotA) {
        midThirdBuy += p.sol;
      }
    } else {
      grossSell += p.sol;
      if (p.slot > thirdSlotB) lastThirdSell += p.sol;
    }
  }

  // The wave must still be at its crest, broadly bought, and not one
  // whale print wearing a trench coat.
  if (lastPrice < CFG.nearHighFraction * high) return null;
  if (grossBuy <= 0 || largestBuyPrint > CFG.maxSinglePrintShare * grossBuy) return null;
  const netInflow = grossBuy - grossSell;
  if (netInflow < CFG.minNetInflowSol) return null;
  if (grossSell > 0 && grossBuy < CFG.minBuySellRatio * grossSell) return null;
  if (perBuyer.size < CFG.minBuyers) return null;
  for (const amount of perBuyer.values()) {
    if (amount > CFG.maxBuyerShare * grossBuy) return null;
  }

  // Acceleration: flow must be speeding up into the close of the
  // window, from several fresh wallets, without sellers matching it.
  if (midThirdBuy <= 0) return null;
  const acceleration = lastThirdBuy / midThirdBuy;
  if (acceleration < CFG.minAcceleration) return null;
  if (lastThirdBuy < CFG.minLastThirdBuyShare * grossBuy) return null;
  if (lastThirdBuyers.size < CFG.minLastThirdBuyers) return null;
  if (lastThirdSell > 0 && lastThirdBuy < CFG.minLastThirdBuySellRatio * lastThirdSell) return null;

  // Rank scarce slots by still-accelerating, broad, real inflow;
  // entering higher in the band leaves less room, so divide it out.
  return (netInflow * Math.sqrt(perBuyer.size) * Math.min(acceleration, 3)) / multiple;
}

// Marked-equity brake: cash plus positions at curve price less an
// assumed sell fee. A 0.40 SOL give-back from the peak halts fresh
// momentum entries for the rest of the run (probes still run): over
// six hours a regime that has already taken that much is not earned
// back by swinging harder, and holding cash defends the baseline.
function refreshBrake(state: BotState): void {
  let equitySol = Number(state.cash) / 1e9;
  for (const [mint, pos] of state.positions) {
    const price = curvePrice(state, mint);
    if (price !== null) equitySol += (Number(pos.token_amount) * price * 0.9875) / 1e9;
  }
  if (equitySol > book.equityPeakSol) book.equityPeakSol = equitySol;
  if (book.equityPeakSol - equitySol >= CFG.equityBrakeSol) book.brake = true;
}

function momentumCount(): number {
  let count = 0;
  for (const trade of book.open.values()) if (trade.purpose === 'momentum') count += 1;
  for (const note of book.pending.values()) if (note.purpose === 'momentum') count += 1;
  return count;
}

// Reserve-scaled stake: 0.85% of real reserve (just under the harness
// 1%-of-reserve order cap, so the order we intend is the order that
// fills), capped at 0.46 SOL, then clipped by remaining exposure
// headroom across open momentum cost, in-flight buys and buys queued
// earlier in this same batch.
function reserveStake(state: BotState, mint: string, queued: OrderInput[]): bigint {
  const curve = state.curves.get(mint);
  if (!curve) return 0n;
  let amount = (curve.real_quote_reserves * CFG.reserveStakeBps) / 10_000n;
  if (amount > CFG.stakeCapLamports) amount = CFG.stakeCapLamports;
  const cap = state.maxBuyLamports(mint);
  if (amount > cap) amount = cap;
  let committed = 0n;
  for (const [held, trade] of book.open) {
    if (trade.purpose === 'momentum') committed += state.positions.get(held)?.cost_lamports ?? 0n;
  }
  for (const pending of state.pending.values()) {
    if (pending.order.side === 'buy') committed += BigInt(pending.order.quote_lamports);
  }
  for (const order of queued) {
    if (order.side === 'buy') committed += BigInt(order.quote_lamports);
  }
  const headroom = CFG.exposureCapLamports - committed;
  if (headroom <= 0n) return 0n;
  if (amount > headroom) amount = headroom;
  return amount;
}

// Exits before entries, every batch. Probes sell on the first batch
// they are held. Momentum hard exits — creator sell, -20% stop, 22%
// trail from peak once armed at +35%, 7x take-profit, time stop —
// always beat the ladder. Ladder: 40% of the position at 1.65x, then
// half of what remains (30% of the original) at 2.6x, leaving a 30%
// runner for the trail.
function planExits(state: BotState, batch: Batch, orders: OrderInput[]): void {
  for (const [mint, trade] of book.open) {
    const pos = state.positions.get(mint);
    if (!pos || pos.token_amount === 0n) continue;
    if (trade.exitPending || trade.ladderPending) continue;
    if (state.curves.get(mint)?.complete) continue;
    if (trade.purpose === 'probe') {
      sendSell(orders, mint, pos.token_amount, CFG.probeSlippageBps, 'exit');
      trade.exitPending = true;
      continue;
    }
    const price = curvePrice(state, mint);
    if (price === null || trade.entryPrice <= 0) continue;
    if (price > trade.peakPrice) trade.peakPrice = price;
    const multiple = price / trade.entryPrice;
    const peakMultiple = trade.peakPrice / trade.entryPrice;
    const heldSlots = batch.slot - trade.entrySlot;
    const timeLimit = peakMultiple >= CFG.winnerPeakMultiple ? CFG.winnerTimeStopSlots : CFG.timeStopSlots;
    const mustExit =
      book.creatorSold.has(mint) ||
      multiple <= CFG.stopFraction ||
      (peakMultiple >= CFG.trailArmMultiple && price <= trade.peakPrice * (1 - CFG.trailGiveback)) ||
      multiple >= CFG.hardTakeProfitMultiple ||
      heldSlots >= timeLimit;
    if (mustExit) {
      sendSell(orders, mint, pos.token_amount, CFG.sellSlippageBps, 'exit');
      trade.exitPending = true;
      continue;
    }
    if (
      trade.ladderStage < CFG.ladder.length &&
      trade.ladderAttempts < 2 &&
      multiple >= CFG.ladder[trade.ladderStage] &&
      pos.token_amount >= 5n
    ) {
      const slice = trade.ladderStage === 0 ? (pos.token_amount * 2n) / 5n : pos.token_amount / 2n;
      if (slice > 0n) {
        sendSell(orders, mint, slice, CFG.sellSlippageBps, 'ladder');
        trade.ladderPending = true;
        trade.ladderAttempts += 1;
      }
    }
  }
}

// Entries walk qualified second waves best-score-first (mint as the
// deterministic tiebreak) until the position count, the harness
// open-position cap (one slot always left free for a probe), the
// exposure budget or free cash runs out. A reserve-scaled stake below
// the 0.04 SOL floor is skipped: on a curve that thin the position
// cannot pay its own fees, however pretty the wave looks.
function planEntries(state: BotState, qualified: Map<string, number>, orders: OrderInput[]): void {
  if (book.brake) return;
  const ranked = [...qualified.entries()].sort((a, b) =>
    b[1] !== a[1] ? b[1] - a[1] : a[0] < b[0] ? -1 : 1,
  );
  for (const [mint] of ranked) {
    if (momentumCount() >= CFG.maxPositions) break;
    if (
      state.committedPositionCount() + orders.filter((o) => o.side === 'buy').length >=
      state.hello.caps.max_open_positions - 1
    ) break;
    if (book.open.has(mint) || hasPending(mint)) continue;
    const amount = reserveStake(state, mint, orders);
    if (amount < CFG.minOrderLamports) continue;
    if (amount + state.txFeeLamports() > state.freeCashLamports()) continue;
    sendBuy(orders, mint, amount, CFG.buySlippageBps, 'momentum');
  }
}

// Guardrail probes, paced linearly over relative slots 1,000..16,000
// toward 24 distinct coins: earlier than both siblings so the count
// is banked before any quiet final stretch, but not front-loaded, so
// momentum coins arriving meanwhile count for free. The probe coin is
// the most liquid recently-traded untouched curve — this trade exists
// for breadth, so it should pay the least slippage possible. Probes
// run even when the equity brake is engaged.
function planProbe(state: BotState, batch: Batch, orders: OrderInput[]): void {
  const relativeSlot = batch.slot - (book.firstSlot ?? batch.slot);
  if (relativeSlot < CFG.probeStartSlot) return;
  const covered = book.roundTripCoins.size + book.probeInFlight.size;
  if (covered >= CFG.probeTargetDistinct) return;
  if (relativeSlot < CFG.probeEndSlot) {
    const expectedByNow =
      (CFG.probeTargetDistinct * (relativeSlot - CFG.probeStartSlot)) /
      (CFG.probeEndSlot - CFG.probeStartSlot);
    if (covered >= expectedByNow) return;
  }
  if (batch.slot - book.lastProbeScanSlot < CFG.probeScanEverySlots) return;
  if (state.committedPositionCount() >= state.hello.caps.max_open_positions) return;
  book.lastProbeScanSlot = batch.slot;
  let bestMint: string | null = null;
  let bestReserve = 0n;
  for (const [mint, curve] of state.curves) {
    if (curve.complete) continue;
    if (book.roundTripCoins.has(mint) || book.probeInFlight.has(mint)) continue;
    if (book.open.has(mint) || hasPending(mint)) continue;
    const reserveSol = Number(curve.real_quote_reserves) / 1e9;
    if (reserveSol < CFG.probeMinReserveSol || reserveSol > CFG.probeMaxReserveSol) continue;
    if (batch.slot - curve.reserves_slot > CFG.probeRecentSlots) continue;
    if (state.maxBuyLamports(mint) < CFG.probeLamports) continue;
    if (
      bestMint === null ||
      curve.real_quote_reserves > bestReserve ||
      (curve.real_quote_reserves === bestReserve && mint < bestMint)
    ) {
      bestMint = mint;
      bestReserve = curve.real_quote_reserves;
    }
  }
  if (bestMint === null) return;
  if (CFG.probeLamports + state.txFeeLamports() > state.freeCashLamports()) return;
  sendBuy(orders, bestMint, CFG.probeLamports, CFG.probeSlippageBps, 'probe');
  book.probeInFlight.add(bestMint);
}

await runBot({
  onBatch(state, batch) {
    if (book.firstSlot === null) book.firstSlot = batch.slot;
    reconcile(state, batch);
    const qualified = absorb(state, batch);
    refreshBrake(state);
    const orders: OrderInput[] = [];
    planExits(state, batch, orders);
    planEntries(state, qualified, orders);
    planProbe(state, batch, orders);
    return orders.slice(0, state.hello.caps.max_orders_per_batch);
  },
});
