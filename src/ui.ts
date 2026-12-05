import type { ExtensionContext } from "@ableton-extensions/sdk";
import { normalizeRoleValue } from "./state";
import {
  ALL_ROLES,
  ERROR_DIALOG_HEIGHT,
  ERROR_DIALOG_WIDTH,
  ROLE_DONT_USE,
  type DialogConfig,
  type FillVariation,
  type RememberedUiState,
  type SourceTrackInfo,
  type StyleName,
  type TrackRoleAssignment,
} from "./types";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const GRAIN_SCRIPT = `
  (function renderGrain() {
    var c = document.createElement("canvas");
    c.width = 180;
    c.height = 180;
    var ctx = c.getContext("2d");
    if (!ctx) return;
    var img = ctx.createImageData(c.width, c.height);
    var d = img.data;
    for (var i = 0; i < d.length; i += 4) {
      var v = (Math.random() * 255) | 0;
      d[i] = v;
      d[i + 1] = v;
      d[i + 2] = v;
      d[i + 3] = 34;
    }
    ctx.putImageData(img, 0, 0);
    var layer = document.getElementById("grainLayer");
    if (layer) {
      layer.style.backgroundImage = "url(" + c.toDataURL("image/png") + ")";
    }
  })();
`;

export function buildDialogUrl(
  sources: SourceTrackInfo[],
  savedState: RememberedUiState | null,
): string {
  const hasSources = sources.length > 0;
  const initialStyle: StyleName = savedState?.style ?? "ROLLING";
  const initialBars: 8 | 16 = savedState?.bars ?? 16;
  const initialFill8: boolean = savedState ? savedState.fillBar8 : false;
  const initialFill16: boolean = savedState ? savedState.fillBar16 : true;
  const initialFillVar: FillVariation = savedState?.fillVariation ?? 1;
  const initialScToHat: boolean = savedState ? savedState.scToHat : true;
  const initialScToHatAdd: boolean = savedState ? savedState.scToHatAdd : false;
  const initialScFromKick: boolean = savedState ? savedState.scFromKick : true;
  const initialScFromSnare: boolean = savedState ? savedState.scFromSnare : true;

  const roleOptionsHtml = (selected: TrackRoleAssignment): string => {
    const allChoices: TrackRoleAssignment[] = [...ALL_ROLES, ROLE_DONT_USE];
    return allChoices
      .map(
        (role) =>
          `<option value="${escapeHtml(role)}"${role === selected ? " selected" : ""}>${escapeHtml(role)}</option>`,
      )
      .join("");
  };

  const trackRowsHtml = hasSources
    ? sources
        .map(
          (src) => `
          <div class="track-row">
            <div class="track-info">
              <div class="track-name" title="${escapeHtml(src.trackName)}">${escapeHtml(src.trackName)}</div>
              <div class="clip-name" title="${escapeHtml(src.clipName \vert{}\vert{} src.fileBaseName)}">${escapeHtml(src.clipName || src.fileBaseName || "Audio Clip")}</div>
            </div>
            <select class="role-select" data-track-idx="${src.index}">
              ${roleOptionsHtml(src.suggestedRole)}
            </select>
          </div>`,
        )
        .join("")
    : `<div class="empty-tracks">Select at least one Audio Track containing an active one-shot clip.</div>`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>D&amp;B Pattern Generator</title>
<style>
  * {
    box-sizing: border-box;
    margin: 0;
    padding: 0;
    user-select: none;
    -webkit-user-select: none;
  }

  html, body {
    width: 100%;
    height: 100%;
    overflow: hidden;
    background-color: #2b060c;
    background-image:
      radial-gradient(ellipse 98% 42% at 20% 26%, rgba(255, 146, 36, 0.9) 0%, rgba(235, 50, 18, 0.62) 40%, rgba(160, 12, 22, 0) 76%),
      radial-gradient(ellipse 88% 48% at 74% 46%, rgba(232, 32, 20, 0.76) 0%, rgba(155, 10, 22, 0.36) 52%, rgba(44, 6, 12, 0) 82%),
      linear-gradient(156deg, #b81116 0%, #c81b14 24%, #6a0914 62%, #26050b 100%);
    color: #fff3eb;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    font-size: 13px;
    position: relative;
  }

  .grain-layer {
    position: fixed;
    inset: 0;
    pointer-events: none;
    z-index: 0;
    opacity: 0.78;
    mix-blend-mode: overlay;
    background-repeat: repeat;
  }

  .app {
    position: relative;
    z-index: 1;
    display: flex;
    flex-direction: column;
    height: 100%;
  }

  .topbar {
    height: 35px;
    background: rgba(18, 6, 9, 0.74);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    border-bottom: 1px solid rgba(255, 188, 138, 0.22);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .topbar-title {
    font-size: 14px;
    font-weight: 700;
    letter-spacing: 0.5px;
    color: #fff6f0;
    text-shadow: 0 1px 6px rgba(0, 0, 0, 0.55);
  }

  .content {
    flex: 1;
    padding: 10px 15px 10px 15px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 9px;
    min-height: 0;
  }

  .top-controls {
    display: grid;
    grid-template-columns: 1.55fr 1fr;
    gap: 10px;
  }

  fieldset.group {
    border: 1px solid rgba(255, 194, 150, 0.28);
    border-radius: 7px;
    padding: 7px 10px 9px 10px;
    min-width: 0;
    background: rgba(19, 6, 9, 0.68);
    backdrop-filter: blur(9px);
    -webkit-backdrop-filter: blur(9px);
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.28);
  }

  fieldset.group legend {
    margin: 0 auto;
    padding: 1px 8px;
    text-align: center;
    font-size: 11.2px;
    font-weight: 700;
    color: #ffe3ce;
    letter-spacing: 0.45px;
    background: rgba(24, 7, 11, 0.85);
    border: 1px solid rgba(255, 186, 138, 0.22);
    border-radius: 4px;
  }

  .pill-row {
    display: flex;
    gap: 6px;
  }

  .pill-btn {
    flex: 1;
    height: 27px;
    border-radius: 4px;
    border: 1px solid rgba(255, 196, 154, 0.25);
    background: rgba(255, 255, 255, 0.06);
    color: #f3d7c6;
    font-size: 11.5px;
    font-weight: 600;
    letter-spacing: 0.25px;
    cursor: pointer;
    transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease, box-shadow 0.12s ease;
  }

  .pill-btn:hover {
    background: rgba(255, 138, 61, 0.2);
    border-color: rgba(255, 178, 120, 0.5);
  }

  .pill-btn.active {
    background: linear-gradient(135deg, rgba(255, 112, 34, 0.92), rgba(217, 34, 34, 0.92));
    border-color: #ffb97a;
    color: #ffffff;
    box-shadow: 0 0 10px rgba(255, 100, 32, 0.38);
  }

  .tracks-fieldset {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-height: 145px;
    max-height: 225px;
  }

  .tracks-list {
    flex: 1;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding-right: 3px;
  }

  .tracks-list::-webkit-scrollbar {
    width: 6px;
  }

  .tracks-list::-webkit-scrollbar-track {
    background: rgba(16, 4, 7, 0.55);
    border-radius: 3px;
  }

  .tracks-list::-webkit-scrollbar-thumb {
    background: rgba(255, 142, 76, 0.45);
    border-radius: 3px;
  }

  .track-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 5px 8px;
    border-radius: 5px;
    background: rgba(28, 9, 13, 0.72);
    border: 1px solid rgba(255, 188, 144, 0.16);
  }

  .track-info {
    min-width: 0;
    flex: 1;
  }

  .track-name {
    font-size: 12.2px;
    font-weight: 600;
    color: #fff4ec;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .clip-name {
    font-size: 10.8px;
    color: #d6ada0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .role-select {
    width: 132px;
    height: 26px;
    border-radius: 4px;
    border: 1px solid rgba(255, 188, 142, 0.34);
    background: #1b080c;
    color: #fff3eb;
    font-family: inherit;
    font-size: 12px;
    padding: 0 6px;
    outline: none;
    cursor: pointer;
    flex-shrink: 0;
  }

  .role-select option {
    background: #1b080c;
    color: #fff3eb;
  }

  .role-select:focus {
    border-color: #ff9c4a;
  }

  .empty-tracks {
    margin: auto;
    text-align: center;
    font-size: 12.2px;
    color: #ffc57a;
    padding: 16px 8px;
  }

  .bottom-controls {
    display: grid;
    grid-template-columns: 1.05fr 1.25fr;
    gap: 10px;
  }

  .check-list {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }

  .check-inline {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .sub-label {
    font-size: 10.8px;
    font-weight: 700;
    color: #ffbe8f;
    letter-spacing: 0.35px;
    padding: 0 5px;
    margin-bottom: 3px;
  }

  .sub-section + .sub-section {
    margin-top: 6px;
    padding-top: 5px;
    border-top: 1px solid rgba(255, 188, 144, 0.18);
  }

  .check-row {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 2.5px 5px;
    border-radius: 4px;
    cursor: pointer;
    transition: background 0.12s ease, opacity 0.12s ease;
  }

  .check-row:hover:not(.disabled) {
    background: rgba(255, 150, 82, 0.12);
  }

  .check-row.disabled {
    opacity: 0.38;
    cursor: default;
  }

  .checkbox {
    width: 16px;
    height: 16px;
    border: 1.5px solid rgba(255, 194, 150, 0.48);
    border-radius: 4px;
    background: rgba(22, 6, 10, 0.75);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    transition: border-color 0.12s ease, background 0.12s ease, box-shadow 0.12s ease;
  }

  .checkbox svg {
    width: 10px;
    height: 10px;
    opacity: 0;
    stroke: #1b0609;
    stroke-width: 2.9;
    stroke-linecap: round;
    stroke-linejoin: round;
    fill: none;
  }

  .check-row.checked .checkbox {
    background: linear-gradient(135deg, #ff9c42, #ff4d2e);
    border-color: #ffd09c;
    box-shadow: 0 0 8px rgba(255, 106, 40, 0.4);
  }

  .check-row.checked .checkbox svg {
    opacity: 1;
  }

  .check-label {
    font-size: 12px;
    color: #fff3eb;
    font-weight: 500;
    white-space: nowrap;
  }

  .fill-var-row {
    display: flex;
    gap: 5px;
    margin-top: 12px;
  }

  .fill-var-row .pill-btn {
    height: 25px;
    font-size: 11px;
  }

  .sc-callout {
    margin-top: 8px;
    padding: 5px 7px;
    border-radius: 4px;
    border: 1px solid rgba(255, 156, 78, 0.62);
    background: linear-gradient(90deg, rgba(255, 118, 36, 0.28), rgba(214, 28, 36, 0.3));
    color: #ffe2c6;
    font-size: 9.8px;
    font-weight: 700;
    letter-spacing: 0.45px;
    text-align: center;
    line-height: 1.25;
    box-shadow: inset 0 0 8px rgba(255, 128, 48, 0.16);
  }

  .actions {
    display: flex;
    justify-content: center;
    gap: 12px;
    width: 72%;
    margin: 0 auto;
  }

  .btn {
    flex: 1;
    height: 32px;
    border-radius: 5px;
    border: 1px solid rgba(255, 196, 154, 0.34);
    background: rgba(22, 6, 10, 0.78);
    color: #fff3eb;
    font-size: 12.5px;
    font-weight: 700;
    letter-spacing: 0.3px;
    cursor: pointer;
    transition: background 0.12s ease, border-color 0.12s ease, opacity 0.12s ease, box-shadow 0.12s ease;
  }

  .btn:hover:not(:disabled) {
    background: rgba(48, 14, 20, 0.88);
    border-color: rgba(255, 196, 154, 0.6);
  }

  .btn-primary {
    border-color: #ffbe82;
    background: linear-gradient(135deg, #ff7c29, #d61f24);
    color: #ffffff;
    box-shadow: 0 3px 14px rgba(255, 86, 30, 0.4);
  }

  .btn-primary:hover:not(:disabled) {
    background: linear-gradient(135deg, #ff903d, #e82c2c);
    border-color: #ffd7ae;
    box-shadow: 0 4px 16px rgba(255, 108, 38, 0.55);
  }

  .btn:disabled {
    opacity: 0.4;
    cursor: default;
    box-shadow: none;
  }

  .footer {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    padding-top: 2px;
    color: rgba(255, 224, 204, 0.78);
    font-size: 13px;
    letter-spacing: 0.25px;
    pointer-events: none;
    cursor: default;
    text-shadow: 0 1px 4px rgba(0, 0, 0, 0.55);
  }

  .footer svg {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
  }
</style>
</head>
<body>
  <div class="grain-layer" id="grainLayer"></div>
  <div class="app">
    <div class="topbar">
      <div class="topbar-title">D&amp;B Pattern Generator</div>
    </div>

    <div class="content">
      <div class="top-controls">
        <fieldset class="group">
          <legend>Style</legend>
          <div class="pill-row" id="styleRow">
            <button type="button" class="pill-btn" data-style="ROLLING">ROLLING</button>
            <button type="button" class="pill-btn" data-style="STANDARD">STANDARD</button>
            <button type="button" class="pill-btn" data-style="STRAIGHT">STRAIGHT</button>
          </div>
        </fieldset>

        <fieldset class="group">
          <legend>Length</legend>
          <div class="pill-row" id="lengthRow">
            <button type="button" class="pill-btn" data-bars="8">8 bars</button>
            <button type="button" class="pill-btn" data-bars="16">16 bars</button>
          </div>
        </fieldset>
      </div>

      <fieldset class="group tracks-fieldset">
        <legend>One-Shot Assignment</legend>
        <div class="tracks-list" id="tracksList">
          ${trackRowsHtml}
        </div>
      </fieldset>

      <div class="bottom-controls">
        <fieldset class="group">
          <legend>Fill</legend>
          <div class="check-list">
            <div class="check-row" id="fill8Check" role="checkbox" aria-checked="false" tabindex="0">
              <div class="checkbox">
                <svg viewBox="0 0 14 14"><polyline points="2.5 7.5 5.8 10.5 11.5 3.5"></polyline></svg>
              </div>
              <span class="check-label">End of 8th bar</span>
            </div>
            <div class="check-row" id="fill16Check" role="checkbox" aria-checked="true" tabindex="0">
              <div class="checkbox">
                <svg viewBox="0 0 14 14"><polyline points="2.5 7.5 5.8 10.5 11.5 3.5"></polyline></svg>
              </div>
              <span class="check-label">End of 16th bar</span>
            </div>
          </div>
          <div class="fill-var-row" id="fillVarRow">
            <button type="button" class="pill-btn" data-fill="1">Fill 1</button>
            <button type="button" class="pill-btn" data-fill="2">Fill 2</button>
            <button type="button" class="pill-btn" data-fill="3">Fill 3</button>
          </div>
        </fieldset>

        <fieldset class="group">
          <legend>SIDECHAIN</legend>
          <div class="sub-section">
            <div class="sub-label">To:</div>
            <div class="check-inline">
              <div class="check-row" id="scToHatCheck" role="checkbox" aria-checked="true" tabindex="0">
                <div class="checkbox">
                  <svg viewBox="0 0 14 14"><polyline points="2.5 7.5 5.8 10.5 11.5 3.5"></polyline></svg>
                </div>
                <span class="check-label">Hat</span>
              </div>
              <div class="check-row" id="scToHatAddCheck" role="checkbox" aria-checked="false" tabindex="0">
                <div class="checkbox">
                  <svg viewBox="0 0 14 14"><polyline points="2.5 7.5 5.8 10.5 11.5 3.5"></polyline></svg>
                </div>
                <span class="check-label">Hat Add</span>
              </div>
            </div>
          </div>
          <div class="sub-section">
            <div class="sub-label">From:</div>
            <div class="check-list">
              <div class="check-row" id="scFromKickCheck" role="checkbox" aria-checked="true" tabindex="0">
                <div class="checkbox">
                  <svg viewBox="0 0 14 14"><polyline points="2.5 7.5 5.8 10.5 11.5 3.5"></polyline></svg>
                </div>
                <span class="check-label">Kick (-5 dB)</span>
              </div>
              <div class="check-row" id="scFromSnareCheck" role="checkbox" aria-checked="true" tabindex="0">
                <div class="checkbox">
                  <svg viewBox="0 0 14 14"><polyline points="2.5 7.5 5.8 10.5 11.5 3.5"></polyline></svg>
                </div>
                <span class="check-label">Snare (-3 dB)</span>
              </div>
            </div>
          </div>
          <div class="sc-callout">USING CLIP GAIN FOR DUCKING</div>
        </fieldset>
      </div>

      <div class="actions">
        <button type="button" class="btn btn-primary" id="generateBtn"${hasSources ? "" : " disabled"}>Generate</button>
        <button type="button" class="btn" id="cancelBtn">Cancel</button>
      </div>

      <div class="footer">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <defs>
            <radialGradient id="igGrad" cx="30%" cy="107%" r="150%">
              <stop offset="0%" stop-color="#fdf497" />
              <stop offset="5%" stop-color="#fdf497" />
              <stop offset="45%" stop-color="#fd5949" />
              <stop offset="60%" stop-color="#d6249f" />
              <stop offset="90%" stop-color="#285AEB" />
            </radialGradient>
          </defs>
          <rect x="1" y="1" width="22" height="22" rx="5.5" ry="5.5" fill="url(#igGrad)" />
          <rect x="5" y="5" width="14" height="14" rx="3.8" ry="3.8" fill="none" stroke="#ffffff" stroke-width="1.8" />
          <circle cx="12" cy="12" r="3.3" fill="none" stroke="#ffffff" stroke-width="1.8" />
          <circle cx="16.3" cy="7.7" r="1.05" fill="#ffffff" />
        </svg>
        <span>instagram.com/lestrmusic</span>
      </div>
    </div>
  </div>

  <script>
    ${GRAIN_SCRIPT}
    (function () {
      var hasSources = ${hasSources ? "true" : "false"};
      var DONT_USE_VALUE = ${JSON.stringify(ROLE_DONT_USE)};
      var state = {
        style: ${JSON.stringify(initialStyle)},
        bars: ${initialBars},
        fillBar8: ${initialFill8 ? "true" : "false"},
        fillBar16: ${initialFill16 ? "true" : "false"},
        fillVariation: ${initialFillVar},
        scToHat: ${initialScToHat ? "true" : "false"},
        scToHatAdd: ${initialScToHatAdd ? "true" : "false"},
        scFromKick:
