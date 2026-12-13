import { createContext, useContext } from 'react';
import type { ToolScreen } from '../services/toolScreenSession';

export const ToolScreenContext = createContext<ToolScreen | undefined>(undefined);

/** The screen this tool runs on. Pass it to `downloadBlob` so a replaced screen's result is dropped. */
export const useToolScreen = () => useContext(ToolScreenContext);
