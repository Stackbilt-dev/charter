/**
 * ADF AST Core — canonical document structure types.
 */

export interface AdfDocument {
  version: '0.1';
  sections: AdfSection[];
}

export interface AdfSection {
  key: string;
  decoration: string | null;
  content: AdfContent;
  weight?: 'load-bearing' | 'advisory';
  /**
   * Text after the header's colon when the body is a list, map or metric
   * (`IMPORTANT: run the suite` over `  - item`). Kept so a rewrite does not
   * drop it; not part of the content, so consumers that read the items as
   * module names or routing entries never see it (#448).
   */
  inline?: string;
}

export type AdfContent =
  | { type: 'text'; value: string }
  | { type: 'list'; items: string[] }
  | { type: 'map'; entries: AdfMapEntry[] }
  | { type: 'metric'; entries: AdfMetricEntry[] };

export interface AdfMapEntry {
  key: string;
  value: string;
}

export interface AdfMetricEntry {
  key: string;
  value: number;
  ceiling: number;
  unit: string;
}
