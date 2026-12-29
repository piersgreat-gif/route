// Works out where the car was left from many GPS fixes, not just the last one.
import { distance } from './services.js';

/** Fed every fix of a drive. `spot` is the best answer so far, and `left` is true once they've walked off. */
export class ParkWatch {
  constructor() { this.reset(); }
  reset() { this.still = []; this.next = []; this.spot = null; this.left = false; this.walk = 0; }
  add(fix) {
    const v = fix.speed;
    if (v > 3) return this.reset(); // still driving, or driving again
    if (this.left) return;
    if (v == null || v < 0.8) { // no speed at all usually means standing still
      const apart = this.spot ? distance(this.spot.coord, fix.coord) : 0;
      if (apart > Math.max(12, Math.min(fix.accuracy, 25))) { // one stray reading, or have they crept forward to another space?
        this.next.push(fix); if (this.next.length < 3) return; this.still = this.next;
      } else this.still.push(fix);
      this.next = []; if (this.still.length > 90) this.still.shift(); this.walk = 0; this.settle(); return;
    }
    // Walking pace for a while after standing still means they've got out. The car stays where it was.
    if (this.still.length >= 4 && ++this.walk >= 8) this.left = true;
  }
  /** Better fixes count for more, so one bad reading barely moves the spot. */
  settle() {
    let w = 0, x = 0, y = 0; for (const f of this.still) { const k = 1 / Math.max(3, f.accuracy || 50) ** 2; w += k; x += f.coord[0] * k; y += f.coord[1] * k; }
    const accs = this.still.map(f => f.accuracy || 50).sort((a, b) => a - b);
    this.spot = { coord: [x / w, y / w], accuracy: Math.round(accs[Math.floor(accs.length / 4)]), fixes: this.still.length };
  }
}
