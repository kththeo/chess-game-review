const ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!?{~}(^)[_]@#$,./&-*++=';
const square = (i: number) => 'abcdefgh'[i % 8] + (Math.floor(i / 8) + 1);

/** Decodes chess.com's two-characters-per-move notation. */
export function decodeMoves(tcn: string) {
  return (tcn.match(/../g) ?? []).map(([a, b]) => {
    const from = ALPHABET.indexOf(a);
    let to = ALPHABET.indexOf(b);
    let promotion: string | undefined;
    if (to > 63) {
      promotion = 'qnrb'[Math.floor((to - 64) / 3)];
      to = from + (from < 16 ? -8 : 8) + ((to - 1) % 3) - 1;
    }
    return { from: square(from), to: square(to), promotion };
  });
}
