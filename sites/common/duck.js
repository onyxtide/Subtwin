// sites/common/duck.js: MAIN world, loaded before a site's inject.js.
//
// Read-aloud ducking and speed sharing for sites whose player is a plain
// <video> element (Netflix, Crunchyroll). The body is the YouTube adapter's
// own duck code, unchanged; it talks to a "player" with YouTube's API shape,
// which videoShim() provides on top of the element. A site's inject.js calls
//   const duck = window.__dsMakeDuck(post, () => window.__dsVideoShim());
// and then duck(on, pct, fit, nav) for each "ttsDuck" message.
(() => {
  "use strict";
  if (window.__dsMakeDuck) return;

  window.__dsVideoShim = function videoShim(selector) {
    const v = document.querySelector(selector || "video");
    if (!v) return null;
    return {
      getVolume: () => Math.round((v.volume || 0) * 100),
      setVolume: (x) => { v.volume = Math.max(0, Math.min(1, x / 100)); },
      getPlaybackRate: () => v.playbackRate || 1,
      setPlaybackRate: (r) => { v.playbackRate = r; },
    };
  };

  window.__dsMakeDuck = function makeDuck(post, activePlayer) {
    // ---- read-aloud ducking + speed sharing -----------------------------------
    // Lower the player's own audio while a spoken line plays, through the
    // player's API rather than video.volume: YouTube rewrites the element's
    // volume from its own state, so the element is the wrong place to argue.
    // Restore is POLITE: only when the value still sits where we put it. A user
    // who grabbed a control mid-speech has expressed a preference, and stomping
    // it to "restore" would be the louder bug. Both halves therefore remember
    // what they actually SET, never recompute at restore time: the duck depth
    // is a live setting, and the player may snap a rate to its own steps.
    let duckSavedVol = -1;
    let duckRestoreTo = -1;       // give-back ramp's destination (-1 = no ramp):
                                  // the only honest "user volume" mid-restore        // the user's volume, to give back
    let duckSetVol = -1;          // the level we are holding (the ramp's target)
    // The 25%↔100% square wave was audible on every dense passage, so the two
    // transitions ramp over ~200ms instead of stepping. Ownership is no longer
    // "volume equals the target" (mid-ramp it never is) but "volume equals
    // the LAST VALUE WE WROTE": any other reading means the user grabbed the
    // slider, and the ramp stops where it stands rather than fighting them
    // (their later duck-off then simply drops the capture, as before).
    let duckLastWrote = -1;       // the polite-ownership comparand
    let duckRampTimer = 0;
    const DUCK_RAMP_MS = 200;
    const DUCK_RAMP_STEPS = 4;
    function duckRampClear() {
      if (duckRampTimer) { clearTimeout(duckRampTimer); duckRampTimer = 0; }
    }
    // A chain of setTimeouts, not setInterval: everything inject schedules runs
    // on setTimeout (the test clock's stated contract), and the chain form means
    // a cleared timer stops the whole ramp mid-flight.
    function duckRampTo(p, target, onDone) {
      duckRampClear();
      const from = p.getVolume();
      if (from === target) { duckLastWrote = target; if (onDone) onDone(); return; }
      let step = 0;
      const tick = () => {
        duckRampTimer = 0;
        let cur;
        try { cur = p.getVolume(); } catch (_e) { return; }
        // Stop if the user grabbed it. Their starting value only counts before our first
        // step: after it, a slider dragged back to exactly that value is theirs.
        if (cur !== duckLastWrote && (step > 0 || cur !== from)) return;
        step++;
        const v = step >= DUCK_RAMP_STEPS ? target
          : Math.round(from + (target - from) * step / DUCK_RAMP_STEPS);
        duckLastWrote = v;
        try { p.setVolume(v); } catch (_e) { return; }
        if (step >= DUCK_RAMP_STEPS) { if (onDone) onDone(); return; }
        duckRampTimer = setTimeout(tick, DUCK_RAMP_MS / DUCK_RAMP_STEPS);
      };
      duckRampTimer = setTimeout(tick, DUCK_RAMP_MS / DUCK_RAMP_STEPS);
    }
    function duckVolume(p, on, pct) {
      if (typeof p.getVolume !== "function" || typeof p.setVolume !== "function") return;
      if (on) {
        const share = Math.max(0, Math.min(100, typeof pct === "number" ? pct : 25));
        // A duck landing while the give-back ramp is still climbing must not
        // read the player: mid-ramp it holds a half-restored value, and saving
        // THAT as "the user's volume" walked the audio down a step per line:
        // 80→20→15→5→0 in four boundaries on a real 2x run (2026-09-01), and
        // the zero stuck until the page reloaded. The user's volume is the
        // ramp's TARGET; adopt it and let this duck start from there.
        // …but adopt POLITELY, like every other path here. The ramp stops itself
        // when the user grabs the slider, and it used to leave duckRestoreTo
        // standing, so the next line adopted a value the user had already
        // overruled and pushed the audio back down to a share of it. Their
        // reading is the preference the moment it stops being ours.
        if (duckSavedVol < 0 && duckRestoreTo >= 0) {
          duckRampClear();
          let cur = -1;
          try { cur = p.getVolume(); } catch (_e) { cur = -1; }
          if (duckLastWrote >= 0 && cur === duckLastWrote) {
            duckSavedVol = duckRestoreTo;
            duckRestoreTo = -1;
            duckSetVol = Math.round(duckSavedVol * share / 100);
            duckLastWrote = duckSetVol;
            p.setVolume(duckSetVol);
            return;
          }
          duckRestoreTo = -1;      // not ours any more: drop it and read them
        }
        if (duckSavedVol >= 0) {
          // Already ducked, and the depth moved under us: the popup's two volume
          // sliders sit together, so this one has to answer as promptly as the
          // other: a chasing ramp would lag the drag, so this branch still
          // steps. Recompute from the SAVED volume, never from the ducked one:
          // compounding would walk the audio down to nothing over a long line.
          const want = Math.round(duckSavedVol * share / 100);
          if (want !== duckSetVol && p.getVolume() === duckLastWrote) {
            duckRampClear();
            duckSetVol = want;
            duckLastWrote = want;
            p.setVolume(want);
          }
          return;
        }
        const v = p.getVolume();
        duckSavedVol = v;
        duckSetVol = Math.round(v * share / 100);
        duckLastWrote = v;                 // the ramp starts from their value
        duckRampTo(p, duckSetVol);
      } else {
        if (duckSavedVol < 0) return;
        const giveBack = duckSavedVol;
        if (p.getVolume() === duckLastWrote) {
          duckRestoreTo = giveBack;
          duckRampTo(p, giveBack, () => { duckLastWrote = -1; duckRestoreTo = -1; });
        } else {
          // The user moved the volume mid-ramp: theirs now. Stop the ramp,
          // which would otherwise keep walking it down to the duck depth
          // with nothing left to give it back.
          duckRampClear();
          duckLastWrote = -1; duckRestoreTo = -1;
        }
        duckSavedVol = -1; duckSetVol = -1;
      }
    }

    // Speed sharing, one line at a time: when even 1.4× speech cannot fit a cue,
    // content.js sends `fit`: the absolute video rate at which it just would:
    // and the video slows toward it, never below 76% of the user's own rate
    // (the clamp a 200k-user competitor shipped). The moment the rate turns up
    // anywhere we did not put it, the dial moved under us. That used to latch a
    // hands-off for the REST of the video, and the first muted completeness run
    // caught the latch tripping at second zero of a fresh video: YouTube's own
    // session-rate restore (the "remember my speed" write) landed while the
    // first line's fit was already held, read as "the user grabbed the dial",
    // and every rate ask for the whole video was ignored (applied:0, player
    // pinned). Anyone with a remembered non-1x speed and read-aloud on hit the
    // same latch every single video. So a move is an EVENT now, not a state:
    // let go, tell content the new base, and let the next line decide against
    // it. A viewer's explicit choice still wins every gap: we never overwrite
    // it while not holding, and a dense line slowing under them is exactly
    // what the sizing (and D114's completeness mode) is FOR.
    let rateSavedBase = -1;       // the user's own rate, to give back
    let rateSet = -1;             // what the player actually became after our set
    let rateMoved = false;        // the dial moved under a hold JUST NOW (edge,
                                  // rides one report; never a lasting hands-off)
    // Who owns the rate right now, said out loud. This side is the only one that
    // knows: content used to work it out by watching the element and reading
    // back our own slowdown as the viewer's choice: three separate bugs from
    // one wrong signal (采样器根修-方案 §二). Quiet when nothing changed, so a
    // per-line duck does not turn into a message storm.
    let rateSaid = "";
    function rateReport(p) {
      let cur = 0;
      try {
        if (p && typeof p.getPlaybackRate === "function") cur = p.getPlaybackRate() || 0;
      } catch (_e) { /* a player mid-teardown answers nothing */ }
      const applied = rateSet >= 0 ? rateSet : 0;
      // The viewer's own rate: what we saved when we took the wheel, or simply
      // what the player is at when we are not holding it.
      const base = rateSavedBase >= 0 ? rateSavedBase : cur;
      const stamp = applied + "|" + base + "|" + (rateMoved ? 1 : 0);
      if (stamp === rateSaid) return;
      rateSaid = stamp;
      post("ttsrate", { applied: applied, base: base, touched: rateMoved });
      rateMoved = false;              // an edge: said once, then over
    }
    function rateRestore(p, cur) {
      if (rateSavedBase < 0) return;
      if (cur === rateSet) p.setPlaybackRate(rateSavedBase);
      else rateMoved = true;          // their new rate stays; content re-learns it
      rateSavedBase = -1; rateSet = -1;
      rateReport(p);
    }
    function shareRate(p, on, fit) {
      if (typeof p.getPlaybackRate !== "function" ||
          typeof p.setPlaybackRate !== "function") return;
      const cur = p.getPlaybackRate();
      if (!on || typeof fit !== "number" || !(fit > 0)) {
        rateRestore(p, cur);                      // line over, or this line fits
        return;
      }
      if (rateSet >= 0 && cur !== rateSet) {      // moved since we set it: let
        rateMoved = true;                         // go, re-learn, next line
        rateSavedBase = -1; rateSet = -1;         // decides against the new base
        // Redundant today: duck() reports after every message, so this state
        // reaches content either way, and a mutation removing this line stays
        // green. Kept because shareRate's own contract is "report what you
        // changed": the day anything else calls it, this is what makes it true.
        rateReport(p);
        return;
      }
      const base = rateSavedBase >= 0 ? rateSavedBase : cur;
      if (fit >= base) {                          // fits at the user's own rate
        rateRestore(p, cur);
        return;
      }
      if (rateSavedBase < 0) rateSavedBase = base;
      // Snap UP to the player's 0.05 steps ourselves: its own snapping rounds
      // DOWN (measured on the real player), which would cut under the floor.
      // The epsilon keeps float dust (0.9*20 = 18.000…004) from ceiling one
      // step too far.
      //
      // The floor here is DEFENSE, not policy: content's sizing already floors
      // its asks (0.76 of the user's rate normally, 0.25 in "read everything"
      // mode: D114). When this line still said 0.76 it silently clamped every
      // completeness ask back up, and the first muted 2x run read over=37/40
      // with the sizing believing fits it never got. A quarter of the user's
      // rate matches the deepest ask content can make; anything below that is
      // a malformed message and gets the old refusal.
      const want = Math.max(0.25 * base, fit);
      p.setPlaybackRate(Math.ceil(want * 20 - 1e-9) / 20);
      rateSet = p.getPlaybackRate();              // read back all the same: the
                                                  // comparand is what it BECAME
      if (rateSet === rateSavedBase) { rateSavedBase = -1; rateSet = -1; }
      rateReport(p);
    }

    function duck(on, pct, fit, nav) {
      try {
        const p = activePlayer();
        if (p) {
          duckVolume(p, on, pct);
          shareRate(p, on, fit);
        } else if (!on) {
          // Nothing to hand the capture back to, and this is the ordinary shape
          // of leaving a video, not an edge case: content stops read-aloud, and
          // by the time the message lands YouTube has already replaced the
          // player. Dropping the capture is not merely tidy. Carried forward, the
          // stale saved volume makes the next video's first duck decide it is
          // "already ducked to the right place" and set nothing at all, so the
          // line speaks over full-volume audio with no sign of why.
          duckRampClear();
          // duckRestoreTo with them: a ramp destination that outlives its player
          // is a volume from the previous video waiting to be adopted on this one.
          duckSavedVol = -1; duckSetVol = -1; duckLastWrote = -1; duckRestoreTo = -1;
          rateSavedBase = -1; rateSet = -1;
        }
        if (nav) { rateMoved = false; rateSaid = ""; }  // new video, fresh slate
        if (p) rateReport(p);
      } catch (_e) {
        duckRampClear();
        duckSavedVol = -1; duckSetVol = -1; duckLastWrote = -1; duckRestoreTo = -1;
        rateSavedBase = -1; rateSet = -1;
      }
    }

    return duck;
  };
})();
