export type DocKind = 'pdf' | 'image';

export interface SavedStampRecord {
  id: 'active';
  name: string;
  svgText: string;
  viewBoxWidth: number;
  viewBoxHeight: number;
  widthMm: number;
  heightMm: number;
  updatedAt: number;
}

export interface PlacedStamp {
  id: string;
  /** 0-based page index (always 0 for single images) */
  pageIndex: number;
  /** Normalized horizontal center in [0, 1] relative to rendered page box */
  normCenterX: number;
  /** Normalized vertical center in [0, 1] relative to rendered page box */
  normCenterY: number;
  /** For PDF: width in mm. For Image: width percentage of image width. */
  sizeValue: number;
  /** ISO local date YYYY-MM-DD */
  dateIso: string;
  /** Formatted stamp text e.g. 27 NOV 2026 */
  dateLabel: string;
  /** Deterministic PRNG seed matching natural-ink rasterization across preview & export */
  seed: number;
  /** Rotation offset in degrees (0 when slight tilt off, ±1.5 deg when enabled) */
  tiltDeg: number;
}

export interface OpenedDocument {
  kind: DocKind;
  name: string;
  baseName: string;
  extension: string;
  mimeType: string;
}

export interface StampSettings {
  naturalInk: boolean;
  slightTilt: boolean;
  rememberPosition: boolean;
}
