import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/auth/AuthContext', () => ({
    useAuth: () => ({ user: { _id: 'admin-1', role: 'System Admin' } }),
}));

import TheaterDesigner from './TheaterDesigner';
import {
    effectiveRowLabels, flipHCorridors, generateRowLabels, resizeHCorridors, resizeRowLabels,
} from './theaterGeometry';

describe('row labels', () => {
    it('names rows A..Z and then R27, R28 like the backend', () => {
        const labels = generateRowLabels(28);
        expect(labels.slice(0, 3)).toEqual(['A', 'B', 'C']);
        expect(labels.slice(25)).toEqual(['Z', 'R27', 'R28']);
        expect(generateRowLabels(27, 'BALC-')[26]).toBe('BALC-R27');
    });

    it('keeps existing names when rows are added or removed', () => {
        expect(resizeRowLabels(['VIP', 'Front'], 4)).toEqual(['VIP', 'Front', 'C', 'D']);
        expect(resizeRowLabels(['VIP', 'Front', 'Back'], 2)).toEqual(['VIP', 'Front']);
        expect(resizeRowLabels(['C', 'B'], 3)).toEqual(['C', 'B', 'D']);
    });

    it('prefers saved names and generates only the missing ones', () => {
        expect(effectiveRowLabels({ rows: 2, rowLabels: ['X', 'Y'] })).toEqual(['X', 'Y']);
        expect(effectiveRowLabels({ rows: 3, rowLabels: ['X', 'Y'] })).toEqual(['X', 'Y', 'C']);
        expect(effectiveRowLabels({ rows: 2, rowLabels: [] }, 'BALC-')).toEqual(['BALC-A', 'BALC-B']);
    });
});

describe('horizontal corridors', () => {
    it('stay between the same physical rows when the display order is reversed', () => {
        // Five rows: after display row 1 (between B and C) becomes after display row 2.
        expect(flipHCorridors({ 'main-h-1': 2 }, 'main', 5)).toEqual({ 'main-h-2': 2 });
        expect(flipHCorridors({ 'main-h--1': 1 }, 'main', 5)).toEqual({ 'main-h-4': 1 });
        expect(flipHCorridors({ 'main-h-4': 1 }, 'main', 5)).toEqual({ 'main-h--1': 1 });
        expect(flipHCorridors({ 'balcony-h-0': 1 }, 'main', 5)).toEqual({ 'balcony-h-0': 1 });
    });

    it('flip back to the stored keys', () => {
        const stored = { 'main-h--1': 1, 'main-h-0': 2, 'main-h-3': 1 };
        expect(flipHCorridors(flipHCorridors(stored, 'main', 6), 'main', 6)).toEqual(stored);
    });

    it('follow their rows when a row is added at the back', () => {
        expect(resizeHCorridors({ 'main-h-1': 1, 'main-h-4': 1 }, 'main', 5, 6, false))
            .toEqual({ 'main-h-1': 1, 'main-h-5': 1 });
        expect(resizeHCorridors({ 'main-h-1': 1, 'main-h--1': 1 }, 'main', 5, 6, true))
            .toEqual({ 'main-h-2': 1, 'main-h--1': 1 });
    });
});

const layout = {
    stage: { position: 'top' as const, width: 80, height: 15 },
    mainFloor: { rows: 3, seatsPerRow: 4, aislePositions: [], rowLabels: ['Front', 'Middle', 'Back'] },
    hasBalcony: false,
    balcony: { rows: 0, seatsPerRow: 0, aislePositions: [], rowLabels: [] },
    hCorridors: { 'main-h-0': 1 },
    labels: [{ id: 7, text: 'SOUND', position: { x: 10, y: 20 }, isPixelBased: true }],
};

describe('TheaterDesigner', () => {
    beforeAll(() => {
        if (typeof window.PointerEvent === 'undefined') {
            class TestPointerEvent extends MouseEvent {
                pointerId: number;
                isPrimary: boolean;
                pointerType: string;
                constructor(type: string, init: PointerEventInit = {}) {
                    super(type, init);
                    this.pointerId = init.pointerId ?? 1;
                    this.isPrimary = init.isPrimary ?? true;
                    this.pointerType = init.pointerType ?? 'touch';
                }
            }
            window.PointerEvent = TestPointerEvent as unknown as typeof PointerEvent;
        }
    });

    it('draws the seat map left to right even on a right-to-left page', () => {
        document.documentElement.dir = 'rtl';
        const { container } = render(<TheaterDesigner initialLayout={layout} isPreviewMode />);
        expect(container.querySelector('.td-canvas')?.closest('[dir]')).toHaveAttribute('dir', 'ltr');
        expect(container.querySelector('.designer-legend')?.closest('[dir]')).toHaveAttribute('dir', 'rtl');
        document.documentElement.removeAttribute('dir');
    });

    it('offers zoom controls in preview mode', () => {
        render(<TheaterDesigner initialLayout={layout} isPreviewMode />);
        expect(screen.getByRole('button', { name: 'Zoom in' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Zoom out' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Fit to view' })).toBeInTheDocument();
    });

    it('saves row names for added rows while keeping the existing ones', () => {
        const onSave = vi.fn();
        const { container } = render(<TheaterDesigner initialLayout={layout} onSave={onSave} />);
        fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
        const rowButtons = container.querySelectorAll('.settings-group .number-input')[0].querySelectorAll('button');
        fireEvent.click(rowButtons[1]);
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));

        const saved = onSave.mock.calls[0][0];
        expect(saved.layout.mainFloor.rows).toBe(4);
        expect(saved.layout.mainFloor.rowLabels).toEqual(['Front', 'Middle', 'Back', 'D']);
        expect(saved.seatConfig.filter((seat: { row: string }) => seat.row === 'D')).toHaveLength(4);
        expect(saved.seatConfig.every((seat: object) => !('seatLabel' in seat))).toBe(true);
    });

    it('re-keys horizontal corridors when the stage is flipped', () => {
        const onSave = vi.fn();
        render(<TheaterDesigner initialLayout={layout} onSave={onSave} />);
        fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
        fireEvent.change(screen.getByRole('combobox'), { target: { value: 'bottom' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));

        expect(onSave.mock.calls[0][0].hCorridors).toEqual({ 'main-h-1': 1 });
    });

    it('leaves a saved bottom-stage theater exactly as stored', () => {
        const onSave = vi.fn();
        render(<TheaterDesigner initialLayout={{ ...layout, stage: { ...layout.stage, position: 'bottom' } }} onSave={onSave} />);
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));

        expect(onSave.mock.calls[0][0].hCorridors).toEqual({ 'main-h-0': 1 });
        expect(onSave.mock.calls[0][0].layout.mainFloor.rowLabels).toEqual(['Front', 'Middle', 'Back']);
    });

    it('moves a label with pointer events and stores unscaled canvas pixels', () => {
        const onSave = vi.fn();
        const { container } = render(<TheaterDesigner initialLayout={layout} onSave={onSave} />);
        const canvas = container.querySelector<HTMLElement>('.td-canvas')!;
        Object.defineProperty(canvas, 'offsetWidth', { configurable: true, value: 800 });
        canvas.getBoundingClientRect = () => ({
            left: 100, top: 50, width: 400, height: 300, right: 500, bottom: 350, x: 100, y: 50,
            toJSON: () => ({}),
        });

        fireEvent.click(screen.getByTitle('Add labels (Entry, Sound, Lights, etc.)'));
        const label = screen.getByText('SOUND').closest('.theater-label')!;
        act(() => {
            label.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 5, isPrimary: true, button: 0 }));
        });
        act(() => {
            window.dispatchEvent(new window.PointerEvent('pointermove', { pointerId: 5, clientX: 350, clientY: 150 }));
        });
        act(() => {
            window.dispatchEvent(new window.PointerEvent('pointerup', { pointerId: 5 }));
        });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));

        // The canvas is drawn at 50%: (350 - 100) / 0.5 = 500px, which is 100px right of its center.
        expect(onSave.mock.calls[0][0].labels[0].position).toEqual({ x: 100, y: 200 });
    });

    it('does not let a taken seat be painted', () => {
        const onSeatClick = vi.fn();
        const { container } = render(
            <TheaterDesigner
                initialLayout={layout}
                isPreviewMode
                isCategoryMode
                onSeatClick={onSeatClick}
                unavailableSeatKeys={new Set(['main-Front-2'])}
            />,
        );
        const taken = container.querySelectorAll('.seat.taken');
        expect(taken).toHaveLength(1);
        fireEvent.click(taken[0]);
        expect(onSeatClick).not.toHaveBeenCalled();
    });
});
