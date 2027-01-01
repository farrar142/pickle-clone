// 다른 피클에게 말할 수 있는 지금 있는 곳(명세 21 §16.29). 좌표는 내보내지 않고 이름만 준다.
import type { FeatureDeps } from '../base/feature.js';
import { currentLocation } from '../location/current.js';
import type { PlacePrecision, PlaceService } from './services.js';

export type PeerWhere = (userId: string, precision: PlacePrecision) => Promise<string | null>;

/** 위치를 켜지 않았거나 이름을 알 수 없으면 null. */
export const peerWhere = (deps: FeatureDeps, place: PlaceService): PeerWhere => async (userId, precision) => {
  const at = await currentLocation(deps, userId);
  return at && (await place.name({ lat: at.lat, lng: at.lng }, precision, 'ko').catch(() => null));
};
