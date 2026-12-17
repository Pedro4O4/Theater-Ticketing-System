// Row naming and horizontal-corridor bookkeeping for the theater designer.
//
// Row labels are stored front-to-back (index 0 is closest to the stage). Horizontal
// corridor keys (`main-h-3`) are stored by *display* index: the corridor sits after
// the row drawn at that index, and -1 means before the first drawn row. When the
// stage is at the bottom, rows are drawn in reverse.

export type TheaterSection = 'main' | 'balcony';

interface FloorRows {
    rows: number;
    rowLabels?: string[];
}

export const rowLabelPrefix = (section: TheaterSection) => (section === 'balcony' ? 'BALC-' : '');

// Same naming as the backend: A..Z, then R27, R28, ...
export const generateRowLabel = (index: number, prefix = '') =>
    prefix + (index < 26 ? String.fromCharCode(65 + index) : `R${index + 1}`);

export const generateRowLabels = (count: number, prefix = '') =>
    Array.from({ length: Math.max(0, count) }, (_, index) => generateRowLabel(index, prefix));

/** Keeps the existing names in place and appends or drops names at the back. */
export const resizeRowLabels = (labels: string[], count: number, prefix = '') => {
    const next = labels.slice(0, Math.max(0, count));
    const used = new Set(next);
    for (let index = next.length; next.length < count; index++) {
        const candidate = generateRowLabel(index, prefix);
        if (used.has(candidate)) continue;
        used.add(candidate);
        next.push(candidate);
    }
    return next;
};

/** Saved names always win; names are generated only for rows that have none. */
export const effectiveRowLabels = (floor: FloorRows, prefix = '') => {
    const saved = floor.rowLabels?.length ? floor.rowLabels.map(String) : [];
    return saved.length < floor.rows ? resizeRowLabels(saved, floor.rows, prefix) : saved.slice(0, floor.rows);
};

const remapSectionCorridors = (
    corridors: Record<string, number>,
    section: TheaterSection,
    remap: (index: number) => number,
) => {
    const next: Record<string, number> = {};
    const pattern = new RegExp(`^${section}-h-(-?\\d+)$`);
    for (const [key, count] of Object.entries(corridors)) {
        const match = pattern.exec(key);
        const target = match ? `${section}-h-${remap(Number(match[1]))}` : key;
        next[target] = (next[target] || 0) + count;
    }
    return next;
};

/** Re-keys corridors so they stay between the same two physical rows after the stage flips. */
export const flipHCorridors = (
    corridors: Record<string, number>,
    section: TheaterSection,
    rowCount: number,
) => {
    if (rowCount <= 0) return { ...corridors };
    return remapSectionCorridors(corridors, section, (index) =>
        index < -1 || index > rowCount - 1 ? index : rowCount - 2 - index,
    );
};

/** Re-keys corridors after rows are added or removed at the back of a section. */
export const resizeHCorridors = (
    corridors: Record<string, number>,
    section: TheaterSection,
    oldCount: number,
    newCount: number,
    stageAtBottom: boolean,
) => {
    if (oldCount === newCount || oldCount <= 0 || newCount <= 0) return { ...corridors };
    return remapSectionCorridors(corridors, section, (index) => {
        if (stageAtBottom) {
            // The back of the section is drawn first.
            return index === -1 ? -1 : Math.max(-1, index + newCount - oldCount);
        }
        return index === oldCount - 1 ? newCount - 1 : Math.min(index, newCount - 1);
    });
};
