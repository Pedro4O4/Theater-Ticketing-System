/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access */
type Section = 'main' | 'balcony';

export interface SeatRef {
  section?: string;
  row: string;
  seatNumber: number;
}

const prefixes: Record<Section, string> = { main: '', balcony: 'BALC-' };

/** Generated row names: A..Z, then R27, R28, ... */
export function generatedRowLabel(index: number, prefix = ''): string {
  return (
    prefix + (index < 26 ? String.fromCharCode(65 + index) : `R${index + 1}`)
  );
}

export function generateRowLabels(count: number, prefix = ''): string[] {
  return Array.from({ length: Math.max(0, count) }, (_, index) =>
    generatedRowLabel(index, prefix),
  );
}

/**
 * Returns exactly `rows` labels: existing names are kept in order, extras are
 * dropped, and missing ones get the first generated name that is not in use.
 */
export function reconcileRowLabels(
  labels: unknown,
  rows: number,
  section: Section,
): string[] {
  const count = Math.max(0, Number(rows) || 0);
  const result = (Array.isArray(labels) ? labels : [])
    .slice(0, count)
    .map(String);
  const used = new Set(result);
  while (result.length < count) {
    let index = result.length;
    while (used.has(generatedRowLabel(index, prefixes[section]))) index++;
    const label = generatedRowLabel(index, prefixes[section]);
    used.add(label);
    result.push(label);
  }
  return result;
}

export function seatKey(seat: SeatRef): string {
  return `${seat.section || 'main'}-${seat.row}-${Number(seat.seatNumber)}`;
}

/** True when the seat exists in the theater and is neither removed, disabled nor inactive. */
export function isSellableSeat(theater: any, seat: SeatRef): boolean {
  const layout = theater?.layout;
  if (!layout) return false;
  const section = seat.section || 'main';
  if (section !== 'main' && section !== 'balcony') return false;
  if (section === 'balcony' && !layout.hasBalcony) return false;
  const floor = section === 'balcony' ? layout.balcony : layout.mainFloor;
  if (!floor) return false;

  const stored = Array.isArray(floor.rowLabels)
    ? floor.rowLabels.map(String).slice(0, Number(floor.rows) || 0)
    : [];
  const labels = stored.length
    ? stored
    : generateRowLabels(Number(floor.rows) || 0, prefixes[section]);
  if (!labels.includes(String(seat.row))) return false;

  const seatNumber = Number(seat.seatNumber);
  if (
    !Number.isInteger(seatNumber) ||
    seatNumber < 1 ||
    seatNumber > Number(floor.seatsPerRow || 0)
  ) {
    return false;
  }

  const key = seatKey(seat);
  if (layout.removedSeats?.includes(key) || layout.disabledSeats?.includes(key))
    return false;

  const config = (theater.seatConfig || []).find(
    (entry: any) =>
      String(entry.row) === String(seat.row) &&
      Number(entry.seatNumber) === seatNumber &&
      (entry.section || 'main') === section,
  );
  return config?.isActive !== false;
}
