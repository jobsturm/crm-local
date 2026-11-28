/**
 * Financial Routes
 *
 * GET  /api/financial/overview - Get financial overview
 */

import { Router, Request, Response, NextFunction } from 'express';
import type { StorageService } from '../services/storage.service.js';
import type {
  FinancialOverviewDto,
  FinancialOverviewResponseDto,
  QuarterlyBtwSummaryDto,
  MonthlyRevenueDto,
  VatBreakdownDto,
  AgingBucketDto,
  InvoiceStatusBreakdownDto,
  Quarter,
  DatePreset,
  DocumentDto,
  TimeSeriesRevenueDto,
  TimeGranularity,
} from '@crm-local/shared';
import { DEFAULT_SETTINGS, roundCurrency } from '@crm-local/shared';
import { badRequest } from '../middleware/error-handler.js';

interface OverviewQueryParams {
  year?: string;
  quarter?: Quarter;
  preset?: DatePreset;
  startDate?: string;
  endDate?: string;
}

const MONTH_NAMES_EN = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

function getQuarterFromMonth(month: number, fiscalYearStart: number): Quarter {
  const fiscalMonth = (month - fiscalYearStart + 12) % 12;
  if (fiscalMonth < 3) return 'Q1';
  if (fiscalMonth < 6) return 'Q2';
  if (fiscalMonth < 9) return 'Q3';
  return 'Q4';
}

function getCurrentQuarter(fiscalYearStart: number): Quarter {
  const now = new Date();
  return getQuarterFromMonth(now.getMonth() + 1, fiscalYearStart);
}

function endOfDay(date: Date): Date {
  const d = new Date(date);
  d.setHours(23, 59, 59, 999);
  return d;
}

function parseCustomEndDate(str: string): Date {
  // Date-only strings (YYYY-MM-DD) parse at midnight UTC; treat them as end of that local day
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    const [y, m, day] = str.split('-').map(Number);
    return new Date(y ?? 2000, (m ?? 1) - 1, day ?? 1, 23, 59, 59, 999);
  }
  return new Date(str);
}

function parseCustomStartDate(str: string): Date {
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    const [y, m, day] = str.split('-').map(Number);
    return new Date(y ?? 2000, (m ?? 1) - 1, day ?? 1, 0, 0, 0, 0);
  }
  return new Date(str);
}

function getQuarterDateRange(
  quarterIndex: number,
  year: number,
  fiscalYearStartMonth: number
): { startDate: Date; endDate: Date; label: string } {
  const startMonthZeroBased = fiscalYearStartMonth - 1 + quarterIndex * 3;
  const startDate = new Date(year, startMonthZeroBased, 1, 0, 0, 0, 0);
  const endDate = new Date(year, startMonthZeroBased + 3, 0, 23, 59, 59, 999);
  return {
    startDate,
    endDate,
    label: `Q${quarterIndex + 1} ${year}`,
  };
}

/**
 * Resolve date range from preset or custom dates
 */
function resolveDateRange(
  preset: DatePreset | undefined,
  year: number,
  fiscalYearStartMonth: number,
  startDateStr?: string,
  endDateStr?: string
): { startDate: Date; endDate: Date; label: string } {
  const now = new Date();

  switch (preset) {
    case 'Q1':
      return getQuarterDateRange(0, year, fiscalYearStartMonth);
    case 'Q2':
      return getQuarterDateRange(1, year, fiscalYearStartMonth);
    case 'Q3':
      return getQuarterDateRange(2, year, fiscalYearStartMonth);
    case 'Q4':
      return getQuarterDateRange(3, year, fiscalYearStartMonth);
    case 'thisYear':
      return {
        startDate: new Date(year, 0, 1, 0, 0, 0, 0),
        endDate: new Date(year, 11, 31, 23, 59, 59, 999),
        label: `${year}`,
      };
    case 'yearToDate':
      return {
        startDate: new Date(year, 0, 1, 0, 0, 0, 0),
        endDate: year === now.getFullYear() ? now : new Date(year, 11, 31, 23, 59, 59, 999),
        label: `YTD ${year}`,
      };
    case 'allTime':
      return {
        startDate: new Date(2000, 0, 1, 0, 0, 0, 0),
        endDate: now,
        label: 'All Time',
      };
    case 'custom':
      if (startDateStr && endDateStr) {
        const startDate = parseCustomStartDate(startDateStr);
        const endDate = parseCustomEndDate(endDateStr);
        if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
          throw badRequest('Invalid custom startDate or endDate');
        }
        if (startDate > endDate) {
          throw badRequest('startDate must be before or equal to endDate');
        }
        const maxRangeMs = 15 * 366 * 24 * 60 * 60 * 1000;
        if (endDate.getTime() - startDate.getTime() > maxRangeMs) {
          throw badRequest('Custom date range cannot exceed 15 years');
        }
        return {
          startDate,
          endDate,
          label: 'Custom Range',
        };
      }
      break;
    default:
      break;
  }

  const currentQuarter = getCurrentQuarter(fiscalYearStartMonth);
  const qIndex = parseInt(currentQuarter.charAt(1), 10) - 1;
  return getQuarterDateRange(qIndex, year, fiscalYearStartMonth);
}

export function createFinancialRoutes(storage: StorageService): Router {
  const router = Router();

  router.get(
    '/overview',
    async (
      req: Request<object, FinancialOverviewResponseDto, object, OverviewQueryParams>,
      res: Response<FinancialOverviewResponseDto>,
      next: NextFunction
    ): Promise<void> => {
      try {
        const db = storage.getDatabase();
        const fiscalYearStartMonth =
          (db.settings as { fiscalYearStartMonth?: number }).fiscalYearStartMonth ??
          DEFAULT_SETTINGS.fiscalYearStartMonth;

        const year = req.query.year ? parseInt(req.query.year, 10) : new Date().getFullYear();
        if (Number.isNaN(year) || year < 1970 || year > 2100) {
          next(badRequest('Invalid year parameter'));
          return;
        }
        const preset = req.query.preset;

        let dateRange: { startDate: Date; endDate: Date; label: string };
        if (preset) {
          dateRange = resolveDateRange(
            preset,
            year,
            fiscalYearStartMonth,
            req.query.startDate,
            req.query.endDate
          );
        } else if (req.query.quarter) {
          dateRange = resolveDateRange(req.query.quarter, year, fiscalYearStartMonth);
        } else {
          dateRange = resolveDateRange(
            getCurrentQuarter(fiscalYearStartMonth),
            year,
            fiscalYearStartMonth
          );
        }

        const allInvoices = await storage.listDocuments('invoice');

        if (preset === 'allTime' && allInvoices.length > 0) {
          const invoiceDates = allInvoices.map((inv) => new Date(inv.createdAt).getTime());
          const minDate = new Date(Math.min(...invoiceDates));
          const maxDate = new Date(Math.max(...invoiceDates));
          dateRange.startDate = new Date(minDate.getFullYear(), minDate.getMonth(), 1, 0, 0, 0, 0);
          const now = new Date();
          const latestEndDate = new Date(
            maxDate.getFullYear(),
            maxDate.getMonth() + 1,
            0,
            23,
            59,
            59,
            999
          );
          const currentEndDate = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
          dateRange.endDate = latestEndDate > currentEndDate ? latestEndDate : currentEndDate;
        }

        const filteredInvoices = allInvoices.filter((inv) => {
          const invDate = new Date(inv.createdAt);
          return invDate >= dateRange.startDate && invDate <= dateRange.endDate;
        });

        const yearInvoices = allInvoices.filter((inv) => {
          const invDate = new Date(inv.createdAt);
          return invDate.getFullYear() === year;
        });

        const quarterSummary = calculatePeriodSummary(
          filteredInvoices,
          dateRange.startDate,
          dateRange.endDate,
          dateRange.label
        );

        const monthlyRevenue = calculateMonthlyRevenue(yearInvoices, year);
        const ytdStats = calculateYTDStats(yearInvoices);
        const aging = calculateAging(allInvoices);
        const statusBreakdown = calculateStatusBreakdown(filteredInvoices);

        // Compare against same period one year prior
        const prevYearStart = new Date(dateRange.startDate);
        prevYearStart.setFullYear(prevYearStart.getFullYear() - 1);
        const prevYearEnd = new Date(dateRange.endDate);
        prevYearEnd.setFullYear(prevYearEnd.getFullYear() - 1);
        const prevPeriodInvoices = allInvoices.filter((inv) => {
          const invDate = new Date(inv.createdAt);
          return invDate >= prevYearStart && invDate <= prevYearEnd;
        });
        const previousYearComparison = calculatePreviousYearComparisonFromPeriod(
          quarterSummary,
          prevPeriodInvoices
        );

        const { granularity, data: timeSeriesRevenue } = calculateTimeSeriesRevenue(
          filteredInvoices,
          dateRange.startDate,
          dateRange.endDate
        );

        const overview: FinancialOverviewDto = {
          quarterSummary,
          monthlyRevenue,
          timeSeriesRevenue,
          timeSeriesGranularity: granularity,
          ytdRevenue: ytdStats.revenue,
          ytdVat: ytdStats.vat,
          ytdInvoiceCount: ytdStats.count,
          aging,
          statusBreakdown,
          previousYearComparison,
          fiscalYearStartMonth,
        };

        res.json({ overview });
      } catch (error) {
        next(error);
      }
    }
  );

  return router;
}

function calculatePeriodSummary(
  invoices: DocumentDto[],
  startDate: Date,
  endDate: Date,
  label: string
): QuarterlyBtwSummaryDto {
  let totalRevenue = 0;
  let totalVat = 0;
  let paidAmount = 0;
  let outstandingAmount = 0;
  let overdueAmount = 0;
  const vatByRate = new Map<number, { revenue: number; vat: number }>();

  const now = new Date();

  for (const inv of invoices) {
    if (inv.status === 'paid') {
      totalRevenue += inv.subtotal;
      totalVat += inv.taxAmount;
      paidAmount += inv.total;

      const rate = inv.taxRate;
      const existing = vatByRate.get(rate) ?? { revenue: 0, vat: 0 };
      existing.revenue = roundCurrency(existing.revenue + inv.subtotal);
      existing.vat = roundCurrency(existing.vat + inv.taxAmount);
      vatByRate.set(rate, existing);
    } else if (inv.status !== 'cancelled' && inv.status !== 'draft') {
      outstandingAmount += inv.total;
      const dueDate = new Date(inv.dueDate);
      if (dueDate < now || inv.status === 'overdue') {
        overdueAmount += inv.total;
      }
    }
  }

  const vatBreakdown: VatBreakdownDto[] = Array.from(vatByRate.entries())
    .map(([rate, data]) => ({
      rate,
      revenue: roundCurrency(data.revenue),
      vatAmount: roundCurrency(data.vat),
    }))
    .sort((a, b) => b.rate - a.rate);

  const quarter = (label.match(/Q[1-4]/)?.[0] as Quarter | undefined) ?? 'Q1';
  const year = startDate.getFullYear();

  return {
    quarter,
    year,
    startDate: startDate.toISOString(),
    endDate: endDate.toISOString(),
    totalRevenue: roundCurrency(totalRevenue),
    totalVat: roundCurrency(totalVat),
    vatBreakdown,
    invoiceCount: invoices.length,
    paidAmount: roundCurrency(paidAmount),
    outstandingAmount: roundCurrency(outstandingAmount),
    overdueAmount: roundCurrency(overdueAmount),
  };
}

function calculatePreviousYearComparisonFromPeriod(
  currentPeriod: QuarterlyBtwSummaryDto,
  previousPeriodInvoices: DocumentDto[]
): { revenue: number; percentageChange: number } | undefined {
  let prevRevenue = 0;
  for (const inv of previousPeriodInvoices) {
    if (inv.status === 'paid') {
      prevRevenue += inv.subtotal;
    }
  }
  prevRevenue = roundCurrency(prevRevenue);

  if (prevRevenue === 0) {
    return undefined;
  }

  const percentageChange = roundCurrency(
    ((currentPeriod.totalRevenue - prevRevenue) / prevRevenue) * 100
  );

  return {
    revenue: prevRevenue,
    percentageChange,
  };
}

function calculateMonthlyRevenue(invoices: DocumentDto[], year: number): MonthlyRevenueDto[] {
  const monthlyData: MonthlyRevenueDto[] = [];

  for (let month = 1; month <= 12; month++) {
    const monthInvoices = invoices.filter((inv) => {
      const invDate = new Date(inv.createdAt);
      return invDate.getMonth() + 1 === month && invDate.getFullYear() === year;
    });

    let revenue = 0;
    let vatAmount = 0;
    let paidAmount = 0;
    let outstandingAmount = 0;

    for (const inv of monthInvoices) {
      if (inv.status === 'paid') {
        revenue += inv.subtotal;
        vatAmount += inv.taxAmount;
        paidAmount += inv.total;
      } else if (inv.status !== 'cancelled' && inv.status !== 'draft') {
        outstandingAmount += inv.total;
      }
    }

    monthlyData.push({
      month,
      year,
      monthName: MONTH_NAMES_EN[month - 1] ?? `Month ${String(month)}`,
      revenue: roundCurrency(revenue),
      vatAmount: roundCurrency(vatAmount),
      invoiceCount: monthInvoices.length,
      paidAmount: roundCurrency(paidAmount),
      outstandingAmount: roundCurrency(outstandingAmount),
    });
  }

  return monthlyData;
}

function determineGranularity(startDate: Date, endDate: Date): TimeGranularity {
  const diffMs = endDate.getTime() - startDate.getTime();
  const diffDays = diffMs / (1000 * 60 * 60 * 24);
  const diffWeeks = diffDays / 7;
  const diffMonths = diffDays / 30;

  if (diffWeeks < 4) {
    return 'day';
  } else if (diffMonths < 4) {
    return 'week';
  } else {
    return 'month';
  }
}

function calculateTimeSeriesRevenue(
  invoices: DocumentDto[],
  startDate: Date,
  endDate: Date
): { granularity: TimeGranularity; data: TimeSeriesRevenueDto[] } {
  const granularity = determineGranularity(startDate, endDate);
  const data: TimeSeriesRevenueDto[] = [];

  const periods: { start: Date; end: Date; label: string }[] = [];
  let current = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate(), 0, 0, 0, 0);

  if (granularity === 'day') {
    while (current <= endDate) {
      const periodStart = new Date(current);
      const periodEnd = endOfDay(current);
      const label = periodStart.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      periods.push({ start: periodStart, end: periodEnd, label });
      current.setDate(current.getDate() + 1);
    }
  } else if (granularity === 'week') {
    const dayOfWeek = current.getDay();
    current.setDate(current.getDate() - dayOfWeek);

    let weekNum = 1;
    while (current <= endDate) {
      const periodStart = new Date(current);
      const periodEnd = new Date(current);
      periodEnd.setDate(periodEnd.getDate() + 6);
      periodEnd.setHours(23, 59, 59, 999);
      const label = `Week ${weekNum}`;
      periods.push({ start: periodStart, end: periodEnd, label });
      current.setDate(current.getDate() + 7);
      weekNum++;
    }
  } else {
    current = new Date(startDate.getFullYear(), startDate.getMonth(), 1, 0, 0, 0, 0);

    while (current <= endDate) {
      const periodStart = new Date(current);
      const periodEnd = new Date(current.getFullYear(), current.getMonth() + 1, 0, 23, 59, 59, 999);
      const label = periodStart.toLocaleDateString('en-US', { month: 'short' });
      periods.push({ start: periodStart, end: periodEnd, label });
      current.setMonth(current.getMonth() + 1);
    }
  }

  for (const period of periods) {
    const periodInvoices = invoices.filter((inv) => {
      const invDate = new Date(inv.createdAt);
      return invDate >= period.start && invDate <= period.end;
    });

    let revenue = 0;
    let vatAmount = 0;
    let paidAmount = 0;
    let outstandingAmount = 0;

    for (const inv of periodInvoices) {
      if (inv.status === 'paid') {
        revenue += inv.subtotal;
        vatAmount += inv.taxAmount;
        paidAmount += inv.total;
      } else if (inv.status !== 'cancelled' && inv.status !== 'draft') {
        outstandingAmount += inv.total;
      }
    }

    data.push({
      label: period.label,
      startDate: period.start.toISOString(),
      endDate: period.end.toISOString(),
      revenue: roundCurrency(revenue),
      vatAmount: roundCurrency(vatAmount),
      invoiceCount: periodInvoices.length,
      paidAmount: roundCurrency(paidAmount),
      outstandingAmount: roundCurrency(outstandingAmount),
    });
  }

  return { granularity, data };
}

function calculateYTDStats(invoices: DocumentDto[]): { revenue: number; vat: number; count: number } {
  let revenue = 0;
  let vat = 0;
  let count = 0;

  for (const inv of invoices) {
    if (inv.status === 'paid') {
      revenue += inv.subtotal;
      vat += inv.taxAmount;
      count++;
    }
  }

  return {
    revenue: roundCurrency(revenue),
    vat: roundCurrency(vat),
    count,
  };
}

function calculateAging(invoices: DocumentDto[]): AgingBucketDto[] {
  const now = new Date();
  const buckets: AgingBucketDto[] = [
    { label: '0-30 days', count: 0, amount: 0, invoiceIds: [] },
    { label: '31-60 days', count: 0, amount: 0, invoiceIds: [] },
    { label: '61-90 days', count: 0, amount: 0, invoiceIds: [] },
    { label: '90+ days', count: 0, amount: 0, invoiceIds: [] },
  ];

  const unpaidInvoices = invoices.filter(
    (inv) => inv.status !== 'paid' && inv.status !== 'cancelled' && inv.status !== 'draft'
  );

  for (const inv of unpaidInvoices) {
    const dueDate = new Date(inv.dueDate);
    const daysOverdue = Math.floor((now.getTime() - dueDate.getTime()) / (1000 * 60 * 60 * 24));

    // Only include invoices that are actually past due
    if (daysOverdue <= 0) {
      continue;
    }

    let bucketIndex: number;
    if (daysOverdue <= 30) {
      bucketIndex = 0;
    } else if (daysOverdue <= 60) {
      bucketIndex = 1;
    } else if (daysOverdue <= 90) {
      bucketIndex = 2;
    } else {
      bucketIndex = 3;
    }

    const bucket = buckets[bucketIndex];
    if (bucket) {
      bucket.count++;
      bucket.amount = roundCurrency(bucket.amount + inv.total);
      bucket.invoiceIds.push(inv.id);
    }
  }

  return buckets;
}

function calculateStatusBreakdown(invoices: DocumentDto[]): InvoiceStatusBreakdownDto[] {
  const statusMap = new Map<string, { count: number; amount: number }>();

  for (const inv of invoices) {
    const existing = statusMap.get(inv.status) ?? { count: 0, amount: 0 };
    existing.count++;
    existing.amount = roundCurrency(existing.amount + inv.total);
    statusMap.set(inv.status, existing);
  }

  return Array.from(statusMap.entries()).map(([status, data]) => ({
    status,
    count: data.count,
    amount: data.amount,
  }));
}
