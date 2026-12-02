import Decimal from "decimal.js";

/** All financial amounts use arbitrary-precision decimals. Never use JS floats for money. */
Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_EVEN });

export { Decimal };
export type Num = Decimal.Value;

export const D = (v: Num | null | undefined) => new Decimal(v ?? 0);
/** Cash amounts are rounded to cents (banker's rounding). */
export const cents = (v: Num) => D(v).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
/** Prices are kept to 4 decimal places. */
export const px = (v: Num) => D(v).toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN);
/** Average cost keeps 6 decimal places to avoid drift across many fills. */
export const cost6 = (v: Num) => D(v).toDecimalPlaces(6, Decimal.ROUND_HALF_EVEN);
export const str = (v: Num) => D(v).toFixed();
export const money = (v: Num) => cents(v).toFixed(2);
export const toNum = (v: Num) => D(v).toNumber(); // for display/analytics only
