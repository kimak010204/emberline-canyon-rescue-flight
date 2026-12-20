// Emberline audio: a small WebAudio engine room. The radial hum follows
// throttle and rpm, wind rises with airspeed, and the canyon answers with
// chimes, thuds and splashes. Starts on first input, M mutes.

export function createAudio() {
  let context = null;
  let engineOsc = null;
  let engineGain = null;
  let engineFilter = null;
  let windGain = null;
  let windFilter = null;
  let muted = false;

  function ensureStarted() {
    if (context) {
      if (context.state === 'suspended') context.resume();
      return;
    }
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return;
    context = new AudioCtor();

    engineOsc = context.createOscillator();
    engineOsc.type = 'sawtooth';
    engineOsc.frequency.value = 55;
    const subOsc = context.createOscillator();
    subOsc.type = 'triangle';
    subOsc.frequency.value = 28;
    engineFilter = context.createBiquadFilter();
    engineFilter.type = 'lowpass';
    engineFilter.frequency.value = 420;
    engineGain = context.createGain();
    engineGain.gain.value = 0;
    engineOsc.connect(engineFilter);
    subOsc.connect(engineFilter);
    engineFilter.connect(engineGain).connect(context.destination);
    engineOsc.start();
    subOsc.start();
    engineOsc._sub = subOsc;

    // Wind: looped filtered noise, opened up by airspeed.
    const noiseBuffer = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < data.length; i++) {
      const white = Math.random() * 2 - 1;
      last = last * 0.72 + white * 0.28;
      data[i] = last * 1.6;
    }
    const noise = context.createBufferSource();
    noise.buffer = noiseBuffer;
    noise.loop = true;
    windFilter = context.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 700;
    windFilter.Q.value = 0.6;
    windGain = context.createGain();
    windGain.gain.value = 0;
    noise.connect(windFilter).connect(windGain).connect(context.destination);
    noise.start();
  }

  function update(plane, flying) {
    if (!context) return;
    const now = context.currentTime;
    const rpm = flying ? 0.22 + plane.throttle * 0.95 : 0;
    const freq = 42 + rpm * 74;
    engineOsc.frequency.setTargetAtTime(freq, now, 0.08);
    engineOsc._sub.frequency.setTargetAtTime(freq * 0.5, now, 0.08);
    engineFilter.frequency.setTargetAtTime(320 + rpm * 900, now, 0.1);
    engineGain.gain.setTargetAtTime(muted || !flying ? 0 : 0.028 + plane.throttle * 0.05, now, 0.12);
    const wind = flying ? Math.min(0.09, Math.max(0, (plane.speed - 18) * 0.0016)) : 0;
    windGain.gain.setTargetAtTime(muted ? 0 : wind, now, 0.2);
    windFilter.frequency.setTargetAtTime(500 + plane.speed * 16, now, 0.2);
  }

  function tone(freq, seconds, type, volume, slideTo) {
    if (!context || muted) return;
    const osc = context.createOscillator();
    const gain = context.createGain();
    const now = context.currentTime;
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, now + seconds);
    gain.gain.setValueAtTime(volume, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + seconds);
    osc.connect(gain).connect(context.destination);
    osc.start(now);
    osc.stop(now + seconds + 0.02);
  }

  function noiseBurst(seconds, volume, filterFreq) {
    if (!context || muted) return;
    const buffer = context.createBuffer(1, context.sampleRate * seconds, context.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
    const source = context.createBufferSource();
    source.buffer = buffer;
    const filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = filterFreq;
    const gain = context.createGain();
    gain.gain.value = volume;
    source.connect(filter).connect(gain).connect(context.destination);
    source.start();
  }

  return {
    ensureStarted,
    update,
    chime() { tone(880, 0.35, 'sine', 0.12); tone(1318, 0.5, 'sine', 0.09); },
    thud() { tone(72, 0.4, 'sine', 0.3, 38); noiseBurst(0.25, 0.2, 500); },
    splash() { noiseBurst(0.8, 0.22, 1400); },
    release() { noiseBurst(0.5, 0.14, 900); },
    fanfare() { [523, 659, 784, 1046].forEach((f, i) => setTimeout(() => tone(f, 0.5, 'triangle', 0.12), i * 130)); },
    toggleMute() { muted = !muted; return muted; },
    get muted() { return muted; },
  };
}
