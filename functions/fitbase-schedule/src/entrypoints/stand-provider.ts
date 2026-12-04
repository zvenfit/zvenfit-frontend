import { createUnconfiguredScheduleProvider } from '../adapters/fault/schedule-provider';
import { createStandHandler } from '../composition/stand';

export const handler = createStandHandler(createUnconfiguredScheduleProvider);
