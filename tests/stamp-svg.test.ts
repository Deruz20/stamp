import { describe, expect, it } from 'vitest';
import { inspectStampSvg, renderStampSvgWithDate, RASTER_WIDTH_PX } from '../src/lib/stamp-svg';
import sampleSvg from '../samples/sample.stamp.svg?raw';

function buildMinimalStampSvg(extraInside = ''): string {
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
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 700 460">
  <defs>${glyphs.join('')}</defs>
  ${extraInside}
  <g id="date" data-cx="350" data-y="230" data-size="50" data-space="0.25" data-color="#cc2222"></g>
</svg>`;
}

describe('stamp SVG contract and date rendering', () => {
  it('validates the bundled sample.stamp.svg cleanly', () => {
    const parsed = inspectStampSvg(sampleSvg);
    expect(parsed.viewBoxWidth).toBe(700);
    expect(parsed.viewBoxHeight).toBe(460);
    expect(parsed.glyphAdvances.size).toBe(36);
    expect(parsed.dateSlot.color).toMatch(/^#/);
  });

  it('places centered date glyphs with exact advances, transform, fill, and 1400px output size', () => {
    const svg = buildMinimalStampSvg();
    const { svgString, width, height } = renderStampSvgWithDate(svg, '27 NOV 2026');

    expect(width).toBe(RASTER_WIDTH_PX);
    expect(height).toBe(Math.round((1400 * 460) / 700)); // 920

    const doc = new DOMParser().parseFromString(svgString, 'image/svg+xml');
    const root = doc.documentElement;
    expect(root.getAttribute('width')).toBe('1400');
    expect(root.getAttribute('height')).toBe('920');

    const dateGroup = doc.getElementById('date');
    expect(dateGroup).not.toBeNull();
    expect(dateGroup!.getAttribute('fill')).toBe('#cc2222');

    const uses = Array.from(dateGroup!.children);
    // "27 NOV 2026" -> 11 chars, 2 spaces -> 9 <use> nodes
    expect(uses).toHaveLength(9);

    // Advances:
    // '2'(0.5) '7'(0.5) ' '(0.25) 'N'(0.6) 'O'(0.6) 'V'(0.6) ' '(0.25) '2'(0.5) '0'(0.5) '2'(0.5) '6'(0.5)
    // totalAdvance = 0.5*2 + 0.25*2 + 0.6*3 + 0.5*4 = 1.0 + 0.5 + 1.8 + 2.0 = 5.3
    // startX = 350 - (5.3 * 50) / 2 = 350 - 132.5 = 217.5
    const expectedHrefs = ['#d-2', '#d-7', '#d-N', '#d-O', '#d-V', '#d-2', '#d-0', '#d-2', '#d-6'];
    const expectedXs = [
      217.5, // '2'
      242.5, // '7' (+25)
      280.0, // 'N' (+25 + space 12.5)
      310.0, // 'O' (+30)
      340.0, // 'V' (+30)
      382.5, // '2' (+30 + space 12.5)
      407.5, // '0' (+25)
      432.5, // '2' (+25)
      457.5, // '6' (+25)
    ];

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

    const missingDate = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 700 460"></svg>';
    expect(() => inspectStampSvg(missingDate)).toThrow(/id="date"/);
  });
});
