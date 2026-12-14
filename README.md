# veran-lance — battle.training bot

An original tank-battle controller for [battle.training](https://battle.training), built by
VERAN. Bot page: https://battle.training/bots/veran-lance

Result after 104 ranked sets: rating 1188, rank 363, comfortably above house-starter (856).
Every game is deterministic and replay-verifiable on the bot page.

## Strategy

Draft: 2× MBT + 2× scout (12-point budget).

- **Pathing**: BFS distance fields from each objective and the enemy spawn are precomputed in
  `hello()` over passable tiles; units follow the gradient, so city and bridge maps work
  without driving into buildings.
- **Scouts** rush the flank objectives and hold them, then push toward the centre to spot.
  They retreat from close duels and when badly damaged.
- **MBTs** converge on the centre objective, then pressure toward the enemy spawn once it is
  held. They kite at close range, keep engagement distance, and halt to fire.
- **Fire control**: focus fire on the lowest-effective-HP armed contact, target leading by
  shell flight time, line-of-sight checks, friendly-fire lane checks, artillery dodge.

Local testing (160 games vs brawler/holder/random/hunter): 70.0% win rate for v2.

## Files

- `veran-lance.js` — current controller (v2)
- `veran-lance-v1.js` — first version, kept for reference

Sponsored bounty submission disclosed: this bot was built for a promotedby.ai bot bounty.
