export type DocKind = 'pdf' | 'image';

export interface SavedStampRecord {
  id: 'active';
  name: string;
  svgText: string;
  viewBoxWidth: number;
  viewBoxHeight: number;
  updatedAt: number;
}

export interface PlacedStamp {
  id: string;
  /** 0-based page index (always 0 for single images) */
  pageIndex: number;
  /** Normalized horizontal center-or-left? Center coordinates in [0, 1] relative to rendered page box */
  normCenterX: number;
  /** Normalized vertical center in [0, 1] relative to rendered page box */
  normCenterY: number;
  /** For PDF: width in mm (25..70, default 45). For Image: width percentage of image width (10..50, default 22). */
  sizeValue: number;
  /** ISO local date YYYY-MM-DD */
  dateIso: string;
  /** Formatted stamp text e.g. 27 NOV 2026 */
  dateLabel: string;
}

export interface OpenedDocument {
  kind: DocKind;
  name: string;
  baseName: string;
  extension: string;
  mimeType: string;
}
