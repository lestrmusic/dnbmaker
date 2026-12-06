import {
  EPS,
  HAT_DUCK_KICK_DB,
  HAT_DUCK_SNARE_DB,
  SNARE_GHOST_GAIN_DB,
  TOTAL_BARS,
  type DrumRole,
  type FillVariation,
  type PatternEvent,
  type StyleName,
} from "./types";

const GRID_TICKS_PER_BEAT = 64;

export function toGridTick(beat: number): number {
  return Math.round(beat * GRID_TICKS_PER_BEAT);
}

function buildTickSet(times: number[]): Set<number> {
  const set = new Set<number>();
  for (const t of times) {
    set.add(toGridTick(t));
  }
  return set;
}

function matchesTickSet(tickSet: Set<number>, beat: number): boolean {
  const tick = toGridTick(beat);
  return tickSet.has(tick) || tickSet.has(tick - 1) || tickSet.has(tick + 1);
}

function getFillCutStartOffset(variation: FillVariation, role: DrumRole): number | null {
  if (variation === 4 || variation === 5 || variation === 6) {
    if (
      role === "Kick" ||
      role === "Snare" ||
      role === "Snare Ghost" ||
      role === "Hat" ||
      role === "Hat Add" ||
      role === "Ride"
    ) {
      return 2.0;
    }
    return null;
  }

  if (variation === 7) {
    if (role === "Hat" || role === "Hat Add" || role === "Ride") {
      return 2.0;
    }
    if (role === "Kick" || role === "Snare" || role === "Snare Ghost") {
      return 2.5;
    }
    return null;
  }

  if (variation === 8) {
    if (
      role === "Kick" ||
      role === "Snare" ||
      role === "Snare Ghost" ||
      role === "Hat" ||
      role === "Hat Add" ||
      role === "Ride"
    ) {
      return 1.75;
    }
    return null;
  }

  return null;
}

export function getFillEventsForBar(
  variation: FillVariation,
  fillBarIndex: number,
  role: "Tom" | "Tom Add" | "Snare Ghost",
): number[] {
  const out: number[] = [];
  const barStart = fillBarIndex * 4;

  if (variation === 1) {
    if (role === "Tom Add") {
      out.push(barStart + 2.0, barStart + 2.25, barStart + 2.5, barStart + 3.5);
    } else if (role === "Tom") {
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
      } else if (role === "Tom") {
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
    } else if (role === "Tom") {
      out.push(barStart + 1.5, barStart + 2.5, barStart + 3.25);
    }
  } else if (variation === 3) {
    if (role === "Tom Add") {
      out.push(barStart + 0.0, barStart + 0.5, barStart + 2.0, barStart + 3.0);
    } else if (role === "Tom") {
      out.push(barStart + 1.0, barStart + 1.5, barStart + 2.5, barStart + 3.25);
    }
  } else if (variation === 4) {
    // Stepper Stutter
    if (role === "Tom Add") {
      out.push(barStart + 2.0, barStart + 2.25, barStart + 3.5);
    } else if (role === "Tom") {
      out.push(barStart + 2.75, barStart + 3.0, barStart + 3.75);
    } else if (role === "Snare Ghost") {
      out.push(barStart + 2.5, barStart + 3.25);
    }
  } else if (variation === 5) {
    // Neuro Air-Drop (1/8 silence at 3..3e) + 16th Machine-Gun
    if (role === "Snare Ghost") {
      out.push(barStart + 2.5, barStart + 2.75);
    } else if (role === "Tom Add") {
      out.push(barStart + 3.0, barStart + 3.25);
    } else if (role === "Tom") {
      out.push(barStart + 3.5, barStart + 3.75);
    }
  } else if (variation === 6) {
    // Jungle Polyrhythmic Chop (3/16 grouping)
    if (role === "Tom Add") {
      out.push(barStart + 2.0, barStart + 2.75, barStart + 3.25);
    } else if (role === "Snare Ghost") {
      out.push(barStart + 2.25, barStart + 3.0);
    } else if (role === "Tom") {
      out.push(barStart + 2.5, barStart + 3.5, barStart + 3.75);
    }
  } else if (variation === 7) {
    // Halftime Double-Time Launch
    if (role === "Tom Add") {
      out.push(barStart + 2.5, barStart + 2.75, barStart + 3.0);
    } else if (role === "Tom") {
      out.push(barStart + 3.25, barStart + 3.5);
    } else if (role === "Snare Ghost") {
      out.push(barStart + 3.75);
    }
  } else if (variation === 8) {
    // Linear Minimal + 1/16 Air-Gap at 4a (3.75)
    if (role === "Tom Add") {
      out.push(barStart + 1.75, barStart + 2.5, barStart + 3.5);
    } else if (role === "Tom") {
      out.push(barStart + 2.25, barStart + 3.25);
    } else if (role === "Snare Ghost") {
      out.push(barStart + 3.0);
    }
  }

  return out;
}

export function buildRolePattern(
  style: StyleName,
  fillBars: Set<number>,
  fillVariation: FillVariation,
  role: DrumRole,
  kickTimes: number[],
  snareTimes: number[],
  scToHat: boolean,
  scToHatAdd: boolean,
  scFromKick: boolean,
  scFromSnare: boolean,
  totalBars: number = TOTAL_BARS,
): PatternEvent[] {
  const halfBars = totalBars / 2;
  const times: number[] = [];

  if (role === "Kick") {
    for (let b = 0; b < totalBars; b++) {
      const barStart = b * 4;
      const m = b % 4;

      if (style === "ROLLING") {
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
      } else if (style === "STRAIGHT") {
        times.push(barStart + 0.0);
        if (b === halfBars - 1) {
          times.push(barStart + 3.5);
        }
      } else if (style === "STEPPER") {
        if (m === 0 || m === 2) {
          times.push(barStart + 0.0, barStart + 1.75, barStart + 2.5);
        } else {
          times.push(barStart + 0.0, barStart + 2.5);
          if (m === 3) {
            times.push(barStart + 3.5);
          }
        }
      } else if (style === "NEURO") {
        if (m === 0 || m === 2) {
          times.push(barStart + 0.0, barStart + 2.5);
        } else if (m === 1) {
          times.push(barStart + 0.0, barStart + 3.5);
        } else {
          times.push(barStart + 0.0, barStart + 0.75, barStart + 2.5);
        }
      } else if (style === "JUNGLE") {
        if (m === 0 || m === 1) {
          times.push(barStart + 0.0, barStart + 0.5, barStart + 2.5, barStart + 2.75);
        } else if (m === 2) {
          times.push(barStart + 0.0, barStart + 0.5, barStart + 2.5);
        } else {
          times.push(barStart + 0.5, barStart + 0.75, barStart + 2.5);
        }
      } else if (style === "HALFTIME") {
        if (b % 2 === 0) {
          times.push(barStart + 0.0, barStart + 1.5, barStart + 3.25);
        } else {
          times.push(barStart + 0.0, barStart + 2.75, barStart + 3.5);
        }
      } else if (style === "DEEP MINIMAL") {
        if (m === 0 || m === 2) {
          times.push(barStart + 0.0, barStart + 2.5);
        } else if (m === 1) {
          times.push(barStart + 0.0);
        } else {
          times.push(barStart + 0.0, barStart + 1.5, barStart + 3.5);
        }
      }
    }
  } else if (role === "Snare") {
    for (let b = 0; b < totalBars; b++) {
      const barStart = b * 4;
      const m = b % 4;

      if (style === "STRAIGHT") {
        if (fillBars.has(b)) {
          times.push(barStart + 1.0);
        } else {
          times.push(barStart + 1.0, barStart + 3.0);
        }
      } else if (style === "NEURO") {
        times.push(barStart + 1.0, barStart + 3.0);
        if (m === 3) {
          times.push(barStart + 3.5);
        }
      } else if (style === "JUNGLE") {
        if (m === 0 || m === 1) {
          times.push(barStart + 1.0, barStart + 3.0);
        } else {
          times.push(barStart + 1.0, barStart + 3.5);
        }
      } else if (style === "HALFTIME") {
        times.push(barStart + 2.0);
      } else if (style === "DEEP MINIMAL") {
        if (m === 3) {
          times.push(barStart + 1.0);
        } else {
          times.push(barStart + 1.0, barStart + 3.0);
        }
      } else {
        times.push(barStart + 1.0, barStart + 3.0);
      }
    }
  } else if (role === "Snare Ghost") {
    for (let b = 0; b < totalBars; b++) {
      const barStart = b * 4;
      const m = b % 4;

      if (style === "ROLLING") {
        if (m === 2) {
          times.push(barStart + 0.75, barStart + 1.75, barStart + 2.25);
        }
      } else if (style === "STANDARD") {
        if (m === 3) {
          times.push(barStart + 2.25, barStart + 3.5, barStart + 3.75);
        }
      } else if (style === "STEPPER") {
        if (m === 1 || m === 3) {
          times.push(barStart + 3.75);
        }
      } else if (style === "NEURO") {
        times.push(barStart + 1.75, barStart + 2.25, barStart + 3.75);
        if (m === 1) {
          times.push(barStart + 2.75);
        }
      } else if (style === "JUNGLE") {
        times.push(barStart + 1.75, barStart + 2.25);
        if (m === 0 || m === 1) {
          times.push(barStart + 3.75);
        } else if (m === 3) {
          times.push(barStart + 0.0);
        }
      } else if (style === "HALFTIME") {
        times.push(barStart + 1.75, barStart + 3.75);
        if (b % 2 === 1) {
          times.push(barStart + 1.25);
        }
      } else if (style === "DEEP MINIMAL") {
        times.push(barStart + 1.75, barStart + 2.25);
        if (m === 3) {
          times.push(barStart + 3.25);
        }
      }
    }
  } else if (role === "Hat") {
    for (let b = 0; b < totalBars; b++) {
      const barStart = b * 4;

      if (style === "ROLLING" || style === "STANDARD") {
        times.push(barStart + 0.0, barStart + 1.0, barStart + 2.0, barStart + 3.0);
      } else if (style === "STEPPER") {
        times.push(barStart + 0.5, barStart + 1.5, barStart + 2.5, barStart + 3.5);
      } else if (style === "NEURO" || style === "JUNGLE" || style === "HALFTIME") {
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
      } else if (style === "DEEP MINIMAL") {
        times.push(
          barStart + 0.5,
          barStart + 1.5,
          barStart + 2.5,
          barStart + 3.5,
          barStart + 3.75,
        );
      }
    }
  } else if (role === "Hat Add") {
    for (let b = 0; b < totalBars; b++) {
      const barStart = b * 4;
      const m = b % 4;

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
      } else if (style === "STRAIGHT") {
        times.push(barStart + 0.0, barStart + 2.0);
        if (fillBars.has(b) && fillVariation <= 3) {
          times.push(barStart + 3.0);
        }
      } else if (style === "STEPPER") {
        times.push(barStart + 0.0, barStart + 2.0);
        if (m === 1 || m === 3) {
          times.push(barStart + 3.5, barStart + 3.75);
        }
      } else if (style === "NEURO") {
        times.push(barStart + 0.75, barStart + 1.25, barStart + 2.75, barStart + 3.25);
      } else if (style === "JUNGLE") {
        times.push(
          barStart + 0.5,
          barStart + 1.5,
          barStart + 2.5,
          barStart + 3.5,
          barStart + 3.75,
        );
      } else if (style === "HALFTIME") {
        times.push(
          barStart + 1.25,
          barStart + 1.75,
          barStart + 3.25,
          barStart + 3.5,
          barStart + 3.75,
        );
      } else if (style === "DEEP MINIMAL") {
        times.push(barStart + 0.0, barStart + 2.0);
      }
    }
  } else if (role === "Crash") {
    const offset = style === "ROLLING" ? 2.0 : 0.0;
    times.push(offset, halfBars * 4 + offset);
  } else if (role === "Ride") {
    for (let b = halfBars; b < totalBars; b++) {
      const barStart = b * 4;

      if (style === "ROLLING" || style === "STANDARD" || style === "STRAIGHT") {
        times.push(barStart + 0.0);
        const cutSecondHalf = style !== "STRAIGHT" && fillBars.has(b);
        if (!cutSecondHalf) {
          times.push(barStart + 2.0);
        }
      } else if (style === "STEPPER") {
        times.push(barStart + 0.5, barStart + 1.5, barStart + 2.5, barStart + 3.5);
      } else if (style === "NEURO" || style === "JUNGLE") {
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
      } else if (style === "HALFTIME") {
        times.push(barStart + 0.0, barStart + 1.0, barStart + 2.0, barStart + 3.0);
      } else if (style === "DEEP MINIMAL") {
        times.push(barStart + 0.5, barStart + 2.5);
      }
    }
  }

  // Apply fill-bar groove cut-outs for Fill 4..8 before injecting fill hits
  const cutOffset = getFillCutStartOffset(fillVariation, role);
  let filteredTimes = times;
  if (cutOffset !== null && fillBars.size > 0) {
    filteredTimes = times.filter((t) => {
      const barIdx = Math.floor(t / 4);
      if (!fillBars.has(barIdx)) return true;
      const inBar = t - barIdx * 4;
      return inBar < cutOffset - EPS;
    });
  }

  // Inject fill events for Tom, Tom Add, and Snare Ghost (Fill 4..8)
  if (role === "Tom" || role === "Tom Add" || role === "Snare Ghost") {
    const sortedFillBars = Array.from(fillBars).sort((a, b) => a - b);
    for (const fb of sortedFillBars) {
      filteredTimes.push(...getFillEventsForBar(fillVariation, fb, role));
    }
  }

  const totalBeats = totalBars * 4;
  const uniqueTimes: number[] = [];
  filteredTimes.sort((a, b) => a - b);
  for (const t of filteredTimes) {
    if (
      t >= 0 &&
      t < totalBeats - EPS &&
      (uniqueTimes.length === 0 || t - uniqueTimes[uniqueTimes.length - 1]! > EPS)
    ) {
      uniqueTimes.push(t);
    }
  }

  const isSidechainTarget =
    (role === "Hat" && scToHat) || (role === "Hat Add" && scToHatAdd);
  const kickTickSet = isSidechainTarget && scFromKick ? buildTickSet(kickTimes) : null;
  const snareTickSet = isSidechainTarget && scFromSnare ? buildTickSet(snareTimes) : null;

  return uniqueTimes.map((startTime) => {
    let gainDb = 0;

    if (role === "Snare Ghost") {
      gainDb = SNARE_GHOST_GAIN_DB;
    } else if (isSidechainTarget && (kickTickSet || snareTickSet)) {
      const hitsKick = kickTickSet ? matchesTickSet(kickTickSet, startTime) : false;
      const hitsSnare = snareTickSet ? matchesTickSet(snareTickSet, startTime) : false;

      if (hitsKick && hitsSnare) {
        gainDb = Math.min(HAT_DUCK_KICK_DB, HAT_DUCK_SNARE_DB);
      } else if (hitsKick) {
        gainDb = HAT_DUCK_KICK_DB;
      } else if (hitsSnare) {
        gainDb = HAT_DUCK_SNARE_DB;
      }
    }

    let forceCutAt: number | undefined;
    const barIdx = Math.floor(startTime / 4);
    const inBar = startTime - barIdx * 4;

    if (fillBars.has(barIdx)) {
      // Legacy Fill 1..3 Ride cut
      if (fillVariation <= 3 && role === "Ride" && style !== "STRAIGHT") {
        forceCutAt = barIdx * 4 + 2.0;
      }

      // Clean tail cuts right before Fill 4..8 starts (including Snare/Ghost for razor-sharp air-drops)
      if (
        cutOffset !== null &&
        (role === "Ride" ||
          role === "Hat" ||
          role === "Hat Add" ||
          role === "Snare" ||
          role === "Snare Ghost") &&
        inBar < cutOffset - EPS
      ) {
        forceCutAt = barIdx * 4 + cutOffset;
      }

      // Crisp 1/16 air-gap vacuum at 4a (3.75) for Fill 8
      if (
        fillVariation === 8 &&
        (role === "Tom" || role === "Tom Add" || role === "Snare Ghost") &&
        inBar < 3.75 - EPS
      ) {
        forceCutAt = barIdx * 4 + 3.75;
      }
    }

    return { startTime, gainDb, forceCutAt };
  });
}
