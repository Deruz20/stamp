import { describe, expect, it } from 'vitest';
import {
  applyNaturalInkToRgba,
  inspectStampSvg,
  renderStampSvgWithDate,
  RASTER_WIDTH_PX,
} from '../src/lib/stamp-svg';
import sampleSvg from '../samples/sample.stamp.svg?raw';

function buildMinimalStampSvg(extraInside = '', dayGap = 0.08): string {
  const glyphs: string[] = [];
  for (let i = 0; i <= 9; i++) {
    glyphs.push(`<path id="d-${i}" data-adv="0.5" d="M0 0h1v1h-1z"/>`);
  }
  for (let c = 65; c <= 90; c++) {
    const ch = String.fromCharCode(c);
    const adv = ch === 'I' ? '0.2' : '0.6';
    glyphs.push(`<path id="d-${ch}" data-adv="${adv}" d="M0 0h1v1h-1z"/>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 700 449" data-width-mm="53" data-height-mm="34">
  <defs>${glyphs.join('')}</defs>
  ${extraInside}
  <g id="date" data-cx="350" data-y="230" data-size="50" data-space="0.25" data-day-gap="${dayGap}" data-color="#cc2222"></g>
</svg>`;
}

describe('stamp SVG contract, day gap, and natural ink texture', () => {
  it('reads dynamic 53x34mm dimensions and 700x449 viewBox from sample.stamp.svg', () => {
    const parsed = inspectStampSvg(sampleSvg);
    expect(parsed.viewBoxWidth).toBe(700);
    expect(parsed.viewBoxHeight).toBe(449);
    expect(parsed.widthMm).toBe(53);
    expect(parsed.heightMm).toBe(34);
    expect(parsed.dateSlot.dayGap).toBeCloseTo(0.09, 4);
    expect(parsed.glyphAdvances.size).toBe(36);
  });

  it('places centered date glyphs with exact data-day-gap spacing and 1400x898 output dimensions', () => {
    const svg = buildMinimalStampSvg('', 0.1);
    const { svgString, width, height } = renderStampSvgWithDate(svg, '27 NOV 2026');

    expect(width).toBe(RASTER_WIDTH_PX);
    expect(height).toBe(Math.round((1400 * 34) / 53)); // 898

    const doc = new DOMParser().parseFromString(svgString, 'image/svg+xml');
    const root = doc.documentElement;
    expect(root.getAttribute('width')).toBe('1400');
    expect(root.getAttribute('height')).toBe('898');

    const dateGroup = doc.getElementById('date');
    expect(dateGroup).not.toBeNull();
    expect(dateGroup!.getAttribute('fill')).toBe('#cc2222');

    const uses = Array.from(dateGroup!.children);
    expect(uses).toHaveLength(9);

    // Advances: 5.3 + dayGap (0.1) = 5.4 em -> startX = 350 - (5.4 * 50) / 2 = 215
    // After '2' (+0.5*50 + 0.1*50 = +30), '7' sits at 245
    const expectedHrefs = ['#d-2', '#d-7', '#d-N', '#d-O', '#d-V', '#d-2', '#d-0', '#d-2', '#d-6'];
    const expectedXs = [215, 245, 282.5, 312.5, 342.5, 385, 410, 435, 460];

    uses.forEach((el, idx) => {
      expect(el.tagName).toBe('use');
      expect(el.getAttribute('href')).toBe(expectedHrefs[idx]);
      const match = /^translate\(([-0-9.eE]+)\s+([-0-9.eE]+)\)\s+scale\(([-0-9.eE]+)\)$/.exec(
        el.getAttribute('transform') ?? '',
      );
      expect(match).not.toBeNull();
      expect(Number(match![1])).toBeCloseTo(expectedXs[idx], 6);
      expect(Number(match![2])).toBeCloseTo(230, 6);
      expect(Number(match![3])).toBeCloseTo(50, 6);
    });
  });

  it('produces deterministic natural ink speckle around ~93% average opacity and preserves transparent background', () => {
    const w = 120;
    const h = 80;
    const makeBuf = () => {
      const buf = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const inked = y >= 20 && y < 60 && x >= 20 && x < 100;
          buf[i] = 30;
          buf[i + 1] = 60;
          buf[i + 2] = 160;
          buf[i + 3] = inked ? 255 : 0;
        }
      }
      return buf;
    };

    const buf1 = makeBuf();
    const buf2 = makeBuf();
    applyNaturalInkToRgba(buf1, w, h, 424242);
    applyNaturalInkToRgba(buf2, w, h, 424242);

    // Same seed -> byte-for-byte identical preview and export
    expect(buf1).toEqual(buf2);

    let inkedSum = 0;
    let inkedCount = 0;
    for (let i = 3; i < buf1.length; i += 4) {
      if (i / 4 < 20 * w) {
        expect(buf1[i]).toBe(0); // transparent pixels stay 0
      } else if (buf1[i] > 0) {
        inkedSum += buf1[i] / 255;
        inkedCount++;
      }
    }
    const meanOpacity = inkedSum / inkedCount;
    expect(meanOpacity).toBeGreaterThan(0.89);
    expect(meanOpacity).toBeLessThan(0.96);
  });

  it('strips scripts, event handlers, and external links without touching the live DOM', () => {
    const beforeBodyHtml = document.body.innerHTML;
    const dirtySvg = buildMinimalStampSvg(
      '<script>window.__pwned = true;</script><rect onclick="alert(1)" href="https://evil.example/x" x="0" y="0" width="10" height="10"/>',
    );
    const { svgString } = renderStampSvgWithDate(dirtySvg, '27 NOV 2026');

    expect(svgString).not.toContain('<script');
    expect(svgString).not.toContain('onclick');
    expect(svgString).not.toContain('https://evil.example');
    expect(document.body.innerHTML).toBe(beforeBodyHtml);
  });

  it('rejects incomplete stamp contracts missing required glyphs or attributes', () => {
    const missingGlyph = buildMinimalStampSvg().replace('id="d-Z"', 'id="d-ZZ"');
    expect(() => inspectStampSvg(missingGlyph)).toThrow(/d-Z/);

    const missingDate = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 700 449"></svg>';
    expect(() => inspectStampSvg(missingDate)).toThrow(/id="date"/);
  });
});
