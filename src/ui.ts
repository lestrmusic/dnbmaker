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
  const initialPreservePitch: boolean = savedState ? Boolean(savedState.preservePitch) : false;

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
              <div class="clip-name" title="${escapeHtml(src.clipName || src.fileBaseName)}">${escapeHtml(src.clipName || src.fileBaseName || "Audio Clip")}</div>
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
    background: #2c353c;
    color: #e6edf2;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    font-size: 13px;
  }

  .app {
    display: flex;
    flex-direction: column;
    height: 100%;
  }

  .topbar {
    height: 34px;
    background: #232b31;
    border-bottom: 1px solid #3b464f;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .topbar-title {
    font-size: 14px;
    font-weight: 600;
    letter-spacing: 0.4px;
    color: #ecf2f6;
  }

  .content {
    flex: 1;
    padding: 10px 15px 10px 15px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 8px;
    min-height: 0;
  }

  .top-controls {
    display: grid;
    grid-template-columns: 1.55fr 1fr;
    gap: 10px;
  }

  fieldset.group {
    border: 1px solid #7d8991;
    border-radius: 6px;
    padding: 7px 10px 9px 10px;
    min-width: 0;
  }

  fieldset.group legend {
    margin: 0 auto;
    padding: 0 7px;
    text-align: center;
    font-size: 11.5px;
    color: #dce4ea;
    letter-spacing: 0.25px;
  }

  .pill-row {
    display: flex;
    gap: 6px;
  }

  .pill-btn {
    flex: 1;
    height: 27px;
    border-radius: 4px;
    border: 1px solid #7d8991;
    background: #252d33;
    color: #cfd8df;
    font-size: 11.5px;
    font-weight: 600;
    letter-spacing: 0.2px;
    cursor: pointer;
    transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
  }

  .pill-btn:hover {
    background: #313c45;
  }

  .pill-btn.active {
    background: #2f4450;
    border-color: #59b4d9;
    color: #ffffff;
  }

  .tracks-fieldset {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-height: 140px;
    max-height: 215px;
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
    background: #232b31;
    border-radius: 3px;
  }

  .tracks-list::-webkit-scrollbar-thumb {
    background: #5c6a75;
    border-radius: 3px;
  }

  .track-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 5px 8px;
    border-radius: 5px;
    background: #252d33;
    border: 1px solid #3c4750;
  }

  .track-info {
    min-width: 0;
    flex: 1;
  }

  .track-name {
    font-size: 12.2px;
    font-weight: 600;
    color: #e6edf2;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .clip-name {
    font-size: 10.8px;
    color: #96a3ac;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .role-select {
    width: 132px;
    height: 26px;
    border-radius: 4px;
    border: 1px solid #7d8991;
    background: #1f262c;
    color: #eef3f7;
    font-family: inherit;
    font-size: 12px;
    padding: 0 6px;
    outline: none;
    cursor: pointer;
    flex-shrink: 0;
  }

  .role-select:focus {
    border-color: #59b4d9;
  }

  .empty-tracks {
    margin: auto;
    text-align: center;
    font-size: 12.2px;
    color: #e3b256;
    padding: 16px 8px;
  }

  .bottom-controls {
    display: grid;
    grid-template-columns: 1.15fr 1.15fr;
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
    font-weight: 600;
    color: #9bb0be;
    letter-spacing: 0.3px;
    padding: 0 5px;
    margin-bottom: 3px;
  }

  .sub-section + .sub-section {
    margin-top: 6px;
    padding-top: 5px;
    border-top: 1px solid #44505a;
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
    background: rgba(255, 255, 255, 0.05);
  }

  .check-row.disabled {
    opacity: 0.4;
    cursor: default;
  }

  .checkbox {
    width: 16px;
    height: 16px;
    border: 1.5px solid #8a969e;
    border-radius: 4px;
    background: #252d33;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    transition: border-color 0.12s ease, background 0.12s ease;
  }

  .checkbox svg {
    width: 10px;
    height: 10px;
    opacity: 0;
    stroke: #1b2227;
    stroke-width: 2.8;
    stroke-linecap: round;
    stroke-linejoin: round;
    fill: none;
  }

  .check-row.checked .checkbox {
    background: #59b4d9;
    border-color: #59b4d9;
  }

  .check-row.checked .checkbox svg {
    opacity: 1;
  }

  .check-label {
    font-size: 12px;
    color: #e6edf2;
    font-weight: 500;
    white-space: nowrap;
  }

  .fill-var-row {
    display: flex;
    gap: 5px;
    margin-top: 10px;
  }

  .fill-var-row .pill-btn {
    height: 25px;
    font-size: 11px;
  }

  .sc-note {
    margin-top: 6px;
    font-size: 10.6px;
    color: #96a3ac;
    line-height: 1.3;
    padding: 0 5px;
  }

  .pitch-bar {
    border: 1px solid #7d8991;
    border-radius: 6px;
    padding: 6px 10px;
    background: #262f36;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }

  .pitch-hint {
    font-size: 10.6px;
    color: #96a3ac;
    white-space: nowrap;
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
    height: 31px;
    border-radius: 5px;
    border: 1px solid #8a969e;
    background: #2c353c;
    color: #eef3f7;
    font-size: 12.4px;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.12s ease, border-color 0.12s ease, opacity 0.12s ease;
  }

  .btn:hover:not(:disabled) {
    background: #37434d;
  }

  .btn-primary {
    border-color: #59b4d9;
    background: #2f4450;
  }

  .btn-primary:hover:not(:disabled) {
    background: #395564;
    border-color: #74c5e6;
  }

  .btn:disabled {
    opacity: 0.42;
    cursor: default;
  }

  .footer {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    padding-top: 2px;
    color: #96a3ac;
    font-size: 13.2px;
    letter-spacing: 0.2px;
    pointer-events: none;
    cursor: default;
  }

  .footer svg {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
  }
</style>
</head>
<body>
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
          <legend>Sidechain</legend>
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
          <div class="sc-note">Uses clip gain for ducking</div>
        </fieldset>
      </div>

      <div class="pitch-bar">
        <div class="check-row" id="preservePitchCheck" role="checkbox" aria-checked="false" tabindex="0">
          <div class="checkbox">
            <svg viewBox="0 0 14 14"><polyline points="2.5 7.5 5.8 10.5 11.5 3.5"></polyline></svg>
          </div>
          <span class="check-label">Preserve Pitch Setting</span>
        </div>
        <span class="pitch-hint">Renders pre-FX (Warp OFF)</span>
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
        scFromKick: ${initialScFromKick ? "true" : "false"},
        scFromSnare: ${initialScFromSnare ? "true" : "false"},
        preservePitch: ${initialPreservePitch ? "true" : "false"}
      };

      var styleBtns = Array.prototype.slice.call(document.querySelectorAll("#styleRow .pill-btn"));
      var lengthBtns = Array.prototype.slice.call(document.querySelectorAll("#lengthRow .pill-btn"));
      var fillVarBtns = Array.prototype.slice.call(document.querySelectorAll("#fillVarRow .pill-btn"));
      var roleSelects = Array.prototype.slice.call(document.querySelectorAll(".role-select"));

      var fill8El = document.getElementById("fill8Check");
      var fill16El = document.getElementById("fill16Check");
      var scToHatEl = document.getElementById("scToHatCheck");
      var scToHatAddEl = document.getElementById("scToHatAddCheck");
      var scFromKickEl = document.getElementById("scFromKickCheck");
      var scFromSnareEl = document.getElementById("scFromSnareCheck");
      var preservePitchEl = document.getElementById("preservePitchCheck");
      var generateBtn = document.getElementById("generateBtn");

      function setCheckUi(el, checked, disabled) {
        el.classList.toggle("checked", Boolean(checked));
        el.classList.toggle("disabled", Boolean(disabled));
        el.setAttribute("aria-checked", checked ? "true" : "false");
      }

      function syncUi() {
        styleBtns.forEach(function (btn) {
          btn.classList.toggle("active", btn.getAttribute("data-style") === state.style);
        });
        lengthBtns.forEach(function (btn) {
          btn.classList.toggle("active", Number(btn.getAttribute("data-bars")) === state.bars);
        });
        fillVarBtns.forEach(function (btn) {
          btn.classList.toggle("active", Number(btn.getAttribute("data-fill")) === state.fillVariation);
        });

        var disable16 = state.bars === 8;
        setCheckUi(fill8El, state.fillBar8, false);
        setCheckUi(fill16El, !disable16 && state.fillBar16, disable16);
        setCheckUi(scToHatEl, state.scToHat, false);
        setCheckUi(scToHatAddEl, state.scToHatAdd, false);
        setCheckUi(scFromKickEl, state.scFromKick, false);
        setCheckUi(scFromSnareEl, state.scFromSnare, false);
        setCheckUi(preservePitchEl, state.preservePitch, false);

        var anyAssigned = roleSelects.some(function (sel) {
          return sel.value !== DONT_USE_VALUE;
        });
        generateBtn.disabled = !(hasSources && anyAssigned);
      }

      function sendResult(resultString) {
        var msg = { method: "close_and_send", params: [String(resultString)] };
        if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === "function") {
          window.chrome.webview.postMessage(msg);
        } else if (
          window.webkit &&
          window.webkit.messageHandlers &&
          window.webkit.messageHandlers.live &&
          typeof window.webkit.messageHandlers.live.postMessage === "function"
        ) {
          window.webkit.messageHandlers.live.postMessage(msg);
        }
      }

      function submitGenerate() {
        if (generateBtn.disabled) return;
        var assignments = roleSelects.map(function (sel) {
          return sel.value;
        });
        sendResult(
          JSON.stringify({
            style: state.style,
            bars: state.bars,
            fillBar8: state.fillBar8,
            fillBar16: state.bars === 16 && state.fillBar16,
            fillVariation: state.fillVariation,
            scToHat: state.scToHat,
            scToHatAdd: state.scToHatAdd,
            scFromKick: state.scFromKick,
            scFromSnare: state.scFromSnare,
            preservePitch: state.preservePitch,
            assignments: assignments
          })
        );
      }

      styleBtns.forEach(function (btn) {
        btn.addEventListener("click", function () {
          state.style = btn.getAttribute("data-style");
          if (state.style === "ROLLING") state.fillVariation = 1;
          else if (state.style === "STANDARD") state.fillVariation = 2;
          else if (state.style === "STRAIGHT") state.fillVariation = 3;
          syncUi();
        });
      });

      lengthBtns.forEach(function (btn) {
        btn.addEventListener("click", function () {
          var nextBars = Number(btn.getAttribute("data-bars"));
          if (nextBars !== state.bars) {
            state.bars = nextBars;
            if (nextBars === 8) {
              state.fillBar8 = true;
            } else {
              state.fillBar8 = false;
              state.fillBar16 = true;
            }
          }
          syncUi();
        });
      });

      fillVarBtns.forEach(function (btn) {
        btn.addEventListener("click", function () {
          state.fillVariation = Number(btn.getAttribute("data-fill"));
          syncUi();
        });
      });

      function bindToggle(el, getter, setter, isDisabledFn) {
        function toggle() {
          if (isDisabledFn && isDisabledFn()) return;
          setter(!getter());
          syncUi();
        }
        el.addEventListener("click", toggle);
        el.addEventListener("keydown", function (e) {
          if (e.key === " " || e.key === "Spacebar") {
            e.preventDefault();
            toggle();
          }
        });
      }

      bindToggle(
        fill8El,
        function () { return state.fillBar8; },
        function (v) { state.fillBar8 = v; },
      );
      bindToggle(
        fill16El,
        function () { return state.fillBar16; },
        function (v) { state.fillBar16 = v; },
        function () { return state.bars === 8; },
      );
      bindToggle(
        scToHatEl,
        function () { return state.scToHat; },
        function (v) { state.scToHat = v; },
      );
      bindToggle(
        scToHatAddEl,
        function () { return state.scToHatAdd; },
        function (v) { state.scToHatAdd = v; },
      );
      bindToggle(
        scFromKickEl,
        function () { return state.scFromKick; },
        function (v) { state.scFromKick = v; },
      );
      bindToggle(
        scFromSnareEl,
        function () { return state.scFromSnare; },
        function (v) { state.scFromSnare = v; },
      );
      bindToggle(
        preservePitchEl,
        function () { return state.preservePitch; },
        function (v) { state.preservePitch = v; },
      );

      roleSelects.forEach(function (sel) {
        sel.addEventListener("change", syncUi);
      });

      generateBtn.addEventListener("click", submitGenerate);
      document.getElementById("cancelBtn").addEventListener("click", function () {
        sendResult("cancel");
      });

      document.addEventListener("keydown", function (e) {
        if (e.key === "Escape") {
          e.preventDefault();
          sendResult("cancel");
        } else if (e.key === "Enter") {
          e.preventDefault();
          submitGenerate();
        }
      });

      syncUi();
    })();
  </script>
</body>
</html>`;

  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

function buildErrorDialogUrl(message: string): string {
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>D&amp;B Pattern Generator — Error</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; user-select: none; -webkit-user-select: none; }
  html, body {
    width: 100%; height: 100%; overflow: hidden;
    background: #2c353c; color: #e6edf2;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    font-size: 13px;
  }
  .app { display: flex; flex-direction: column; height: 100%; }
  .topbar {
    height: 34px; background: #232b31; border-bottom: 1px solid #3b464f;
    display: flex; align-items: center; justify-content: center; flex-shrink: 0;
  }
  .topbar-title { font-size: 14px; font-weight: 600; color: #e37b74; }
  .content {
    flex: 1; padding: 14px 16px; display: flex; flex-direction: column;
    justify-content: space-between; gap: 12px;
  }
  .error-box {
    border: 1.5px solid #cf6760; border-radius: 7px; background: #362829;
    padding: 10px 13px; font-size: 12.4px; line-height: 1.44;
    color: #f4e8e7; text-align: center; overflow-wrap: anywhere;
  }
  .actions { display: flex; justify-content: center; }
  .btn {
    width: 110px; height: 30px; border-radius: 5px;
    border: 1px solid #59b4d9; background: #2f4450; color: #eef3f7;
    font-size: 12.2px; font-weight: 600; cursor: pointer;
  }
  .btn:hover { background: #395564; border-color: #74c5e6; }
</style>
</head>
<body>
  <div class="app">
    <div class="topbar"><div class="topbar-title">D&amp;B Pattern Generator — Error</div></div>
    <div class="content">
      <div class="error-box">${escapeHtml(message)}</div>
      <div class="actions"><button type="button" class="btn" id="okBtn">OK</button></div>
    </div>
  </div>
  <script>
    (function () {
      function closeDialog() {
        var msg = { method: "close_and_send", params: ["ok"] };
        if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === "function") {
          window.chrome.webview.postMessage(msg);
        } else if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.live) {
          window.webkit.messageHandlers.live.postMessage(msg);
        }
      }
      document.getElementById("okBtn").addEventListener("click", closeDialog);
      document.addEventListener("keydown", function (e) {
        if (e.key === "Escape" || e.key === "Enter") { e.preventDefault(); closeDialog(); }
      });
    })();
  </script>
</body>
</html>`;

  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

export async function showErrorDialog(
  context: ExtensionContext<"1.0.0">,
  message: string,
): Promise<void> {
  try {
    await context.ui.showModalDialog(
      buildErrorDialogUrl(message),
      ERROR_DIALOG_WIDTH,
      ERROR_DIALOG_HEIGHT,
    );
  } catch {
    // Ignore if dialog was dismissed
  }
}

export function parseDialogConfig(raw: string, expectedTrackCount: number): DialogConfig | null {
  if (!raw || raw === "cancel") return null;

  try {
    const parsed = JSON.parse(raw) as Partial<DialogConfig>;
    if (!parsed || typeof parsed !== "object") return null;

    const style: StyleName =
      parsed.style === "STANDARD" || parsed.style === "STRAIGHT" ? parsed.style : "ROLLING";
    const bars: 8 | 16 = parsed.bars === 8 ? 8 : 16;
    const fillVariation: FillVariation =
      parsed.fillVariation === 2 || parsed.fillVariation === 3 ? parsed.fillVariation : 1;

    const rawAssignments = Array.isArray(parsed.assignments) ? parsed.assignments : [];
    const assignments: TrackRoleAssignment[] = [];
    for (let i = 0; i < expectedTrackCount; i++) {
      assignments.push(normalizeRoleValue(rawAssignments[i]));
    }

    return {
      style,
      bars,
      fillBar8: Boolean(parsed.fillBar8),
      fillBar16: bars === 16 && Boolean(parsed.fillBar16),
      fillVariation,
      scToHat: Boolean(parsed.scToHat),
      scToHatAdd: Boolean(parsed.scToHatAdd),
      scFromKick: Boolean(parsed.scFromKick),
      scFromSnare: Boolean(parsed.scFromSnare),
      preservePitch: Boolean(parsed.preservePitch),
      assignments,
    };
  } catch {
    return null;
  }
}
