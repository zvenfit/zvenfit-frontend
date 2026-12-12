import { failModuleInitialisation } from '../stand/runtime-faults';

// Throws while the runtime loads the module, before any handler exists.
export const handler = failModuleInitialisation();
