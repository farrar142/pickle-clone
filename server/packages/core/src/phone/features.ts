import type { CallFeature, CallFeatureOptions } from './feature.js';
import { phoneFeature } from './phoneFeature.js';

/** 통화가 켜져 있을 때만 worker 에 올린다. */
export function callFeatures(opts: CallFeatureOptions): CallFeature[] {
  return [phoneFeature(opts)];
}
