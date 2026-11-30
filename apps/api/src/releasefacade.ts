// service.ts calls the features engine through here: the real dependencies are loaded when used (releasewire imports service lazily).
import { releaseLive as live, startWaitingFeatures as next } from './releaseengine.js';
import { realDeps } from './releasewire.js';
import { addReleaseEvent } from './repos/releases.js';

export const releaseLive = async (id: number) => live(id, await realDeps());
export const startWaitingFeatures = async (projectId: number) => next(projectId, await realDeps());
export const addFeatureEvent = addReleaseEvent;
