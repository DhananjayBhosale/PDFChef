import { createElementSlot } from './elementSlot';

/**
 * Where a tool's failure message is drawn (fix round 2 Dec 2026, item 2): above the tool's
 * sentence, in the foot sheet, the phone's sentence band or the desktop band. Without a slot
 * (Home, the editors) it floats as before.
 */
export const { useSlotTarget: useAlertSlotTarget, useSlotRef: useAlertSlotRef } = createElementSlot();
