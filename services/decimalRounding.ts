/** A decimal number held exactly: digits / 10^places. */
export interface Decimal { digits: bigint; places: number }

/** The decimal a number prints as: 3.335 is 3.335, not the binary 3.33499999999999996447 behind it. */
export const decimalOf = (value: number): Decimal => {
  const [mantissa, exponent = '0'] = String(value).split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  return { digits: BigInt(whole + fraction), places: fraction.length - Number(exponent) };
};

/** The decimal in whole units of 10^-places (cents for 2). Half a unit rounds away from zero. */
export const roundedUnits = ({ digits, places }: Decimal, keep: number): bigint => {
  const drop = places - keep;
  if (drop <= 0) return digits * 10n ** BigInt(-drop);
  const unit = 10n ** BigInt(drop);
  const magnitude = digits < 0n ? -digits : digits;
  const units = (magnitude * 2n + unit) / (unit * 2n);
  return digits < 0n ? -units : units;
};
