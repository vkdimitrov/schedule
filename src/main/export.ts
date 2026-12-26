/** Excel (.xlsx) export of a monthly schedule. */
import ExcelJS from 'exceljs';
import { DOW_LONG, DOW_SHORT, MONTH_NAMES, fmtFull } from '../core/calendar.ts';
import { buildContext, emptySlots, onCallInUse, referencedDoctorIds } from '../core/context.ts';
import type { Ctx, DocCtx } from '../core/context.ts';
import { SLOT_CODE, SLOT_NAME, SLOT_NAME_LC, TYPE_ORDER, TYPE_SHORT, VACATION_CODE, slotTime } from '../core/labels.ts';
import type { Overtime } from '../core/overtime.ts';
import { monthBalances, overtimeOf, periodLabel } from '../core/overtime.ts';
import { computeStats } from '../core/stats.ts';
import type { Assignments, DoctorType, Slot } from '../core/types.ts';
import { ALL_SLOTS, VACATION_DAY_HOURS, isOnCall } from '../core/types.ts';
import type { ExportRequest } from '../shared/api.ts';

const COLOR = {
  border: 'FFC9D1DB',
  header: 'FFEFF2F6',
  restHeader: 'FFF3E3DD',
  rest: 'FFFAF4F1',
  vacation: 'FFE5E7EB',
  vacationText: 'FF4B5563',
  gap: 'FFFDE2E1',
  gapText: 'FFB42318',
  muted: 'FF6B7280',
  text: 'FF111827',
} as const;

const SLOT_FILL: Readonly<Record<Slot, string>> = {
  cab: 'FFD9F2E9',
  s1: 'FFDCEBFE',
  s1b: 'FFEEF5FF',
  s2: 'FFE9E3FF',
  day: 'FFFDEBC8',
  ocd: 'FFFFE4EC',
  night: 'FF27324A',
  ocn: 'FFF9C6D6',
};

const SLOT_TEXT: Readonly<Record<Slot, string>> = {
  cab: 'FF0B5D4B',
  s1: 'FF1E40AF',
  s1b: 'FF3B5FC4',
  s2: 'FF4C2A9E',
  day: 'FF8A4B08',
  ocd: 'FF9D174D',
  night: 'FFFFFFFF',
  ocn: 'FF831843',
};

/** The slots shown as columns and in the legend: on call only where it is used. */
function shownSlots(ctx: Ctx, a: Assignments): Slot[] {
  const onCall = onCallInUse(ctx, a);
  return ALL_SLOTS.filter((s) => onCall || !isOnCall(s));
}

function legendOf(slot: Slot): string {
  if (slot === 'ocd') return `${SLOT_CODE.ocd} – на разположение през деня, зад специализант (II смяна 14:00–20:00, дневно дежурство 08:00–20:00)`;
  if (slot === 'ocn') return `${SLOT_CODE.ocn} – на разположение през нощта, зад специализант (20:00–08:00)`;
  return `${SLOT_CODE[slot]} – ${SLOT_NAME_LC[slot]} (${slotTime(slot)})`;
}

const FONT = 'Calibri';

const thin = { style: 'thin' as const, color: { argb: COLOR.border } };
const BORDER = { top: thin, left: thin, bottom: thin, right: thin };

function fill(cell: ExcelJS.Cell, argb: string): void {
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb } };
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

/** Signed number format; "0.#" would leave a dangling decimal separator in Excel. */
function signedFormat(v: unknown): string {
  return typeof v === 'number' && !Number.isInteger(v) ? '+0.0;-0.0;0' : '+0;-0;0';
}

/** Doctors in display order: grouped by type, keeping the user's order inside a group. */
export function orderedDoctors(ctx: Ctx): DocCtx[] {
  return TYPE_ORDER.flatMap((type) => ctx.docs.filter((dc) => dc.doc.type === type));
}

export function exportTitle(year: number, month: number, clinicName?: string): string {
  const base = `График за месец ${MONTH_NAMES[month - 1].toLowerCase()} ${year} г.`;
  const name = clinicName?.trim();
  return name ? `${name} – ${base}` : base;
}

export function exportFileName(year: number, month: number): string {
  return `График-${year}-${String(month).padStart(2, '0')}.xlsx`;
}

/** The working days of the month and the norms they give (or that were set by hand), for the kinds of post in the team. */
export function normNote(ctx: Ctx): string {
  const has = (type: DoctorType): boolean => ctx.docs.some((dc) => dc.active && dc.doc.type === type);
  const fullTime = has('full') || has('cabinet') || has('resident');
  const parts: string[] = [];
  if (fullTime) parts.push(`пълен щат ${round1(ctx.norms.full)} ч.`);
  if (has('half')) parts.push(`половин щат ${round1(ctx.norms.half)} ч.`);
  if (has('cabinet') && ctx.norms.cabinet !== ctx.norms.full) parts.push(`кабинетен лекар ${round1(ctx.norms.cabinet)} ч.`);
  if (has('resident') && ctx.norms.resident !== ctx.norms.full) parts.push(`специализант ${round1(ctx.norms.resident)} ч.`);
  const norm = parts.length > 0 ? ` Норма: ${parts.join(', ')}; всеки работен ден в отпуск я намалява с ${VACATION_DAY_HOURS} ч.` : '';
  return `Работни дни в месеца: ${ctx.workdays}.${norm}`;
}

/** What the two overtime columns hold. */
export function overtimeNote(month: number): string {
  const period = periodLabel(month);
  return (
    `„Извънр. ${period}“: часове над (+) или под (−) нормата, натрупани в четиримесечието до този месец включително. ` +
    '„Извънр. година“: извънредните часове от началото на годината, всяко четиримесечие смятано отделно.'
  );
}

function slotsOf(a: Assignments, date: string, id: string, slots: readonly Slot[]): Slot[] {
  const day = a[date];
  return day ? slots.filter((s) => day[s] === id) : [];
}

/** Per active doctor: hours over the norm gathered in the four-month period and in the year. */
type OvertimeOf = ReadonlyMap<string, Overtime>;

function gridSheet(wb: ExcelJS.Workbook, ctx: Ctx, a: Assignments, title: string, overtime: OvertimeOf): void {
  const n = ctx.n;
  const firstDayCol = 4;
  const statCol = firstDayCol + n;
  const onCall = onCallInUse(ctx, a);
  // The two overtime headings break after the first word, not inside "I–IV".
  const statHeaders = ['Часове', 'Норма', 'Разлика', `Извънр.\n${periodLabel(ctx.month)}`, 'Извънр.\nгодина', 'Нощни', 'Почивни дни', ...(onCall ? ['На разпол.'] : [])];
  const lastCol = statCol + statHeaders.length - 1;

  const ws = wb.addWorksheet('График', {
    views: [{ state: 'frozen', xSplit: 3, ySplit: 4 }],
    pageSetup: {
      orientation: 'landscape',
      paperSize: 9,
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 },
    },
  });

  ws.getColumn(1).width = 4.5;
  ws.getColumn(2).width = 28;
  ws.getColumn(3).width = 13;
  for (let i = 0; i < n; i++) ws.getColumn(firstDayCol + i).width = 4.6;
  for (const [i, label] of statHeaders.entries()) ws.getColumn(statCol + i).width = Math.max(...label.split('\n').map((line) => line.length)) > 7 ? 9.5 : 8.5;

  ws.mergeCells(1, 1, 1, lastCol);
  const titleCell = ws.getCell(1, 1);
  titleCell.value = title;
  titleCell.font = { name: FONT, bold: true, size: 14, color: { argb: COLOR.text } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(1).height = 26;
  ws.getRow(2).height = 6;

  const head = (row: number, col: number, value: string | number, rest = false): ExcelJS.Cell => {
    const c = ws.getCell(row, col);
    c.value = value;
    c.font = { name: FONT, bold: true, size: 9, color: { argb: COLOR.text } };
    c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    c.border = BORDER;
    fill(c, rest ? COLOR.restHeader : COLOR.header);
    return c;
  };

  for (const [i, label] of ['№', 'Лекар', 'Щат'].entries()) {
    ws.mergeCells(3, i + 1, 4, i + 1);
    head(3, i + 1, label);
    ws.getCell(4, i + 1).border = BORDER;
  }
  for (const day of ctx.days) {
    head(3, firstDayCol + day.idx, day.dom, day.rest);
    const dow = head(4, firstDayCol + day.idx, DOW_SHORT[day.dow], day.rest);
    dow.font = { name: FONT, size: 8, color: { argb: day.rest ? COLOR.gapText : COLOR.muted } };
  }
  for (const [i, label] of statHeaders.entries()) {
    ws.mergeCells(3, statCol + i, 4, statCol + i);
    head(3, statCol + i, label);
    ws.getCell(4, statCol + i).border = BORDER;
  }
  ws.getRow(3).height = 16;
  ws.getRow(4).height = 14;

  const stats = computeStats(ctx, a);
  let row = 5;
  let index = 1;
  for (const dc of orderedDoctors(ctx)) {
    const id = dc.doc.id;
    const st = stats.perDoctor.get(id)!;
    const plain = (col: number, value: string | number, align: 'left' | 'center' | 'right' = 'center'): ExcelJS.Cell => {
      const c = ws.getCell(row, col);
      c.value = value;
      c.font = { name: FONT, size: 10, color: { argb: COLOR.text } };
      c.alignment = { horizontal: align, vertical: 'middle', indent: align === 'left' ? 1 : 0 };
      c.border = BORDER;
      return c;
    };
    plain(1, index++);
    plain(2, dc.doc.name || '(без име)', 'left');
    plain(3, TYPE_SHORT[dc.doc.type]).font = { name: FONT, size: 9, color: { argb: COLOR.muted } };

    for (const day of ctx.days) {
      const c = ws.getCell(row, firstDayCol + day.idx);
      c.border = BORDER;
      c.alignment = { horizontal: 'center', vertical: 'middle', shrinkToFit: true };
      const mine = slotsOf(a, day.date, id, day.slots);
      if (mine.length > 0) {
        c.value = mine.map((s) => SLOT_CODE[s]).join('+');
        c.font = { name: FONT, bold: true, size: 9, color: { argb: SLOT_TEXT[mine[0]] } };
        fill(c, SLOT_FILL[mine[0]]);
      } else if (dc.vac[day.idx]) {
        c.value = VACATION_CODE;
        c.font = { name: FONT, size: 9, color: { argb: COLOR.vacationText } };
        fill(c, COLOR.vacation);
      } else if (day.rest) {
        fill(c, COLOR.rest);
      }
    }

    plain(statCol, st.hours);
    // Archived doctors keep their past shifts but have no norm any more.
    plain(statCol + 1, dc.active ? round1(st.norm) : '–');
    const diff = plain(statCol + 2, dc.active ? round1(st.diff) : '–');
    diff.numFmt = signedFormat(diff.value);
    const extra = overtime.get(id);
    const period = plain(statCol + 3, extra ? round1(extra.period) : '–');
    period.numFmt = signedFormat(period.value);
    plain(statCol + 4, extra ? round1(extra.year) : '–');
    plain(statCol + 5, st.nights);
    plain(statCol + 6, st.restDuties);
    if (onCall) plain(statCol + 7, st.onCalls);
    ws.getRow(row).height = 18;
    row++;
  }

  // Slots that have to be filled and that nobody holds.
  const gapsPerDay = ctx.days.map((day) => emptySlots(ctx, day, a[day.date]));
  if (gapsPerDay.some((g) => g.length > 0)) {
    ws.mergeCells(row, 1, row, 3);
    const label = ws.getCell(row, 1);
    label.value = 'Незапълнени';
    label.font = { name: FONT, bold: true, size: 10, color: { argb: COLOR.gapText } };
    label.alignment = { horizontal: 'left', vertical: 'middle' };
    label.border = BORDER;
    for (const day of ctx.days) {
      const c = ws.getCell(row, firstDayCol + day.idx);
      c.border = BORDER;
      c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      const gaps = gapsPerDay[day.idx];
      if (gaps.length > 0) {
        c.value = gaps.map((s) => SLOT_CODE[s]).join('\n');
        c.font = { name: FONT, bold: true, size: 8, color: { argb: COLOR.gapText } };
        fill(c, COLOR.gap);
      }
    }
    ws.getRow(row).height = 14 * Math.max(1, ...gapsPerDay.map((g) => g.length));
    row++;
  }

  row++;
  const legend = [...shownSlots(ctx, a).map(legendOf), `${VACATION_CODE} – отпуск`];
  ws.mergeCells(row, 1, row, lastCol);
  const lg = ws.getCell(row, 1);
  lg.value = `Легенда:  ${legend.join('   ·   ')}`;
  lg.font = { name: FONT, size: 9, color: { argb: COLOR.muted } };
  lg.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
  // The legend is one merged line; give it a second one when it is long.
  if (legend.length > 7) ws.getRow(row).height = 26;
  row++;
  ws.mergeCells(row, 1, row, lastCol);
  const note = ws.getCell(row, 1);
  note.value = `Изготвен на ${fmtFull(Math.floor(Date.now() / 86_400_000))}. ${normNote(ctx)}`;
  note.font = { name: FONT, size: 9, color: { argb: COLOR.muted } };
  row++;
  ws.mergeCells(row, 1, row, lastCol);
  const extraNote = ws.getCell(row, 1);
  extraNote.value = overtimeNote(ctx.month);
  extraNote.font = { name: FONT, size: 9, color: { argb: COLOR.muted } };
}

function daySheet(wb: ExcelJS.Workbook, ctx: Ctx, a: Assignments): void {
  const slots = shownSlots(ctx, a);
  const ws = wb.addWorksheet('По дни', {
    views: [{ state: 'frozen', ySplit: 1 }],
    pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  const headers = ['Дата', 'Ден', ...slots.map((s) => `${SLOT_NAME[s]}\n${slotTime(s)}`)];
  const widths = [12, 13, ...slots.map(() => 22)];
  widths.forEach((w, i) => (ws.getColumn(i + 1).width = w));

  headers.forEach((h, i) => {
    const c = ws.getCell(1, i + 1);
    c.value = h;
    c.font = { name: FONT, bold: true, size: 10 };
    c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    c.border = BORDER;
    fill(c, COLOR.header);
  });
  ws.getRow(1).height = 30;

  for (const day of ctx.days) {
    const r = day.idx + 2;
    const base = (col: number, value: string): ExcelJS.Cell => {
      const c = ws.getCell(r, col);
      c.value = value;
      c.font = { name: FONT, size: 10 };
      c.alignment = { horizontal: col <= 2 ? 'center' : 'left', vertical: 'middle', indent: col <= 2 ? 0 : 1 };
      c.border = BORDER;
      if (day.rest) fill(c, COLOR.rest);
      return c;
    };
    base(1, fmtFull(day.num));
    const dow = base(2, DOW_LONG[day.dow]);
    if (day.holidayName) dow.note = day.holidayName;
    const empty = emptySlots(ctx, day, a[day.date]);
    slots.forEach((slot, i) => {
      const exists = day.slots.includes(slot);
      const id = a[day.date]?.[slot];
      const c = base(3 + i, exists ? (id ? (ctx.byId.get(id)?.doc.name ?? '(изтрит лекар)') : '') : '—');
      if (!exists) {
        c.alignment = { horizontal: 'center', vertical: 'middle' };
        c.font = { name: FONT, size: 10, color: { argb: 'FFB6BDC8' } };
      } else if (empty.includes(slot)) {
        // A second doctor on the first shift, or on call behind nobody, may stay blank.
        fill(c, COLOR.gap);
      }
    });
  }
}

function hoursSheet(wb: ExcelJS.Workbook, ctx: Ctx, a: Assignments, overtime: OvertimeOf): void {
  const ws = wb.addWorksheet('Часове', {
    views: [{ state: 'frozen', ySplit: 1 }],
    pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  const onCall = onCallInUse(ctx, a);
  const periodHeader = `Извънредни\n${periodLabel(ctx.month)}`;
  const headers = [
    'Лекар', 'Щат', 'Кабинет', 'I смяна', 'I смяна – втори лекар', 'II смяна', 'Дневни дежурства', 'Нощни дежурства',
    ...(onCall ? ['На разположение'] : []),
    'Общо часове', 'Норма', 'Разлика', periodHeader, 'Извънредни от началото на годината', 'Работни дни в отпуск',
  ];
  const widths = headers.map((h, i) => (i === 0 ? 28 : i === 1 ? 14 : h.length > 20 ? 16 : h.length > 9 ? 13 : 10));
  const diffCol = headers.indexOf('Разлика');
  const periodCol = headers.indexOf(periodHeader);
  widths.forEach((w, i) => (ws.getColumn(i + 1).width = w));
  headers.forEach((h, i) => {
    const c = ws.getCell(1, i + 1);
    c.value = h;
    c.font = { name: FONT, bold: true, size: 10 };
    c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    c.border = BORDER;
    fill(c, COLOR.header);
  });
  ws.getRow(1).height = 44;

  const stats = computeStats(ctx, a);
  let r = 2;
  for (const dc of orderedDoctors(ctx)) {
    const st = stats.perDoctor.get(dc.doc.id)!;
    const extra = overtime.get(dc.doc.id);
    const values: Array<string | number> = [
      dc.doc.name || '(без име)',
      TYPE_SHORT[dc.doc.type],
      st.counts.cab,
      st.counts.s1,
      st.counts.s1b,
      st.counts.s2,
      st.counts.day,
      st.counts.night,
      ...(onCall ? [st.onCalls] : []),
      st.hours,
      dc.active ? round1(st.norm) : '–',
      dc.active ? round1(st.diff) : '–',
      extra ? round1(extra.period) : '–',
      extra ? round1(extra.year) : '–',
      st.vacWorkdays,
    ];
    values.forEach((v, i) => {
      const c = ws.getCell(r, i + 1);
      c.value = v;
      c.font = { name: FONT, size: 10 };
      c.alignment = { horizontal: i === 0 ? 'left' : 'center', vertical: 'middle', indent: i === 0 ? 1 : 0 };
      c.border = BORDER;
      if (i === diffCol || i === periodCol) c.numFmt = signedFormat(v);
    });
    r++;
  }
}

export async function buildWorkbook(req: ExportRequest): Promise<Buffer> {
  const ctx = buildContext(req.input, referencedDoctorIds(req.assignments));
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Клиничен график';
  wb.created = new Date();
  const balances = monthBalances(ctx, req.assignments);
  const overtime = new Map(ctx.docs.filter((dc) => dc.active).map((dc) => [dc.doc.id, overtimeOf(req.overtimeBefore?.[dc.doc.id], balances.get(dc.doc.id))] as const));
  gridSheet(wb, ctx, req.assignments, exportTitle(ctx.year, ctx.month, req.title), overtime);
  daySheet(wb, ctx, req.assignments);
  hoursSheet(wb, ctx, req.assignments, overtime);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
