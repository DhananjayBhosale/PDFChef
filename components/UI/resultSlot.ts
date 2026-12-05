import { createElementSlot } from './elementSlot';

/**
 * Where the result-ready strip (OutputCenter) is drawn.
 *
 * By default the strip floats at the foot of the screen. A tool screen that has a
 * place for it (the foot sheet or foot bar on a phone, under the main action on
 * desktop) registers an element here and the strip is portalled into it instead,
 * with the same controls and the same names.
 */
export const { useSlotTarget: useResultSlotTarget, useSlotRef: useResultSlotRef } = createElementSlot();
