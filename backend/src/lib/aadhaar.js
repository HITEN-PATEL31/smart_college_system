// Aadhaar number checks: 12 digits, not starting with 0 or 1, and a valid Verhoeff check digit (catches typos).
const D = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
const P = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];

export function verhoeffValid(digits) {
  let c = 0;
  [...String(digits)].reverse().forEach((ch, i) => { c = D[c][P[i % 8][Number(ch)]]; });
  return c === 0;
}
/** Normalise "3199 3903 3195" / "3199-3903-3195" to digits only. */
export const cleanAadhaar = (s) => String(s ?? '').replace(/[\s-]/g, '');
export const isAadhaar = (s) => /^[2-9]\d{11}$/.test(s) && verhoeffValid(s);
export const maskAadhaar = (last4) => (last4 ? `XXXX XXXX ${last4}` : null);
