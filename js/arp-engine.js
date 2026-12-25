/**
 * RETROVOX SUB-1 • 16-STEP ARPEGGIATOR & SEQUENCER ENGINE
 * Rock-solid Web Audio API Lookahead Clock Scheduler with Zero Jitter.
 * Supports Patterns (Up, Down, Up/Down, Random, As-Played, 16-Step Seq),
 * Octave Range (1-4), Clock Divisions, Swing, Gate Length, Latch/Hold Mode,
 * and 16 Interactive Programmable Step Gates.
 */

// Note lengths in sixths of a sixteenth: whole numbers for the triplets and 1/32 too
const ARP_DIVISION_SIXTHS = { '1/4': 24, '1/8': 12, '1/8t': 8, '1/16': 6, '1/16t': 4, '1/32': 3 };

class ArpEngine {
  constructor(audioEngine) {
    this.audio = audioEngine;

    // Parameters
    this.enabled = false;
    this.latch = false;
    this.mode = 'up'; // 'up', 'down', 'updown', 'random', 'asplayed', 'seq'
    this.octaves = 1; // 1 to 4
    this.bpm = 120;
    this.division = '1/16'; // '1/4', '1/8', '1/8t', '1/16', '1/16t', '1/32'
    this.gate = 0.75; // 0.1 to 1.0 (note duration ratio)
    this.swing = 0.0; // 0.0 to 0.7 (even step delay)

    // 16 Programmable Steps (true = active gate, false = rest/pause)
    this.steps = new Array(16).fill(true);

    // Note Tracking
    /** @type {number[]} MIDI notes held down, in order of pressing */
    this.heldKeys = [];
    /** @type {number[]} MIDI notes HOLD keeps after release */
    this.latchedKeys = [];
    /** @type {number[]} MIDI notes of the running arpeggio */
    this.currentSequence = [];
    this.sequenceIndex = 0;
    this.currentStep = 0; // 0 to 15 (sequencer tracker)

    // Master Clock Synchronization
    this.syncMode = 'internal'; // 'internal' or 'external' (Drum Master Sync)
    this.drumEngine = null;
    this.syncModeListeners = []; // (mode) => void, e.g. synth panel and drum rack sync buttons
    /** @type {number | null} drum machine tempo (setExternalTempo, clock ticks), used in external mode */
    this.externalBpm = null;
    this.reportedBpm = 0; // clock tempo last passed to audio.setClockTempo (synced delay)

    // Web Audio Lookahead Clock Timer (Web Worker + Main Thread Fallback)
    this.worker = null;
    this.isRunning = false;
    this.timerId = null;
    this.nextNoteTime = 0.0;
    this.lookahead = 20.0; // ms
    this.scheduleAheadTime = 0.1; // seconds
    this.lightRun = 0; // raised by clearStepLight: step lights scheduled before it stay dark

    // UI Callbacks
    this.onStep = null; // (stepIndex, midiNote) => void
    this.onNoteTrigger = null; // (midiNote) => void

    this.updownDirection = 1; // 1 = up, -1 = down

    this.initClockWorker();
    this.reportTempo();
  }

  /**
   * Tempo of the clock the arpeggiator runs on: its own BPM, or the drum machine's in external mode
   */
  clockBpm() {
    return this.syncMode === 'external' && this.externalBpm ? this.externalBpm : this.bpm;
  }

  /**
   * Passes a changed clock tempo to the synth engine (tempo-synced delay)
   */
  reportTempo() {
    const bpm = this.clockBpm();
    if (Math.abs(bpm - this.reportedBpm) < 1e-6) return;
    this.reportedBpm = bpm;
    if (this.audio && this.audio.setClockTempo) this.audio.setClockTempo(bpm);
  }

  /**
   * Drum machine tempo, also known while its transport stands still
   */
  setExternalTempo(bpm) {
    this.externalBpm = parseFloat(bpm) || null;
    this.reportTempo();
  }

  /**
   * Initializes background Web Worker for rock-solid zero-jitter timing
   */
  initClockWorker() {
    try {
      const workerBlobCode = `
        let timerId = null;
        let interval = 20;
        self.onmessage = function(e) {
          if (e.data === 'start') {
            if (timerId) clearInterval(timerId);
            timerId = setInterval(function() {
              self.postMessage('tick');
            }, interval);
          } else if (e.data === 'stop') {
            if (timerId) {
              clearInterval(timerId);
              timerId = null;
            }
          } else if (e.data && e.data.interval) {
            interval = e.data.interval;
            if (timerId) {
              clearInterval(timerId);
              timerId = setInterval(function() {
                self.postMessage('tick');
              }, interval);
            }
          }
        };
      `;
      const blob = new Blob([workerBlobCode], { type: 'application/javascript' });
      this.worker = new Worker(URL.createObjectURL(blob));
      this.worker.onmessage = (e) => {
        if (e.data === 'tick' && this.enabled && this.isRunning) {
          this.scheduler();
        }
      };
    } catch (err) {
      console.warn('Web Worker Clock fallback to main thread timer:', err);
      this.worker = null;
    }
  }

  /**
   * Toggles the Arpeggiator On / Off
   */
  setEnabled(on) {
    this.enabled = !!on;
    if (this.enabled) {
      this.rebuildSequence();
      if (this.syncMode === 'internal') {
        if (this.heldKeys.length > 0 || (this.latch && this.latchedKeys.length > 0)) {
          this.startClock();
        }
      }
    } else {
      this.stopClock();
      this.audio.allNotesOff();
      this.clearStepLight();
    }
  }

  /**
   * Turns the sequencer LEDs off, including the step lights already waiting in the look-ahead window
   */
  clearStepLight() {
    this.lightRun++;
    if (this.onStep) this.onStep(-1);
  }

  /**
   * Toggles Latch / Hold Mode
   */
  setLatch(on) {
    this.latch = !!on;
    if (!this.latch) {
      this.latchedKeys = [];
      // With the arp off the NoteRouter releases the voices itself
      if (this.enabled && this.heldKeys.length === 0) {
        this.stopClock();
        this.audio.allNotesOff();
        this.clearStepLight();
      }
    } else {
      if (this.heldKeys.length > 0) {
        this.latchedKeys = [...this.heldKeys];
      }
    }
  }

  /**
   * Switches Clock Sync Mode ('internal' standalone vs 'external' drum slave)
   */
  onSyncModeChange(listener) {
    this.syncModeListeners.push(listener);
  }

  toggleSyncMode() {
    this.setSyncMode(this.syncMode === 'external' ? 'internal' : 'external');
    return this.syncMode;
  }

  setSyncMode(mode) {
    this.syncMode = mode === 'external' ? 'external' : 'internal';
    this.syncModeListeners.forEach((listener) => listener(this.syncMode));
    this.reportTempo();
    this.clearStepLight();
    if (this.syncMode === 'external') {
      if (this.isRunning) this.stopClock();
    } else {
      if (this.enabled && (this.heldKeys.length > 0 || (this.latch && this.latchedKeys.length > 0))) {
        this.startClock();
      }
    }
  }

  handleExternalTransport(isPlaying) {
    if (this.syncMode !== 'external') return;
    if (isPlaying) {
      this.currentStep = 0;
      this.sequenceIndex = 0;
      this.rebuildSequence();
    } else {
      this.audio.allNotesOff();
      this.clearStepLight();
    }
  }

  /**
   * One sixteenth step of the drum clock: starts at `time` and lasts `stepSec` (swung).
   * Plays every note of the division that starts inside it, counted from the start of the bar.
   */
  handleExternalClockTick(stepIndex, time, beatSec, stepSec) {
    if (beatSec > 0) this.setExternalTempo(60 / beatSec);
    if (this.syncMode !== 'external' || !this.enabled) return;
    if (this.heldKeys.length === 0 && (!this.latch || this.latchedKeys.length === 0)) return;

    const sixteenth = 15 / this.clockBpm();
    const step = stepSec > 0 ? stepSec : sixteenth;
    const length = ARP_DIVISION_SIXTHS[this.division];
    const stepStart = stepIndex * 6;

    for (let at = Math.ceil(stepStart / length) * length; at < stepStart + 6; at += length) {
      const offset = at - stepStart;
      const onset = (offset / 6) * step;
      // 1/8 and 1/4 span whole swing pairs; shorter notes end on the swung grid, in this step or the next
      const end = offset + length;
      let noteSec = (length / 6) * sixteenth;
      if (end <= 6) noteSec = (end / 6) * step - onset;
      else if (end <= 12) noteSec = step + ((end - 6) / 6) * (2 * sixteenth - step) - onset;
      this.scheduleNote(time + onset, stepIndex, noteSec);
    }
  }

  setMode(mode) {
    this.mode = mode;
    this.rebuildSequence();
  }

  setOctaves(oct) {
    this.octaves = Math.max(1, Math.min(4, parseInt(oct, 10)));
    this.rebuildSequence();
  }

  setBpm(bpm) {
    this.bpm = Math.max(40, Math.min(280, parseFloat(bpm)));
    this.reportTempo();
  }

  setDivision(div) {
    this.division = div;
  }

  setGate(gate) {
    this.gate = Math.max(0.1, Math.min(1.0, parseFloat(gate)));
  }

  setSwing(swing) {
    this.swing = Math.max(0.0, Math.min(0.7, parseFloat(swing)));
  }

  setStep(index, active) {
    if (index >= 0 && index < 16) {
      this.steps[index] = !!active;
    }
  }

  toggleStep(index) {
    if (index >= 0 && index < 16) {
      this.steps[index] = !this.steps[index];
      return this.steps[index];
    }
    return false;
  }

  /**
   * Handle Key Down from Keyboard / MIDI
   */
  handleKeyDown(midiNote) {
    if (!this.heldKeys.includes(midiNote)) {
      if (this.latch && this.heldKeys.length === 0) {
        // If latch is active and starting a new chord, replace latched keys
        this.latchedKeys = [];
      }
      this.heldKeys.push(midiNote);
      if (this.latch) {
        this.latchedKeys = [...this.heldKeys];
      }
      this.rebuildSequence();
      // In external sync the drum ticks play the notes
      if (this.enabled && this.syncMode === 'internal') {
        this.startClock();
      }
    }
  }

  /**
   * Handle Key Up from Keyboard / MIDI
   */
  handleKeyUp(midiNote) {
    this.heldKeys = this.heldKeys.filter((n) => n !== midiNote);
    if (!this.latch) {
      if (this.enabled && this.heldKeys.length === 0) {
        this.stopClock();
        this.audio.allNotesOff();
        this.clearStepLight();
      } else {
        this.rebuildSequence();
      }
    }
  }

  /**
   * Builds the note array based on held notes, mode, and octave range
   */
  rebuildSequence() {
    const sourceNotes = this.latch && this.heldKeys.length === 0 ? this.latchedKeys : this.heldKeys;
    if (!sourceNotes || sourceNotes.length === 0) {
      this.currentSequence = [];
      return;
    }

    let baseNotes = [...sourceNotes];

    // Sort for pitch-based modes
    if (['up', 'down', 'updown'].includes(this.mode)) {
      baseNotes.sort((a, b) => a - b);
    }

    const multiOctaveNotes = [];
    for (let oct = 0; oct < this.octaves; oct++) {
      for (const note of baseNotes) {
        multiOctaveNotes.push(note + oct * 12);
      }
    }

    switch (this.mode) {
      case 'up':
        this.currentSequence = multiOctaveNotes;
        break;

      case 'down':
        this.currentSequence = multiOctaveNotes.reverse();
        break;

      case 'updown': {
        const up = [...multiOctaveNotes];
        const down = [...multiOctaveNotes].reverse().slice(1, -1);
        this.currentSequence = up.concat(down);
        break;
      }

      case 'random':
      case 'asplayed':
      case 'seq':
      default:
        this.currentSequence = multiOctaveNotes;
        break;
    }

    if (this.sequenceIndex >= this.currentSequence.length) {
      this.sequenceIndex = 0;
    }
  }

  /**
   * Calculates the interval time for current division & clock tempo (in seconds)
   */
  getStepInterval(stepNum) {
    const beatSec = 60.0 / this.clockBpm();
    let baseSec = beatSec * 0.25; // 1/16th note default

    switch (this.division) {
      case '1/4':
        baseSec = beatSec;
        break;
      case '1/8':
        baseSec = beatSec * 0.5;
        break;
      case '1/8t':
        baseSec = beatSec * 0.5 * (2 / 3);
        break;
      case '1/16':
        baseSec = beatSec * 0.25;
        break;
      case '1/16t':
        baseSec = beatSec * 0.25 * (2 / 3);
        break;
      case '1/32':
        baseSec = beatSec * 0.125;
        break;
    }

    // Apply Swing on odd steps (1, 3, 5...)
    if (this.swing > 0.01) {
      if (stepNum % 2 === 1) {
        return baseSec * (1.0 - this.swing * 0.45);
      } else {
        return baseSec * (1.0 + this.swing * 0.45);
      }
    }

    return baseSec;
  }

  /**
   * Starts the High-Precision Lookahead Clock Scheduler
   */
  startClock() {
    if (this.isRunning) return;
    if (!this.audio.ctx) {
      this.audio.initAudio();
    }

    this.isRunning = true;
    this.nextNoteTime = this.audio.ctx.currentTime + 0.01;
    this.currentStep = 0;
    this.sequenceIndex = 0;

    if (this.worker) {
      this.worker.postMessage('start');
    } else {
      const tick = () => {
        if (!this.enabled || !this.isRunning) return;
        this.scheduler();
        this.timerId = setTimeout(tick, this.lookahead);
      };
      this.timerId = setTimeout(tick, 0);
    }
  }

  stopClock() {
    this.isRunning = false;
    if (this.worker) {
      this.worker.postMessage('stop');
    }
    if (this.timerId) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
    this.currentStep = 0;
    this.sequenceIndex = 0;
  }

  /**
   * Schedules note events within lookahead window
   */
  scheduler() {
    if (!this.audio.ctx) return;

    while (this.nextNoteTime < this.audio.ctx.currentTime + this.scheduleAheadTime) {
      this.scheduleNote(this.nextNoteTime, this.currentStep);
      const stepDuration = this.getStepInterval(this.currentStep);
      this.nextNoteTime += stepDuration;
      this.currentStep = (this.currentStep + 1) % 16;
    }
  }

  scheduleNote(time, stepIndex, noteSec = this.getStepInterval(stepIndex)) {
    if (this.currentSequence.length === 0) return;

    // Pick note based on mode
    let midiNote;
    if (this.mode === 'random') {
      const randIdx = Math.floor(Math.random() * this.currentSequence.length);
      midiNote = this.currentSequence[randIdx];
    } else {
      midiNote = this.currentSequence[this.sequenceIndex % this.currentSequence.length];
      this.sequenceIndex++;
    }

    const isStepActive = this.steps[stepIndex];
    const duration = noteSec * this.gate;

    if (isStepActive && midiNote !== undefined) {
      // Schedule Audio Trigger
      const delayMs = Math.max(0, (time - this.audio.ctx.currentTime) * 1000);

      setTimeout(() => {
        if (this.enabled && (this.heldKeys.length > 0 || (this.latch && this.latchedKeys.length > 0))) {
          this.audio.noteOn(midiNote, 0.9);
          if (this.onNoteTrigger) this.onNoteTrigger(midiNote);
        }
      }, delayMs);

      setTimeout(
        () => {
          if (this.enabled) {
            this.audio.noteOff(midiNote);
          }
        },
        delayMs + duration * 1000
      );
    }

    // Schedule UI LED Visualizer callback
    const visualDelayMs = Math.max(0, (time - this.audio.ctx.currentTime) * 1000);
    const run = this.lightRun;
    setTimeout(() => {
      if (run === this.lightRun && this.enabled && this.onStep) {
        this.onStep(stepIndex, isStepActive ? midiNote : null);
      }
    }, visualDelayMs);
  }
}

window.ArpEngine = ArpEngine;
