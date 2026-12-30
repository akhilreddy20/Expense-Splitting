import { DeviceLabel } from '@splitledger/shared';
import { Platform } from 'react-native';

/** "Google Pixel 8": lets people recognise a session later. Left out if the phone reports something unusable. */
export function deviceLabel(): string | undefined {
  const c = Platform.constants as { Brand?: string; Model?: string };
  const label = [c.Brand, c.Model].filter(Boolean).join(' ').slice(0, 60);
  const parsed = DeviceLabel.safeParse(label);
  return parsed.success ? parsed.data : undefined;
}
