import { Injectable } from '@nestjs/common';
import { ContextIdFactory, ModuleRef } from '@nestjs/core';
import { ReportApplication, ReportKind } from './reportKinds';
import type { ResolvedPeriod } from './period';
import { tableToHtml } from './emailBody';

export interface RenderRequest {
  kind: ReportKind;
  options: Record<string, unknown>;
  period: ResolvedPeriod;
  pdf: boolean;
  xlsx: boolean;
  bodyTable: boolean;
  /** File name stem, e.g. the saved report name. */
  fileStem: string;
}

export interface RenderedReport {
  attachments: { filename: string; content: Buffer }[];
  tableHtml?: string;
  bytes: number;
}

/** A safe file name stem: letters, digits, spaces, dashes; at most 80 characters. */
export const fileStem = (name: string, date: string) =>
  `${
    String(name)
      .replace(/[^A-Za-z0-9 _-]+/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80) || 'Report'
  } ${date}`;

/**
 * Evenbooks M7.4e: renders a report kind through the engine's own export services (the same XLSX and PDF
 * the report screen downloads), so attachment totals equal the live report.
 */
@Injectable()
export class ReportRenderer {
  constructor(private readonly moduleRef: ModuleRef) {}

  async application(kind: ReportKind): Promise<ReportApplication> {
    return this.moduleRef.resolve(kind.application, ContextIdFactory.create(), {
      strict: false,
    });
  }

  async render(req: RenderRequest): Promise<RenderedReport> {
    const app = await this.application(req.kind);
    const query = req.kind.buildQuery(req.options, req.period);
    const attachments: RenderedReport['attachments'] = [];
    if (req.pdf) {
      attachments.push({
        filename: `${req.fileStem}.pdf`,
        content: Buffer.from(await app.pdf({ ...query })),
      });
    }
    if (req.xlsx) {
      attachments.push({
        filename: `${req.fileStem}.xlsx`,
        content: Buffer.from(await app.xlsx({ ...query })),
      });
    }
    let tableHtml: string | undefined;
    if (req.bodyTable) {
      const res = await app.table({ ...query });
      tableHtml = tableToHtml(res?.table ?? res);
    }
    const bytes =
      attachments.reduce((n, a) => n + a.content.length, 0) +
      Buffer.byteLength(tableHtml ?? '', 'utf8');
    return { attachments, tableHtml, bytes };
  }
}
