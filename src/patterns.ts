import {
  EPS,
  HAT_DUCK_KICK_DB,
  HAT_DUCK_SNARE_DB,
  HIT_MATCH_TOLERANCE,
  SNARE_GHOST_GAIN_DB,
  type DrumRole,
  type FillVariation,
  type PatternEvent,
  type StyleName,
} from "./types";

export function getFillEventsForBar(
  variation: FillVariation,
  fillBarIndex: number,
  role: "Tom" | "Tom Add",
): number[] {
  const out: number[] = [];
  const barStart = fillBarIndex * 4;

  if (variation === 1) {
    if (role === "Tom Add") {
      out.push(barStart + 2.0, barStart + 2.25, barStart + 2.5, barStart + 3.5);
    } else {
      out.push(barStart + 2.5, barStart + 3.0, barStart + 3.75);
    }
  } else if (variation === 2) {
    if (fillBarIndex > 0) {
      const prevBarStart = (fillBarIndex - 1) * 4;
      if (role === "Tom Add") {
        out.push(
          prevBarStart + 0.0,
          prevBarStart + 0.5,
          prevBarStart + 0.75,
          prevBarStart + 1.0,
          prevBarStart + 1.5,
          prevBarStart + 1.75,
        );
      } else {
        out.push(
          prevBarStart + 2.0,
          prevBarStart + 2.5,
          prevBarStart + 2.75,
          prevBarStart + 3.0,
          prevBarStart + 3.5,
          prevBarStart + 3.75,
        );
      }
    }
    if (role === "Tom Add") {
      out.push(barStart + 0.5);
    } else {
      out.push(barStart + 1.5, barStart + 2.5, barStart + 3.25);
    }
  } else {
    if (role === "Tom Add") {
      out.push(barStart + 0.0, barStart + 0.5, barStart + 2.0, barStart + 3.0);
    } else {
      out.push(barStart + 1.0, barStart + 1.5, barStart + 2.5, barStart + 3.25);
    }
  }

  return out;
}

export function buildRolePattern(
  style: StyleName,
  totalBars: 8 | 16,
  fillBars: Set<number>,
  fillVariation: FillVariation,
  role: DrumRole,
  kickTimes: number[],
  snareTimes: number[],
  scToHat: boolean,
  scToHatAdd: boolean,
  scFromKick: boolean,
  scFromSnare: boolean,
): PatternEvent[] {
  const halfBars = totalBars / 2;
  const times: number[] = [];

  if (role === "Kick") {
    for (let b = 0; b < totalBars; b++) {
      const barStart = b * 4;
      if (style === "ROLLING") {
        const m = b % 4;
        if (m === 0) {
          times.push(barStart + 0.0, barStart + 0.5, barStart + 2.5);
        } else if (m === 1) {
          times.push(barStart + 0.0);
        } else {
          times.push(barStart + 0.0, barStart + 2.5);
        }
      } else if (style === "STANDARD") {
        times.push(barStart + 0.0, barStart + 2.5);
        if (b % 8 === 7) {
          times.push(barStart + 3.5);
        }
      } else {
        times.push(barStart + 0.0);
        if (b === halfBars - 1) {
          times.push(barStart + 3.5);
        }
      }
    }
  } else if (role === "Snare") {
    for (let b = 0; b < totalBars; b++) {
      const barStart = b * 4;
      if (style === "STRAIGHT" && fillBars.has(b)) {
        times.push(barStart + 1.0);
      } else {
        times.push(barStart + 1.0, barStart + 3.0);
      }
    }
  } else if (role === "Snare Ghost") {
    if (style === "ROLLING") {
      for (let b = 0; b < totalBars; b++) {
        if (b % 4 === 2) {
          const barStart = b * 4;
          times.push(barStart + 0.75, barStart + 1.75, barStart + 2.25);
        }
      }
    } else if (style === "STANDARD") {
      for (let b = 0; b < totalBars; b++) {
        if (b % 4 === 3) {
          const barStart = b * 4;
          times.push(barStart + 2.25, barStart + 3.5, barStart + 3.75);
        }
      }
    }
  } else if (role === "Hat") {
    if (style === "ROLLING" || style === "STANDARD") {
      for (let b = 0; b < totalBars; b++) {
        const barStart = b * 4;
        times.push(barStart + 0.0, barStart + 1.0, barStart + 2.0, barStart + 3.0);
      }
    }
  } else if (role === "Hat Add") {
    for (let b = 0; b < totalBars; b++) {
      const barStart = b * 4;
      if (style === "ROLLING" || style === "STANDARD") {
        times.push(
          barStart + 0.0,
          barStart + 0.5,
          barStart + 1.0,
          barStart + 1.5,
          barStart + 2.0,
          barStart + 2.5,
          barStart + 3.0,
          barStart + 3.5,
        );
      } else {
        times.push(barStart + 0.0, barStart + 2.0);
        if (fillBars.has(b)) {
          times.push(barStart + 3.0);
        }
      }
    }
  } else if (role === "Crash") {
    const offset = style === "ROLLING" ? 2.0 : 0.0;
    times.push(offset, halfBars * 4 + offset);
  } else if (role === "Ride") {
    for (let b = halfBars; b < totalBars; b++) {
      const barStart = b * 4;
      times.push(barStart + 0.0);
      const cutSecondHalf = style !== "STRAIGHT" && fillBars.has(b);
      if (!cutSecondHalf) {
        times.push(barStart + 2.0);
      }
    }
  } else if (role === "Tom" || role === "Tom Add") {
    const sortedFillBars = Array.from(fillBars).sort((a, b) => a - b);
    for (const fb of sortedFillBars) {
      times.push(...getFillEventsForBar(fillVariation, fb, role));
    }
  }

  const uniqueTimes: number[] = [];
  times.sort((a, b) => a - b);
  for (const t of times) {
    if (
      t >= 0 &&
      t < totalBars * 4 - EPS &&
      (uniqueTimes.length === 0 || t - uniqueTimes[uniqueTimes.length - 1]! > EPS)
    ) {
      uniqueTimes.push(t);
    }
  }

  const isSidechainTarget =
    (role === "Hat" && scToHat) || (role === "Hat Add" && scToHatAdd);

  return uniqueTimes.map((startTime) => {
    let gainDb = 0;

    if (role === "Snare Ghost") {
      gainDb = SNARE_GHOST_GAIN_DB;
    } else if (isSidechainTarget && (scFromKick || scFromSnare)) {
      const hitsKick =
        scFromKick && kickTimes.some((kt) => Math.abs(kt - startTime) <= HIT_MATCH_TOLERANCE);
      const hitsSnare =
        scFromSnare && snareTimes.some((st) => Math.abs(st - startTime) <= HIT_MATCH_TOLERANCE);

      if (hitsKick && hitsSnare) {
        gainDb = Math.min(HAT_DUCK_KICK_DB, HAT_DUCK_SNARE_DB);
      } else if (hitsKick) {
        gainDb = HAT_DUCK_KICK_DB;
      } else if (hitsSnare) {
        gainDb = HAT_DUCK_SNARE_DB;
      }
    }

    let forceCutAt: number | undefined;
    if (role === "Ride" && style !== "STRAIGHT") {
      const barIdx = Math.floor(startTime / 4);
      if (fillBars.has(barIdx)) {
        forceCutAt = barIdx * 4 + 2.0;
      }
    }

    return { startTime, gainDb, forceCutAt };
  });
}
