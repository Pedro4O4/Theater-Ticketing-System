// Fields that send an approved event back to the admin when a non-admin changes them.
export type ReapprovalField =
    | 'title' | 'description' | 'date' | 'startTime' | 'location'
    | 'ticketPrice' | 'seatPricing' | 'theater';

export const REAPPROVAL_FIELD_LABELS: Record<ReapprovalField, string> = {
    title: 'title',
    description: 'description',
    date: 'date',
    startTime: 'start time',
    location: 'location',
    ticketPrice: 'ticket price',
    seatPricing: 'seat prices',
    theater: 'theater',
};

export interface ReapprovalValues {
    title: string;
    description: string;
    date: string;
    startTime: string;
    location: string;
    ticketPrice: number;
    hasTheaterSeating: boolean;
    theaterId: string;
    seatPricing: Record<string, number>;
}

const PRICED_TYPES = ['standard', 'vip', 'premium', 'wheelchair'];

export const getChangedReapprovalFields = (
    initial: ReapprovalValues,
    current: ReapprovalValues,
): ReapprovalField[] => {
    const changed: ReapprovalField[] = [];

    (['title', 'description', 'date', 'startTime', 'location'] as const).forEach(field => {
        if (initial[field] !== current[field]) changed.push(field);
    });

    // A seated event has no editable base price; keep whatever is stored.
    const nextTicketPrice = current.hasTheaterSeating
        ? (initial.hasTheaterSeating ? initial.ticketPrice : 0)
        : current.ticketPrice;
    if (nextTicketPrice !== initial.ticketPrice) changed.push('ticketPrice');

    if (current.hasTheaterSeating && current.theaterId) {
        const theaterChanged = current.theaterId !== initial.theaterId;
        // A category with no price and a category priced at 0 are the same to buyers.
        const pricingChanged = PRICED_TYPES.some(
            type => (current.seatPricing[type] ?? 0) !== (initial.seatPricing[type] ?? 0),
        );
        if (theaterChanged || pricingChanged) changed.push('seatPricing');
        if (theaterChanged) changed.push('theater');
    }

    return changed;
};
