let ctx: AudioContext | undefined;
export let soundOn = localStorage.getItem('sound') !== 'off';
export function toggleSound() {
  soundOn = !soundOn;
  localStorage.setItem('sound', soundOn ? 'on' : 'off');
}

/** A short wooden knock; captures are lower and louder, checks get a second, higher tap. */
export function moveSound(capture: boolean, check: boolean) {
  if (!soundOn) return;
  ctx ??= new AudioContext();
  const knock = (at: number, freq: number, volume: number) => {
    const osc = ctx!.createOscillator();
    const gain = ctx!.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, at);
    osc.frequency.exponentialRampToValueAtTime(freq / 3, at + 0.07);
    gain.gain.setValueAtTime(volume, at);
    gain.gain.exponentialRampToValueAtTime(0.001, at + 0.09);
    osc.connect(gain).connect(ctx!.destination);
    osc.start(at);
    osc.stop(at + 0.1);
  };
  knock(ctx.currentTime, capture ? 260 : 420, capture ? 0.35 : 0.22);
  if (check) knock(ctx.currentTime + 0.08, 700, 0.15);
}
