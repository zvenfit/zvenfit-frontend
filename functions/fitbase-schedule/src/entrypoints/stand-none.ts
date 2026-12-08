import { createSyntheticScheduleProvider } from '../adapters/synthetic/schedule-provider';
import { createStandHandler } from '../composition/stand';

export const handler = createStandHandler(createSyntheticScheduleProvider);
