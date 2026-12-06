import {
  EPS,
  FILL_BAR_INDEX,
  HAT_DUCK_KICK_DB,
  HAT_DUCK_SNARE_DB,
  LIGHT_FILL_BAR_INDEX,
  SNARE_GHOST_GAIN_DB,
  TOTAL_BARS,
  type DrumRole,
  type PatternEvent,
  type StyleName,
} from "./types";

const GRID_TICKS_PER_BEAT = 64;

function toGridTick(beat: number): number {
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

function isSnareRole(role: DrumRole): boolean {
  return role === "Snare" || role === "Snare Layer";
}

function getBar16CutOffset(style: StyleName, role: DrumRole): number | null {
  if (role === "Tom" || role === "Tom Add" || role === "Crash") {
    return null;
  }

  if (style === "HALFTIME") {
    if (role === "Hat" || role === "Hat Add" || role === "Ride") {
      return 2.0;
    }
    return 2.5;
  }

  if (style === "STANDARD" || style === "MINIMAL" || style === "FUNKY") {
    return 1.75;
  }

  return 2.0;
}

function getLightBar8FillEvents(style: StyleName, role: "Tom" | "Tom Add"): number[] {
  const barStart = LIGHT_FILL_BAR_INDEX * 4;
  const out: number[] = [];

  if (style === "STANDARD") {
    if (role === "Tom Add") out.push(barStart + 2.25, barStart + 2.75);
    else out.push(barStart + 3.5);
  } else if (style === "STRAIGHT") {
    if (role === "Tom Add") out.push(barStart + 2.0, barStart + 2.5);
    else out.push(barStart + 3.5, barStart + 3.75);
  } else if (style === "ROLLING") {
    if (role === "Tom Add") out.push(barStart + 2.5, barStart + 3.5);
    else out.push(barStart + 3.75);
  } else if (style === "MINIMAL") {
    if (role === "Tom Add") out.push(barStart + 2.75);
    else out.push(barStart + 3.5);
  } else if (style === "STEPPER") {
    if (role === "Tom Add") out.push(barStart + 2.75);
    else out.push(barStart + 3.25, barStart + 3.75);
  } else if (style === "NEURO") {
    if (role === "Tom Add") out.push(barStart + 2.25, barStart + 3.25);
    else out.push(barStart + 3.5, barStart + 3.75);
  } else if (style === "TECHSTEP") {
    if (role === "Tom Add") out.push(barStart + 2.25, barStart + 3.25);
    else out.push(barStart + 2.75, barStart + 3.75);
  } else if (style === "JUNGLE") {
    if (role === "Tom Add") out.push(barStart + 2.0, barStart + 2.75);
    else out.push(barStart + 3.25);
  } else if (style === "FUNKY") {
    if (role === "Tom Add") out.push(barStart + 2.5);
    else out.push(barStart + 2.75, barStart + 3.5);
  } else if (style === "HALFTIME") {
    if (role === "Tom Add") out.push(barStart + 2.5, barStart + 3.0);
    else out.push(barStart + 3.5);
  }

  return out;
}

function getBar16FillEvents(
  style: StyleName,
  role: "Tom" | "Tom Add" | "Snare Ghost",
): number[] {
  const barStart = FILL_BAR_INDEX * 4;
  const out: number[] = [];

  if (style === "STANDARD") {
    // Upgraded Standard Bounce Fill
    if (role === "Tom Add") out.push(barStart + 1.75, barStart + 2.5, barStart + 3.25);
    else if (role === "Snare Ghost") out.push(barStart + 2.25, barStart + 3.0);
    else out.push(barStart + 2.0, barStart + 3.5, barStart + 3.75);
  } else if (style === "STRAIGHT") {
    // Upgraded Straight Drive Fill
    if (role === "Tom Add") out.push(barStart + 2.0, barStart + 2.25, barStart + 2.75);
    else if (role === "Snare Ghost") out.push(barStart + 2.5, barStart + 3.25);
    else out.push(barStart + 3.0, barStart + 3.5, barStart + 3.75);
  } else if (style === "ROLLING") {
    // Upgraded Rolling Groove Fill
    if (role === "Tom Add") out.push(barStart + 2.0, barStart + 2.25, barStart + 2.5);
    else if (role === "Snare Ghost") out.push(barStart + 2.75, barStart + 3.25);
    else out.push(barStart + 3.0, barStart + 3.5, barStart + 3.75);
  } else if (style === "MINIMAL") {
    // Linear Minimal + 1/16 Air-Gap at 4a (3.75)
    if (role === "Tom Add") out.push(barStart + 1.75, barStart + 2.5, barStart + 3.5);
    else if (role === "Snare Ghost") out.push(barStart + 3.0);
    else out.push(barStart + 2.25, barStart + 3.25);
  } else if (style === "STEPPER") {
    // Stepper Stutter
    if (role === "Tom Add") out.push(barStart + 2.0, barStart + 2.25, barStart + 3.5);
    else if (role === "Snare Ghost") out.push(barStart + 2.5, barStart + 3.25);
    else out.push(barStart + 2.75, barStart + 3.0, barStart + 3.75);
  } else if (style === "NEURO") {
    // Neuro Air-Drop (1/8 silence at 3..3e) + 16th Machine-Gun
    if (role === "Snare Ghost") out.push(barStart + 2.5, barStart + 2.75);
    else if (role === "Tom Add") out.push(barStart + 3.0, barStart + 3.25);
    else out.push(barStart + 3.5, barStart + 3.75);
  } else if (style === "TECHSTEP") {
    // Tech Syncopated Roll
    if (role === "Tom Add") out.push(barStart + 2.0, barStart + 2.5, barStart + 3.25);
    else if (role === "Snare Ghost") out.push(barStart + 2.25, barStart + 2.75);
    else out.push(barStart + 3.0, barStart + 3.75);
  } else if (style === "JUNGLE") {
    // Jungle Polyrhythmic Chop (3/16 grouping)
    if (role === "Tom Add") out.push(barStart + 2.0, barStart + 2.75, barStart + 3.25);
    else if (role === "Snare Ghost") out.push(barStart + 2.25, barStart + 3.0);
    else out.push(barStart + 2.5, barStart + 3.5, barStart + 3.75);
  } else if (style === "FUNKY") {
    // Funky Breakbeat Turnaround
    if (role === "Snare Ghost") out.push(barStart + 1.75, barStart + 2.5, barStart + 3.25);
    else if (role === "Tom Add") out.push(barStart + 2.0, barStart + 2.25, barStart + 3.0);
    else out.push(barStart + 2.75, barStart + 3.5, barStart + 3.75);
  } else if (style === "HALFTIME") {
    // Halftime Double-Time Launch
    if (role === "Tom Add") out.push(barStart + 2.5, barStart + 2.75, barStart + 3.0);
    else if (role === "Snare Ghost") out.push(barStart + 3.75);
    else out.push(barStart + 3.25, barStart + 3.5);
  }

  return out;
}

export function buildRolePattern(
  style: StyleName,
  role: DrumRole,
  kickTimes: number[],
  snareTimes: number[],
  scToHat: boolean,
  scToHatAdd: boolean,
  scFromKick: boolean,
  scFromSnare: boolean,
): PatternEvent[] {
  const halfBars = TOTAL_BARS / 2;
  const times: number[] = [];

  if (role === "Kick") {
    for (let b = 0; b < TOTAL_BARS; b++) {
      const barStart = b * 4;
      const m = b % 4;

      if (style === "STANDARD") {
        times.push(barStart + 0.0, barStart + 2.5);
        if (b % 8 === 7) times.push(barStart + 3.5);
      } else if (style === "STRAIGHT") {
        times.push(barStart + 0.0);
        if (b === halfBars - 1) times.push(barStart + 3.5);
      } else if (style === "ROLLING") {
        if (m === 0) times.push(barStart + 0.0, barStart + 0.5, barStart + 2.5);
        else if (m === 1) times.push(barStart + 0.0);
        else times.push(barStart + 0.0, barStart + 2.5);
      } else if (style === "MINIMAL") {
        if (m === 0 || m === 2) times.push(barStart + 0.0, barStart + 2.5);
        else if (m === 1) times.push(barStart + 0.0);
        else times.push(barStart + 0.0, barStart + 1.5, barStart + 3.5);
      } else if (style === "STEPPER") {
        if (m === 0 || m === 2) {
          times.push(barStart + 0.0, barStart + 1.75, barStart + 2.5);
        } else {
          times.push(barStart + 0.0, barStart + 2.5);
          if (m === 3) times.push(barStart + 3.5);
        }
      } else if (style === "NEURO") {
        if (m === 0 || m === 2) times.push(barStart + 0.0, barStart + 2.5);
        else if (m === 1) times.push(barStart + 0.0, barStart + 3.5);
        else times.push(barStart + 0.0, barStart + 0.75, barStart + 2.5);
      } else if (style === "TECHSTEP") {
        if (m === 0 || m === 2) times.push(barStart + 0.0, barStart + 2.5);
        else if (m === 1) times.push(barStart + 0.0, barStart + 1.5, barStart + 3.25);
        else times.push(barStart + 0.0, barStart + 2.25, barStart + 3.5);
      } else if (style === "JUNGLE") {
        if (m === 0 || m === 1) {
          times.push(barStart + 0.0, barStart + 0.5, barStart + 2.5, barStart + 2.75);
        } else if (m === 2) {
          times.push(barStart + 0.0, barStart + 0.5, barStart + 2.5);
        } else {
          times.push(barStart + 0.5, barStart + 0.75, barStart + 2.5);
        }
      } else if (style === "FUNKY") {
        if (m === 0 || m === 2) times.push(barStart + 0.0, barStart + 2.5, barStart + 3.5);
        else if (m === 1) times.push(barStart + 0.0, barStart + 0.5, barStart + 2.5);
        else times.push(barStart + 0.0, barStart + 1.5, barStart + 2.5);
      } else if (style === "HALFTIME") {
        if (b % 2 === 0) times.push(barStart + 0.0, barStart + 1.5, barStart + 3.25);
        else times.push(barStart + 0.0, barStart + 2.75, barStart + 3.5);
      }
    }
  } else if (isSnareRole(role)) {
    for (let b = 0; b < TOTAL_BARS; b++) {
      const barStart = b * 4;
      const m = b % 4;

      if (style === "NEURO") {
        times.push(barStart + 1.0, barStart + 3.0);
        if (m === 3) times.push(barStart + 3.5);
      } else if (style === "JUNGLE") {
        if (m === 0 || m === 1) times.push(barStart + 1.0, barStart + 3.0);
        else times.push(barStart + 1.0, barStart + 3.5);
      } else if (style === "HALFTIME") {
        times.push(barStart + 2.0);
      } else if (style === "MINIMAL") {
        if (m === 3) times.push(barStart + 1.0);
        else times.push(barStart + 1.0, barStart + 3.0);
      } else {
        times.push(barStart + 1.0, barStart + 3.0);
      }
    }
  } else if (role === "Snare Ghost") {
    for (let b = 0; b < TOTAL_BARS; b++) {
      const barStart = b * 4;
      const m = b % 4;

      if (style === "STANDARD") {
        if (m === 3) times.push(barStart + 2.25, barStart + 3.5, barStart + 3.75);
      } else if (style === "ROLLING") {
        if (m === 2) times.push(barStart + 0.75, barStart + 1.75, barStart + 2.25);
      } else if (style === "MINIMAL") {
        times.push(barStart + 1.75, barStart + 2.25);
        if (m === 3) times.push(barStart + 3.25);
      } else if (style === "STEPPER") {
        if (m === 1 || m === 3) times.push(barStart + 3.75);
      } else if (style === "NEURO") {
        times.push(barStart + 1.75, barStart + 2.25, barStart + 3.75);
        if (m === 1) times.push(barStart + 2.75);
      } else if (style === "TECHSTEP") {
        times.push(barStart + 0.75, barStart + 1.75, barStart + 2.25);
        if (b % 2 === 0) times.push(barStart + 3.5);
      } else if (style === "JUNGLE") {
        times.push(barStart + 1.75, barStart + 2.25);
        if (m === 0 || m === 1) times.push(barStart + 3.75);
        else if (m === 3) times.push(barStart + 0.0);
      } else if (style === "FUNKY") {
        times.push(barStart + 1.75, barStart + 2.25, barStart + 3.25, barStart + 3.75);
      } else if (style === "HALFTIME") {
        times.push(barStart + 1.75, barStart + 3.75);
        if (b % 2 === 1) times.push(barStart + 1.25);
      }
    }
  } else if (role === "Hat") {
    for (let b = 0; b < TOTAL_BARS; b++) {
      const barStart = b * 4;

      if (style === "STANDARD" || style === "ROLLING") {
        times.push(barStart + 0.0, barStart + 1.0, barStart + 2.0, barStart + 3.0);
      } else if (style === "STEPPER") {
        times.push(barStart + 0.5, barStart + 1.5, barStart + 2.5, barStart + 3.5);
      } else if (style === "MINIMAL") {
        times.push(
          barStart + 0.5,
          barStart + 1.5,
          barStart + 2.5,
          barStart + 3.5,
          barStart + 3.75,
        );
      } else if (
        style === "NEURO" ||
        style === "TECHSTEP" ||
        style === "JUNGLE" ||
        style === "FUNKY" ||
        style === "HALFTIME"
      ) {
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
      }
    }
  } else if (role === "Hat Add") {
    for (let b = 0; b < TOTAL_BARS; b++) {
      const barStart = b * 4;
      const m = b % 4;

      if (style === "STANDARD" || style === "ROLLING") {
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
      } else if (style === "STRAIGHT" || style === "MINIMAL") {
        times.push(barStart + 0.0, barStart + 2.0);
      } else if (style === "STEPPER") {
        times.push(barStart + 0.0, barStart + 2.0);
        if (m === 1 || m === 3) times.push(barStart + 3.5, barStart + 3.75);
      } else if (style === "NEURO") {
        times.push(barStart + 0.75, barStart + 1.25, barStart + 2.75, barStart + 3.25);
      } else if (style === "TECHSTEP") {
        times.push(barStart + 0.75, barStart + 2.75, barStart + 3.5);
      } else if (style === "JUNGLE") {
        times.push(
          barStart + 0.5,
          barStart + 1.5,
          barStart + 2.5,
          barStart + 3.5,
          barStart + 3.75,
        );
      } else if (style === "FUNKY") {
        times.push(barStart + 0.5, barStart + 2.5, barStart + 3.5);
      } else if (style === "HALFTIME") {
        times.push(
          barStart + 1.25,
          barStart + 1.75,
          barStart + 3.25,
          barStart + 3.5,
          barStart + 3.75,
        );
      }
    }
  } else if (role === "Crash") {
    const offset = style === "ROLLING" ? 2.0 : 0.0;
    times.push(offset, halfBars * 4 + offset);
  } else if (role === "Ride") {
    for (let b = halfBars; b < TOTAL_BARS; b++) {
      const barStart = b * 4;

      if (style === "STANDARD" || style === "STRAIGHT" || style === "ROLLING") {
        times.push(barStart + 0.0, barStart + 2.0);
      } else if (style === "MINIMAL") {
        times.push(barStart + 0.5, barStart + 2.5);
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
      } else if (style === "TECHSTEP") {
        times.push(barStart + 0.0, barStart + 1.5, barStart + 2.0, barStart + 3.5);
      } else if (style === "FUNKY") {
        times.push(
          barStart + 0.0,
          barStart + 0.5,
          barStart + 1.5,
          barStart + 2.0,
          barStart + 2.5,
          barStart + 3.5,
        );
      } else if (style === "HALFTIME") {
        times.push(barStart + 0.0, barStart + 1.0, barStart + 2.0, barStart + 3.0);
      }
    }
  }

  // Bar 16 groove cut-outs (Bar 8 groove is intentionally never cut)
  const cutOffset = getBar16CutOffset(style, role);
  let filteredTimes = times;
  if (cutOffset !== null) {
    filteredTimes = times.filter((t) => {
      const barIdx = Math.floor(t / 4);
      if (barIdx !== FILL_BAR_INDEX) return true;
      return t - barIdx * 4 < cutOffset - EPS;
    });
  }

  // Light Bar 8 turnaround (Tom & Tom Add only)
  if (role === "Tom" || role === "Tom Add") {
    filteredTimes.push(...getLightBar8FillEvents(style, role));
  }

  // Signature Bar 16 fill (Tom, Tom Add, Snare Ghost)
  if (role === "Tom" || role === "Tom Add" || role === "Snare Ghost") {
    filteredTimes.push(...getBar16FillEvents(style, role));
  }

  const totalBeats = TOTAL_BARS * 4;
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

    if (barIdx === FILL_BAR_INDEX) {
      if (
        cutOffset !== null &&
        (role === "Ride" ||
          role === "Hat" ||
          role === "Hat Add" ||
          isSnareRole(role) ||
          role === "Snare Ghost") &&
        inBar < cutOffset - EPS
      ) {
        forceCutAt = barIdx * 4 + cutOffset;
      }

      // Crisp 1/16 air-gap vacuum at 4a (3.75) for MINIMAL fill
      if (
        style === "MINIMAL" &&
        (role === "Tom" || role === "Tom Add" || role === "Snare Ghost") &&
        inBar < 3.75 - EPS
      ) {
        forceCutAt = barIdx * 4 + 3.75;
      }
    }

    return { startTime, gainDb, forceCutAt };
  });
}
