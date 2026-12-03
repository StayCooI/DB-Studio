import { APP_EDITION_NAME, APP_VERSION } from '@shared/localDataContract';

export interface ReleaseProfile {
  id: 'gk2';
  editionName: string;
  shortEditionName: string;
  version: string;
  sqlLabEnabled: boolean;
  finalTheoryEnabled: boolean;
}

export const RELEASE_PROFILE: ReleaseProfile = {
  id: 'gk2',
  editionName: APP_EDITION_NAME,
  shortEditionName: 'GK2 Edition',
  version: APP_VERSION,
  sqlLabEnabled: false,
  finalTheoryEnabled: false,
};
